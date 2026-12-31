import * as THREE from 'three';
import { PALETTE } from '../game/config';
import type { EventBus } from '../game/events';
import type { CityData, MinimapEntity, NpcRayHit, Vec3 } from '../game/types';
import type { StructuralSystem } from '../physics/Structure';
import { createToonMaterial } from '../render/materials';
import type { VehicleSystem } from '../vehicles/VehicleSystem';
import { BUILDING_PLANS } from '../world/plans';
import {
  advanceLoopDistance,
  blastFalloff,
  makeLoopPath,
  raycastVerticalCapsule,
  sampleLoop,
  vehicleOverlapsNpc,
} from './logic';
import type { LoopPath } from './logic';

const NPC_COUNT = 39;
const MAX_FRAME_DT = 0.05;
const PANIC_EMIT_COOLDOWN = 0.35;
const EPSILON = 1e-8;

type NpcMode = 'walk' | 'idle' | 'panic' | 'down';
type Direction = 1 | -1;

interface OutfitPalette {
  jacket: number;
  trousers: number;
  hat: number;
  hair: number;
  bag: number;
  skin: number;
}

interface VisualParts {
  root: THREE.Group;
  torso: THREE.Mesh;
  torsoMaterial: THREE.MeshToonMaterial;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
}

interface NpcState {
  id: number;
  path: LoopPath;
  distance: number;
  direction: Direction;
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  height: number;
  build: number;
  radius: number;
  walkSpeed: number;
  panicSpeed: number;
  mode: NpcMode;
  phase: number;
  idleCooldown: number;
  idleRemaining: number;
  panicRemaining: number;
  downElapsed: number;
  downDuration: number;
  downSign: number;
  downVelocity: Vec3;
  flashRemaining: number;
  visual: VisualParts;
}

const JACKET_COLORS = [
  PALETTE.orange,
  PALETTE.teal,
  PALETTE.paper,
  PALETTE.brick,
  PALETTE.slate,
  PALETTE.ochre,
  PALETTE.navy,
  PALETTE.mint,
  0xd96b4a,
  0x477f83,
] as const;
const TROUSER_COLORS = [
  PALETTE.ink,
  PALETTE.navy,
  PALETTE.slate,
  PALETTE.paperDim,
  PALETTE.brick,
  0x35434a,
  0x6b5141,
] as const;
const HAT_COLORS = [PALETTE.ink, PALETTE.paper, PALETTE.orange, PALETTE.ochre, PALETTE.teal] as const;
const HAIR_COLORS = [0x241c1a, 0x4b3028, 0x8a5a35, 0xd1a46a, 0x1b2f3d] as const;
const BAG_COLORS = [PALETTE.brick, PALETTE.ochre, PALETTE.teal, PALETTE.paperDim, PALETTE.navy] as const;
const SKIN_COLORS = [0xf0c49d, 0xd99a73, 0xb87550, 0x8b563d, 0xf4d2ae] as const;

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrapAngle(angle: number): number {
  const tau = Math.PI * 2;
  return ((angle + Math.PI) % tau + tau) % tau - Math.PI;
}

function normalizeDirection(direction: Vec3 | undefined, fallback: Vec3 = { x: 0, y: 0, z: 1 }): Vec3 {
  if (!direction) return { ...fallback };
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(length) || length <= EPSILON) return { ...fallback };
  return { x: direction.x / length, y: direction.y / length, z: direction.z / length };
}

function validVec(value: Vec3 | undefined): value is Vec3 {
  return Boolean(
    value && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z),
  );
}

function copyVec(value: Vec3): Vec3 {
  return { x: value.x, y: value.y, z: value.z };
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Low-poly civilian crowd with authored sidewalk loops and lightweight procedural animation. */
export class NPCSystem {
  private readonly scene: THREE.Scene;
  private readonly events: EventBus;
  private readonly city: CityData;
  private readonly vehicles: VehicleSystem;
  private readonly group = new THREE.Group();
  private readonly npcs: NpcState[] = [];
  private readonly paths: LoopPath[] = [];
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.MeshToonMaterial>();
  private readonly materialCache = new Map<number, THREE.MeshToonMaterial>();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly unitSphere: THREE.SphereGeometry;
  private readonly unitCylinder: THREE.CylinderGeometry;
  private readonly flashMaterial: THREE.MeshToonMaterial;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly random: () => number;
  private lastPlayerPosition: Vec3;
  private simTime = 0;
  private visualTime = 0;
  private lastPanicEmit = Number.NEGATIVE_INFINITY;
  private panicSerial = 0;
  private downedCount = 0;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    events: EventBus,
    city: CityData,
    vehicles: VehicleSystem,
    _structural: StructuralSystem,
  ) {
    this.scene = scene;
    this.events = events;
    this.city = city;
    this.vehicles = vehicles;
    this.random = createRandom(0xb21c9f);
    const spawn = city.playerSpawn?.position;
    this.lastPlayerPosition = spawn
      ? { x: spawn[0], y: spawn[1], z: spawn[2] }
      : { x: 0, y: 0, z: 0 };

    // Sidewalk loops are authored clear of building footprints. Keeping the
    // structural dependency out of the hot loop avoids dozens of AABB queries/frame.
    void _structural;

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.unitSphere = new THREE.SphereGeometry(0.5, 8, 6);
    this.unitCylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
    this.geometries.add(this.unitBox);
    this.geometries.add(this.unitSphere);
    this.geometries.add(this.unitCylinder);
    this.flashMaterial = createToonMaterial(PALETTE.paper, {
      emissive: PALETTE.orange,
      emissiveIntensity: 0.75,
    });
    this.materials.add(this.flashMaterial);

    this.group.name = 'brickfall-npcs';
    this.scene.add(this.group);
    this.paths.push(...(city.sidewalkPaths ?? [])
      .map((path) => makeLoopPath(path))
      .filter((path) => path.points.length >= 2 && path.length > EPSILON));
    this.spawnCrowd();
    this.subscribe();
  }

  private getMaterial(color: number): THREE.MeshToonMaterial {
    let material = this.materialCache.get(color);
    if (!material) {
      material = createToonMaterial(color, { flatShading: true });
      this.materialCache.set(color, material);
      this.materials.add(material);
    }
    return material;
  }

  private addMesh(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.MeshToonMaterial,
    scale: [number, number, number],
    position: [number, number, number],
    castShadow = false,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.scale.set(...scale);
    mesh.position.set(...position);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    parent.add(mesh);
    return mesh;
  }

  private paletteFor(index: number): OutfitPalette {
    const jacketIndex = index % JACKET_COLORS.length;
    const cycle = Math.floor(index / JACKET_COLORS.length);
    return {
      jacket: JACKET_COLORS[jacketIndex],
      trousers: TROUSER_COLORS[(index * 3 + cycle) % TROUSER_COLORS.length],
      hat: HAT_COLORS[(index * 5 + 1) % HAT_COLORS.length],
      hair: HAIR_COLORS[(index * 7 + 2) % HAIR_COLORS.length],
      bag: BAG_COLORS[(index * 11 + 3) % BAG_COLORS.length],
      skin: SKIN_COLORS[(index * 13 + 4) % SKIN_COLORS.length],
    };
  }

  private createVisual(id: number, height: number, build: number, palette: OutfitPalette): VisualParts {
    const root = new THREE.Group();
    root.name = `pedestrian-${id}`;
    const scale = height / 1.9;
    const jacket = this.getMaterial(palette.jacket);
    const trousers = this.getMaterial(palette.trousers);
    const skin = this.getMaterial(palette.skin);
    const torso = this.addMesh(
      root,
      this.unitBox,
      jacket,
      [0.54 * build, 0.62 * scale, 0.3 * build],
      [0, 1.18 * scale, 0],
      true,
    );
    this.addMesh(
      root,
      this.unitSphere,
      skin,
      [0.43 * build, 0.48 * scale, 0.43 * build],
      [0, 1.68 * scale, 0],
      true,
    );
    if (id % 4 === 0) {
      this.addMesh(
        root,
        this.unitCylinder,
        this.getMaterial(palette.hat),
        [0.56 * build, 0.13 * scale, 0.56 * build],
        [0, 1.94 * scale, 0],
      );
    } else {
      this.addMesh(
        root,
        this.unitSphere,
        this.getMaterial(palette.hair),
        [0.46 * build, 0.18 * scale, 0.46 * build],
        [0, 1.85 * scale, -0.025 * build],
      );
    }

    const legLength = 0.78 * scale;
    const leftLeg = new THREE.Group();
    const rightLeg = new THREE.Group();
    leftLeg.position.set(-0.15 * build, 0.82 * scale, 0);
    rightLeg.position.set(0.15 * build, 0.82 * scale, 0);
    root.add(leftLeg, rightLeg);
    this.addMesh(leftLeg, this.unitBox, trousers, [0.17 * build, legLength, 0.19 * build], [0, -legLength * 0.5, 0], true);
    this.addMesh(rightLeg, this.unitBox, trousers, [0.17 * build, legLength, 0.19 * build], [0, -legLength * 0.5, 0], true);

    const armLength = 0.58 * scale;
    const leftArm = new THREE.Group();
    const rightArm = new THREE.Group();
    leftArm.position.set(-0.35 * build, 1.43 * scale, 0);
    rightArm.position.set(0.35 * build, 1.43 * scale, 0);
    root.add(leftArm, rightArm);
    this.addMesh(leftArm, this.unitBox, jacket, [0.14 * build, armLength, 0.16 * build], [0, -armLength * 0.5, 0]);
    this.addMesh(rightArm, this.unitBox, jacket, [0.14 * build, armLength, 0.16 * build], [0, -armLength * 0.5, 0]);

    if (id % 3 === 0) {
      this.addMesh(
        root,
        this.unitBox,
        this.getMaterial(palette.bag),
        [0.22 * build, 0.32 * scale, 0.16 * build],
        [0.38 * build, 1.02 * scale, -0.18 * build],
      );
    }
    return { root, torso, torsoMaterial: jacket, leftLeg, rightLeg, leftArm, rightArm };
  }

  private spawnCrowd(): void {
    if (this.paths.length === 0) return;
    for (let index = 0; index < NPC_COUNT; index += 1) {
      const path = this.paths[index % this.paths.length];
      const atCorner = index % 6 === 0;
      const distance = atCorner
        ? path.cumulative[(index * 3) % path.points.length]
        : (index * 17.31 + (index % this.paths.length) * 11.7 + this.random() * 9) % path.length;
      const direction: Direction = index % 2 === 0 ? 1 : -1;
      const sample = sampleLoop(path, distance);
      const height = 1.62 + this.random() * 0.28;
      const build = 0.88 + this.random() * 0.28;
      const visual = this.createVisual(index + 1, height, build, this.paletteFor(index));
      const npc: NpcState = {
        id: index + 1,
        path,
        distance,
        direction,
        x: sample.x,
        y: sample.y,
        z: sample.z,
        heading: wrapAngle(sample.heading + (direction < 0 ? Math.PI : 0)),
        hp: 45 + Math.floor(this.random() * 26),
        height,
        build,
        radius: 0.34 * build,
        walkSpeed: 1.1 + this.random() * 0.5,
        panicSpeed: 4.2 + (index % 8) * 0.19,
        mode: 'walk',
        phase: this.random() * Math.PI * 2,
        idleCooldown: 3 + this.random() * 7,
        idleRemaining: 0,
        panicRemaining: 0,
        downElapsed: 0,
        downDuration: 0.9,
        downSign: index % 2 === 0 ? 1 : -1,
        downVelocity: { x: 0, y: 0, z: 0 },
        flashRemaining: 0,
        visual,
      };
      this.npcs.push(npc);
      this.group.add(visual.root);
      this.syncVisual(npc);
    }
  }

  private subscribe(): void {
    this.unsubscribers.push(
      this.events.on('weapon:fire', (payload) => {
        const threat = validVec(payload.origin) ? payload.origin : this.lastPlayerPosition;
        this.panicAround(threat, 22, threat);
      }),
      this.events.on('explosion', (payload) => {
        if (!validVec(payload.position)) return;
        this.panicAround(payload.position, clamp(payload.radius + 3, 18, 26), payload.position);
      }),
      this.events.on('building:collapseStart', (payload) => {
        const plan = BUILDING_PLANS.find((candidate) => candidate.id === payload.buildingId);
        const center = plan
          ? { x: plan.center[0], y: 0, z: plan.center[1] }
          : this.lastPlayerPosition;
        this.panicAround(center, 26, center);
      }),
      this.events.on('vehicle:collision', (payload) => {
        if (!validVec(payload.point)) return;
        this.panicAround(payload.point, clamp(18 + payload.impact * 0.25, 18, 26), payload.point);
      }),
    );
  }

  private startPanic(npc: NpcState, threat: Vec3): void {
    const awayX = npc.x - threat.x;
    const awayZ = npc.z - threat.z;
    const sample = sampleLoop(npc.path, npc.distance);
    const tangentX = Math.sin(sample.heading);
    const tangentZ = Math.cos(sample.heading);
    const awayDot = tangentX * awayX + tangentZ * awayZ;
    npc.direction = awayDot >= 0 ? 1 : -1;
    npc.mode = 'panic';
    npc.panicRemaining = 5 + ((npc.id * 13 + this.panicSerial) % 9) * 0.5;
    npc.panicSpeed = clamp(4.2 + (npc.id % 8) * 0.19, 4.2, 5.5);
    npc.idleRemaining = 0;
  }

  private panicAround(threat: Vec3, radius: number, eventPosition: Vec3): void {
    if (this.disposed || !validVec(threat) || !validVec(eventPosition)) return;
    const safeRadius = clamp(finite(radius, 22), 18, 26);
    this.panicSerial += 1;
    let panicked = false;
    const radiusSquared = safeRadius * safeRadius;
    for (const npc of this.npcs) {
      if (npc.mode === 'down') continue;
      const dx = npc.x - threat.x;
      const dz = npc.z - threat.z;
      if (dx * dx + dz * dz > radiusSquared) continue;
      this.startPanic(npc, threat);
      panicked = true;
    }
    if (!panicked || this.simTime - this.lastPanicEmit < PANIC_EMIT_COOLDOWN) return;
    this.lastPanicEmit = this.simTime;
    this.events.emit('npc:panic', { position: copyVec(eventPosition), radius: safeRadius });
  }

  private advanceAlongPath(npc: NpcState, dt: number, speed: number): void {
    npc.distance = advanceLoopDistance(npc.path, npc.distance, speed * dt, npc.direction);
    const sample = sampleLoop(npc.path, npc.distance);
    npc.x = sample.x;
    npc.y = sample.y;
    npc.z = sample.z;
    const targetHeading = wrapAngle(sample.heading + (npc.direction < 0 ? Math.PI : 0));
    const blend = 1 - Math.exp(-12 * dt);
    npc.heading = wrapAngle(npc.heading + wrapAngle(targetHeading - npc.heading) * blend);
  }

  private updateDown(npc: NpcState, dt: number): void {
    npc.downElapsed += dt;
    const damping = Math.exp(-4 * dt);
    npc.x += npc.downVelocity.x * dt;
    npc.z += npc.downVelocity.z * dt;
    npc.downVelocity.x *= damping;
    npc.downVelocity.z *= damping;
    const bounds = this.city.mapBounds;
    npc.x = clamp(npc.x, bounds.minX + npc.radius, bounds.maxX - npc.radius);
    npc.z = clamp(npc.z, bounds.minZ + npc.radius, bounds.maxZ - npc.radius);
  }

  private updateNpc(npc: NpcState, dt: number): void {
    npc.flashRemaining = Math.max(0, npc.flashRemaining - dt);
    if (npc.mode === 'down') {
      this.updateDown(npc, dt);
      return;
    }
    if (npc.mode === 'panic') {
      npc.panicRemaining -= dt;
      if (npc.panicRemaining <= 0) {
        npc.mode = 'walk';
        npc.idleCooldown = 1.5 + (npc.id % 5) * 0.6;
      } else {
        this.advanceAlongPath(npc, dt, npc.panicSpeed);
        npc.phase += dt * 12;
      }
      return;
    }
    if (npc.mode === 'idle') {
      npc.idleRemaining -= dt;
      npc.phase += dt * 2;
      if (npc.idleRemaining <= 0) {
        npc.mode = 'walk';
        npc.idleCooldown = 6 + (npc.id % 7);
      }
      return;
    }

    npc.idleCooldown -= dt;
    if (npc.idleCooldown <= 0) {
      npc.mode = 'idle';
      npc.idleRemaining = 1.2 + (npc.id % 5) * 0.35;
      return;
    }
    this.advanceAlongPath(npc, dt, npc.walkSpeed);
    npc.phase += dt * 7;
  }

  private syncVisual(npc: NpcState): void {
    const visual = npc.visual;
    const down = npc.mode === 'down';
    const moving = npc.mode === 'walk' || npc.mode === 'panic';
    const bob = down
      ? 0
      : moving
        ? Math.abs(Math.sin(npc.phase)) * (npc.mode === 'panic' ? 0.055 : 0.025)
        : Math.sin(this.visualTime * 1.7 + npc.phase) * 0.008;
    let lift = 0;
    let tiltX = 0;
    let tiltZ = 0;
    if (down) {
      const progress = clamp(npc.downElapsed / npc.downDuration, 0, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      lift = Math.sin(progress * Math.PI) * 0.16 + 0.22 * eased;
      tiltZ = npc.downSign * (Math.PI * 0.5) * eased;
      tiltX = npc.downSign * Math.sin(progress * Math.PI) * 0.12;
    }
    visual.root.position.set(npc.x, npc.y + bob + lift, npc.z);
    visual.root.rotation.set(tiltX, npc.heading, tiltZ);
    visual.torso.material = npc.flashRemaining > 0 ? this.flashMaterial : visual.torsoMaterial;

    if (down) {
      visual.leftLeg.rotation.set(0, 0, 0);
      visual.rightLeg.rotation.set(0, 0, 0);
      visual.leftArm.rotation.set(0, 0, -0.12);
      visual.rightArm.rotation.set(0, 0, 0.12);
      return;
    }
    if (npc.mode === 'panic') {
      const swing = Math.sin(npc.phase) * 0.95;
      visual.leftLeg.rotation.x = swing;
      visual.rightLeg.rotation.x = -swing;
      visual.leftArm.rotation.set(Math.PI * 0.88 + Math.sin(npc.phase * 0.7) * 0.08, 0, -0.18);
      visual.rightArm.rotation.set(Math.PI * 0.88 - Math.sin(npc.phase * 0.7) * 0.08, 0, 0.18);
      return;
    }
    const swing = npc.mode === 'walk' ? Math.sin(npc.phase) * 0.55 : 0;
    visual.leftLeg.rotation.set(swing, 0, 0);
    visual.rightLeg.rotation.set(-swing, 0, 0);
    visual.leftArm.rotation.set(-swing * 0.8, 0, 0);
    visual.rightArm.rotation.set(swing * 0.8, 0, 0);
  }

  private downNpc(npc: NpcState, direction?: Vec3): void {
    if (npc.mode === 'down') return;
    const dir = normalizeDirection(direction);
    npc.hp = 0;
    npc.mode = 'down';
    npc.downElapsed = 0;
    npc.downVelocity = { x: dir.x * 1.8, y: 0, z: dir.z * 1.8 };
    npc.flashRemaining = 0.14;
    npc.panicRemaining = 0;
    this.downedCount += 1;
    this.syncVisual(npc);
    this.events.emit('npc:down', {
      npcId: npc.id,
      position: { x: npc.x, y: npc.y, z: npc.z },
      kind: 'pedestrian',
    });
  }

  update(dt: number, elapsed: number, playerPosition: Vec3): void {
    if (this.disposed) return;
    const step = clamp(finite(dt), 0, MAX_FRAME_DT);
    this.simTime += step;
    this.visualTime = Number.isFinite(elapsed) ? elapsed : this.simTime;
    if (validVec(playerPosition)) this.lastPlayerPosition = copyVec(playerPosition);

    const poses = this.vehicles.getVehiclePoses();
    for (const pose of poses) {
      if (!Number.isFinite(pose.speed) || pose.speed <= 3.5) continue;
      for (const npc of this.npcs) {
        if (npc.mode === 'down') continue;
        if (!vehicleOverlapsNpc(pose, npc)) continue;
        const direction = normalizeDirection(pose.velocity, { x: 1, y: 0, z: 0 });
        this.downNpc(npc, direction);
      }
    }

    for (const npc of this.npcs) {
      this.updateNpc(npc, step);
      this.syncVisual(npc);
    }
  }

  raycast(origin: Vec3, direction: Vec3, maxDistance: number): NpcRayHit | null {
    if (this.disposed || !validVec(origin) || !validVec(direction) || Number.isNaN(maxDistance) || maxDistance <= 0) {
      return null;
    }
    let nearest: { npc: NpcState; distance: number; point: Vec3 } | null = null;
    for (const npc of this.npcs) {
      if (npc.mode === 'down') continue;
      const hit = raycastVerticalCapsule(
        origin,
        direction,
        maxDistance,
        { x: npc.x, y: npc.y, z: npc.z },
        npc.radius,
        npc.height,
      );
      if (hit && (!nearest || hit.distance < nearest.distance)) nearest = { npc, ...hit };
    }
    if (!nearest) return null;
    return {
      npcId: nearest.npc.id,
      distance: nearest.distance,
      point: nearest.point,
      kind: 'pedestrian',
    };
  }

  damage(npcId: number, amount: number, point?: Vec3, direction?: Vec3): void {
    if (this.disposed || !Number.isFinite(amount) || amount <= 0) return;
    const npc = this.npcs.find((candidate) => candidate.id === npcId);
    if (!npc || npc.mode === 'down') return;
    npc.hp = Math.max(0, npc.hp - amount);
    npc.flashRemaining = 0.12;
    if (npc.hp <= 0) {
      let hitDirection = direction;
      if (!hitDirection && validVec(point)) {
        hitDirection = { x: npc.x - point.x, y: 0, z: npc.z - point.z };
      }
      this.downNpc(npc, hitDirection);
    } else {
      this.syncVisual(npc);
    }
  }

  applyBlast(center: Vec3, radius: number, damage: number): void {
    if (
      this.disposed || !validVec(center) || !Number.isFinite(radius) || radius <= 0 ||
      !Number.isFinite(damage) || damage <= 0
    ) return;
    const targets = [...this.npcs];
    for (const npc of targets) {
      if (npc.mode === 'down') continue;
      const dx = npc.x - center.x;
      const dy = npc.y - center.y;
      const dz = npc.z - center.z;
      const distance = Math.hypot(dx, dy, dz);
      const falloff = blastFalloff(distance, radius);
      if (falloff <= 0) continue;
      const horizontalLength = Math.hypot(dx, dz);
      const direction = horizontalLength > EPSILON
        ? { x: dx / horizontalLength, y: 0, z: dz / horizontalLength }
        : { x: npc.id % 2 === 0 ? 1 : -1, y: 0, z: 0 };
      this.damage(npc.id, damage * falloff, undefined, direction);
    }
  }

  getMinimapEntities(): MinimapEntity[] {
    const entities: MinimapEntity[] = [];
    for (const npc of this.npcs) {
      if (npc.mode === 'down') continue;
      entities.push({ id: npc.id, kind: 'npc', x: npc.x, z: npc.z, heading: npc.heading });
      if (entities.length >= 20) break;
    }
    return entities;
  }

  getSnapshot(): { id: number; x: number; z: number; down: boolean }[] {
    return this.npcs.map((npc) => ({ id: npc.id, x: npc.x, z: npc.z, down: npc.mode === 'down' }));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.scene.remove(this.group);
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.materialCache.clear();
    this.npcs.length = 0;
    this.paths.length = 0;
  }
}

import * as THREE from 'three';
import { PALETTE, VEHICLE as SHARED_VEHICLE } from '../game/config';
import type { EventBus } from '../game/events';
import type {
  AABB,
  CarKind,
  CityData,
  DamageResult,
  DamageSource,
  MinimapEntity,
  QuatTuple,
  StructuralChunkDef,
  Vec3,
  VehicleHudState,
  VehicleInput,
  VehiclePose,
  VehiclePoseInfo,
  VehicleRayHit,
} from '../game/types';
import { createGlowMaterial, getToonGradient } from '../render/materials';
import {
  blastFalloff,
  clamp,
  clampTireForce,
  engineForceAtSpeed,
  gearAndRpm,
  headingForward,
  headingRight,
  sanitizeVehicleInput,
  speedSensitiveSteering,
  wrapAngle,
} from './dynamics';

/**
 * Vehicle tuning is deliberately kept here, rather than scattered through the
 * solver, so handling can be adjusted without touching integration code.
 * Distances are meters, forces are newtons, and speeds are meters/second.
 */
export const VEHICLE_TUNING = {
  fixedStep: 1 / 120,
  maxFrameDt: 0.1,
  maxSubsteps: 12,
  gravity: 9.81,
  suspensionMountY: -0.18,
  suspensionRestLength: 0.35,
  suspensionMaxCompression: 0.24,
  suspensionContactMargin: 0.12,
  restCompression: 0.12,
  yawDamping: 0.72,
  maxYawRate: 3.5,
  maxVelocity: 75,
  collisionCooldown: 0.12,
  structureRestitution: 0.12,
  carRestitution: 0.24,
  boundsRestitution: 0.16,
  structureDamageScale: SHARED_VEHICLE.structureImpactScale,
  structureDamageThreshold: SHARED_VEHICLE.damageSpeedThreshold,
  vehicleImpactDamageScale: 2.4,
  carImpactDamageScale: 1.65,
  bodyRollScale: 0.012,
  bodyPitchScale: 0.008,
  bodyVisualResponse: 8,
} as const;

export interface CarSpec {
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  track: number;
  wheelRadius: number;
  mass: number;
  /** Approximate top speed in m/s; the engine curve removes drive at this speed. */
  maxSpeed: number;
  engineForce: number;
  brakeForce: number;
  dragCoefficient: number;
  grip: number;
  corneringStiffness: number;
  steerMax: number;
}

export const CAR_SPECS: Record<CarKind, CarSpec> = {
  sedan: {
    length: 4.7,
    width: 1.86,
    height: 1.45,
    wheelbase: 2.75,
    track: 1.58,
    wheelRadius: 0.34,
    mass: 1500,
    maxSpeed: 46,
    engineForce: 15_000,
    brakeForce: 21_000,
    dragCoefficient: 0.32,
    grip: 1.12,
    corneringStiffness: 15_000,
    steerMax: 0.55,
  },
  muscle: {
    length: 5.0,
    width: 2.0,
    height: 1.38,
    wheelbase: 2.9,
    track: 1.68,
    wheelRadius: 0.36,
    mass: 1650,
    maxSpeed: 50,
    engineForce: 17_500,
    brakeForce: 23_000,
    dragCoefficient: 0.34,
    grip: 1.08,
    corneringStiffness: 16_500,
    steerMax: 0.58,
  },
  taxi: {
    length: 4.8,
    width: 1.9,
    height: 1.5,
    wheelbase: 2.8,
    track: 1.6,
    wheelRadius: 0.34,
    mass: 1550,
    maxSpeed: 35,
    engineForce: 14_000,
    brakeForce: 20_000,
    dragCoefficient: 0.36,
    grip: 1.04,
    corneringStiffness: 14_500,
    steerMax: 0.52,
  },
  van: {
    length: 5.2,
    width: 2.05,
    height: 2.05,
    wheelbase: 3.15,
    track: 1.72,
    wheelRadius: 0.38,
    mass: 2200,
    maxSpeed: 34,
    engineForce: 17_000,
    brakeForce: 25_000,
    dragCoefficient: 0.42,
    grip: 0.96,
    corneringStiffness: 17_500,
    steerMax: 0.48,
  },
  hatch: {
    length: 4.1,
    width: 1.78,
    height: 1.5,
    wheelbase: 2.55,
    track: 1.52,
    wheelRadius: 0.32,
    mass: 1250,
    maxSpeed: 43,
    engineForce: 12_000,
    brakeForce: 18_000,
    dragCoefficient: 0.3,
    grip: 1.16,
    corneringStiffness: 13_500,
    steerMax: 0.6,
  },
};

/** The small structural surface used by vehicles; StructuralSystem satisfies it. */
export interface VehicleStructuralSystem {
  queryAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
  ): StructuralChunkDef[];
  applyDamage(
    chunkId: number,
    amount: number,
    hitPoint?: Vec3,
    source?: DamageSource,
  ): DamageResult;
}

interface WheelState {
  localX: number;
  localZ: number;
  front: boolean;
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  compression: number;
  load: number;
  steerAngle: number;
  spin: number;
  contact: boolean;
}

interface TrafficState {
  route: Vec3[];
  waypoint: number;
  paused: boolean;
}

interface VehicleState {
  id: number;
  name: string;
  kind: CarKind;
  color: number;
  spec: CarSpec;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  heading: number;
  yawRate: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  explosionEmitted: boolean;
  group: THREE.Group;
  body: THREE.Group;
  paintMeshes: THREE.Mesh[];
  glassMeshes: THREE.Mesh[];
  lightMeshes: THREE.Mesh[];
  wheels: WheelState[];
  input: VehicleInput;
  ai: TrafficState | null;
  roll: number;
  pitch: number;
  rollTarget: number;
  pitchTarget: number;
  skid: number;
  load: number;
  rpm: number;
  gear: number;
  lateralAccel: number;
  longitudinalAccel: number;
  collisionTimes: Map<string, number>;
}

interface VisualParts {
  group: THREE.Group;
  body: THREE.Group;
  paintMeshes: THREE.Mesh[];
  glassMeshes: THREE.Mesh[];
  lightMeshes: THREE.Mesh[];
  wheels: WheelState[];
}

const CAR_KINDS: CarKind[] = ['sedan', 'muscle', 'taxi', 'van', 'hatch'];
const CAR_COLORS = [
  PALETTE.orange,
  0x3c5a66,
  0xf4ecd9,
  0x54d6cc,
  0xd99a45,
  0xb54a36,
  0x1b2f3d,
  0x9dc6b3,
];
const UP = new THREE.Vector3(0, 1, 0);
const ZERO_INPUT: VehicleInput = { throttle: 0, steer: 0, handbrake: false };

function vec3(value: Vec3): THREE.Vector3 {
  return new THREE.Vector3(value.x, value.y, value.z);
}

function vector(value: Vec3): Vec3 {
  return { x: value.x, y: value.y, z: value.z };
}

/** Local toon factory avoids unsupported material options in the installed Three.js release. */
function toonMaterial(
  color: number,
  options: { transparent?: boolean; opacity?: number } = {},
): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({
    color,
    gradientMap: getToonGradient(3),
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
  });
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function routeLength(route: Vec3[]): number {
  let length = 0;
  for (let i = 0; i < route.length; i += 1) {
    const a = route[i];
    const b = route[(i + 1) % route.length];
    length += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return length;
}

export class VehicleSystem {
  private readonly scene: THREE.Scene;
  private readonly events: EventBus;
  private readonly structural: VehicleStructuralSystem;
  private readonly city: CityData;
  private readonly group = new THREE.Group();
  private readonly vehicles = new Map<number, VehicleState>();
  private readonly boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly tireGeometries = new Map<number, THREE.CylinderGeometry>();
  private readonly paintMaterials = new Map<number, THREE.MeshToonMaterial>();
  private readonly tireMaterial = toonMaterial(0x111417);
  private readonly trimMaterial = toonMaterial(0x26333a);
  private readonly glassMaterial = toonMaterial(0x183b4a, {
    transparent: true,
    opacity: 0.84,
  });
  private readonly charredMaterial = toonMaterial(0x171719);
  private readonly headlightMaterial = createGlowMaterial(0xffe0a3);
  private readonly taillightMaterial = createGlowMaterial(0xff4b35);
  private readonly taxiSignMaterial = createGlowMaterial(0xffc24b);
  private playerId: number | null = null;
  private playerInput: VehicleInput = { ...ZERO_INPUT };
  private accumulator = 0;
  private simTime = 0;
  private nextId = 1;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    events: EventBus,
    structural: VehicleStructuralSystem,
    city: CityData,
  ) {
    this.scene = scene;
    this.events = events;
    this.structural = structural;
    this.city = city;
    this.group.name = 'brickfall-vehicles';
    this.scene.add(this.group);

    const spots = city.parkedCarSpots ?? [];
    spots.forEach((spot, index) => {
      const kind = spot.kind ?? CAR_KINDS[index % CAR_KINDS.length];
      const color = spot.color ?? CAR_COLORS[index % CAR_COLORS.length];
      this.spawnVehicle(
        { x: spot.position[0], y: spot.position[1], z: spot.position[2] },
        spot.heading,
        kind,
        color,
        false,
      );
    });
    this.spawnTraffic();
  }

  update(dt: number, elapsed: number): void {
    if (this.disposed) return;
    const frameDt = Number.isFinite(dt) ? clamp(dt, 0, VEHICLE_TUNING.maxFrameDt) : 0;
    this.accumulator += frameDt;
    let steps = 0;
    while (this.accumulator >= VEHICLE_TUNING.fixedStep && steps < VEHICLE_TUNING.maxSubsteps) {
      this.simTime += VEHICLE_TUNING.fixedStep;
      this.step(VEHICLE_TUNING.fixedStep);
      this.accumulator -= VEHICLE_TUNING.fixedStep;
      steps += 1;
    }
    // Do not build an unbounded backlog after a suspended tab or a long frame.
    if (steps === VEHICLE_TUNING.maxSubsteps) this.accumulator = 0;
    this.updateVisuals(frameDt);
    this.emitEngine(elapsed);
  }

  setPlayerVehicle(id: number | null): void {
    if (this.disposed) return;
    if (id !== null) {
      const car = this.vehicles.get(id);
      if (!car || car.destroyed) return;
    }
    this.playerId = id;
    this.playerInput = { ...ZERO_INPUT };
    for (const car of this.vehicles.values()) {
      if (car.ai) car.ai.paused = car.id === id;
    }
  }

  getPlayerVehicleId(): number | null {
    return this.playerId;
  }

  setInput(input: VehicleInput): void {
    this.playerInput = sanitizeVehicleInput(input);
  }

  getNearestVehicle(
    position: Vec3,
    maxDist = Number.POSITIVE_INFINITY,
  ): { id: number; name: string; distance: number; position: Vec3 } | null {
    const point = vec3(position);
    let nearest: VehicleState | null = null;
    let nearestDistance = maxDist;
    for (const car of this.vehicles.values()) {
      if (car.destroyed) continue;
      const distance = car.position.distanceTo(point);
      if (distance <= nearestDistance) {
        nearest = car;
        nearestDistance = distance;
      }
    }
    if (!nearest) return null;
    return {
      id: nearest.id,
      name: nearest.name,
      distance: nearestDistance,
      position: vector(nearest.position),
    };
  }

  getActivePose(): VehiclePose | null {
    const car = this.activeCar();
    if (!car) return null;
    const forward = headingForward(car.heading);
    const quaternion = new THREE.Quaternion().setFromAxisAngle(UP, car.heading);
    const q: QuatTuple = [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
    return {
      position: vector(car.position),
      quaternion: q,
      heading: car.heading,
      velocity: vector(car.velocity),
      speed: car.velocity.length(),
      forwardSpeed: car.velocity.x * forward.x + car.velocity.z * forward.z,
    };
  }

  getActiveHud(): VehicleHudState | null {
    const car = this.activeCar();
    return car ? this.hudFor(car) : null;
  }

  getVehicleHud(id: number): VehicleHudState | null {
    const car = this.vehicles.get(id);
    return car && !car.destroyed ? this.hudFor(car) : null;
  }

  getMinimapEntities(): MinimapEntity[] {
    const entities: MinimapEntity[] = [];
    for (const car of this.vehicles.values()) {
      entities.push({
        id: car.id,
        kind: car.id === this.playerId && !car.destroyed ? 'vehicle' : 'traffic',
        x: car.position.x,
        z: car.position.z,
        heading: car.heading,
        color: `#${car.color.toString(16).padStart(6, '0')}`,
      });
    }
    return entities;
  }

  raycast(origin: Vec3, direction: Vec3, maxDist: number): VehicleRayHit | null {
    if (this.disposed || maxDist <= 0) return null;
    const start = vec3(origin);
    const dir = vec3(direction);
    if (dir.lengthSq() < 1e-10) return null;
    dir.normalize();
    let nearest: { car: VehicleState; distance: number; normal: THREE.Vector3 } | null = null;
    for (const car of this.vehicles.values()) {
      if (car.destroyed) continue;
      const hit = this.raycastCar(car, start, dir, maxDist);
      if (hit && (!nearest || hit.distance < nearest.distance)) {
        nearest = { car, distance: hit.distance, normal: hit.normal };
      }
    }
    if (!nearest) return null;
    return {
      vehicleId: nearest.car.id,
      distance: nearest.distance,
      point: vector(start.clone().addScaledVector(dir, nearest.distance)),
      normal: vector(nearest.normal),
    };
  }

  applyBlast(center: Vec3, radius: number, damage: number, impulse: number): void {
    if (this.disposed || radius <= 0) return;
    const blastCenter = vec3(center);
    const safeDamage = finite(damage);
    const safeImpulse = finite(impulse);
    // Take a snapshot: destruction below only emits events. Game owns the
    // queued radial blast and all chain reactions; never recurse here.
    const targets = [...this.vehicles.values()];
    for (const car of targets) {
      if (car.destroyed) continue;
      const distance = car.position.distanceTo(blastCenter);
      const falloff = blastFalloff(distance, radius);
      if (falloff <= 0) continue;
      const direction = car.position.clone().sub(blastCenter);
      direction.y = 0;
      if (direction.lengthSq() < 1e-8) {
        const forward = headingForward(car.heading);
        direction.set(forward.x, 0, forward.z);
      }
      direction.normalize();
      car.velocity.addScaledVector(direction, safeImpulse * falloff * (1500 / car.spec.mass));
      car.velocity.y += safeImpulse * falloff * 0.12;
      this.damageVehicle(car.id, safeDamage * falloff, 'explosion');
    }
  }

  damageVehicle(id: number, amount: number, source?: string): void {
    void source;
    if (this.disposed || !Number.isFinite(amount) || amount <= 0) return;
    const car = this.vehicles.get(id);
    if (!car || car.destroyed) return;
    car.hp = Math.max(0, car.hp - amount);
    if (car.hp <= 0) this.destroyVehicle(car);
  }

  resolvePlayerCollision(position: Vec3, radius: number): Vec3 {
    const result = { x: finite(position.x), y: finite(position.y), z: finite(position.z) };
    const playerRadius = Math.max(0, finite(radius));
    for (const car of this.vehicles.values()) {
      const spec = car.spec;
      const cos = Math.cos(car.heading);
      const sin = Math.sin(car.heading);
      const relX = result.x - car.position.x;
      const relZ = result.z - car.position.z;
      const localX = cos * relX - sin * relZ;
      const localZ = sin * relX + cos * relZ;
      const halfWidth = spec.width * 0.5;
      const halfLength = spec.length * 0.5;
      const inside = Math.abs(localX) <= halfWidth && Math.abs(localZ) <= halfLength;
      let worldPushX = 0;
      let worldPushZ = 0;

      if (inside) {
        const left = localX + halfWidth;
        const right = halfWidth - localX;
        const back = localZ + halfLength;
        const front = halfLength - localZ;
        const nearest = Math.min(left, right, back, front);
        let localPushX = 0;
        let localPushZ = 0;
        if (nearest === left) localPushX = -(playerRadius + left);
        else if (nearest === right) localPushX = playerRadius + right;
        else if (nearest === back) localPushZ = -(playerRadius + back);
        else localPushZ = playerRadius + front;
        worldPushX = cos * localPushX + sin * localPushZ;
        worldPushZ = -sin * localPushX + cos * localPushZ;
      } else {
        const clampedX = clamp(localX, -halfWidth, halfWidth);
        const clampedZ = clamp(localZ, -halfLength, halfLength);
        const closestX = car.position.x + cos * clampedX + sin * clampedZ;
        const closestZ = car.position.z - sin * clampedX + cos * clampedZ;
        let dx = result.x - closestX;
        let dz = result.z - closestZ;
        let distance = Math.hypot(dx, dz);
        if (distance >= playerRadius) continue;
        if (distance < 1e-6) {
          dx = cos;
          dz = -sin;
          distance = 1;
        }
        const push = playerRadius - distance;
        worldPushX = (dx / distance) * push;
        worldPushZ = (dz / distance) * push;
      }
      result.x += worldPushX;
      result.z += worldPushZ;
    }
    return result;
  }

  getVehiclePoses(): VehiclePoseInfo[] {
    const poses: VehiclePoseInfo[] = [];
    for (const car of this.vehicles.values()) {
      poses.push({
        id: car.id,
        position: vector(car.position),
        velocity: vector(car.velocity),
        speed: car.velocity.length(),
        halfLength: car.spec.length * 0.5,
        halfWidth: car.spec.width * 0.5,
        height: car.spec.height,
      });
    }
    return poses;
  }

  getDebugState(): Record<string, unknown> {
    return {
      vehicleCount: this.vehicles.size,
      activeVehicleId: this.playerId,
      accumulator: this.accumulator,
      simTime: this.simTime,
      fixedStep: VEHICLE_TUNING.fixedStep,
      vehicles: [...this.vehicles.values()].map((car) => ({
        id: car.id,
        kind: car.kind,
        name: car.name,
        position: vector(car.position),
        velocity: vector(car.velocity),
        heading: car.heading,
        yawRate: car.yawRate,
        hp: car.hp,
        destroyed: car.destroyed,
        aiPaused: car.ai?.paused ?? false,
        skid: car.skid,
      })),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);
    this.boxGeometry.dispose();
    for (const geometry of this.tireGeometries.values()) geometry.dispose();
    this.tireGeometries.clear();
    for (const material of this.paintMaterials.values()) material.dispose();
    this.paintMaterials.clear();
    this.tireMaterial.dispose();
    this.trimMaterial.dispose();
    this.glassMaterial.dispose();
    this.charredMaterial.dispose();
    this.headlightMaterial.dispose();
    this.taillightMaterial.dispose();
    this.taxiSignMaterial.dispose();
    this.vehicles.clear();
    this.playerId = null;
  }

  private activeCar(): VehicleState | null {
    if (this.playerId === null) return null;
    const car = this.vehicles.get(this.playerId);
    return car && !car.destroyed ? car : null;
  }

  private hudFor(car: VehicleState): VehicleHudState {
    const forward = headingForward(car.heading);
    const forwardSpeed = car.velocity.x * forward.x + car.velocity.z * forward.z;
    const speedKmh = Math.hypot(car.velocity.x, car.velocity.z) * 3.6;
    const gearRpm = gearAndRpm(forwardSpeed, car.spec.maxSpeed, car.input.throttle);
    car.gear = gearRpm.gear;
    car.rpm = gearRpm.rpm;
    return {
      vehicleId: car.id,
      name: car.name,
      speedKmh,
      gear: car.gear,
      rpm: car.rpm,
      hp: car.hp,
      maxHp: car.maxHp,
      skidding: car.skid > 0.25,
    };
  }

  private spawnTraffic(): void {
    const routes = (this.city.trafficRoutes ?? []).filter((route) => route.length >= 2);
    if (routes.length === 0) return;
    const count = Math.min(12, Math.max(10, routes.length * 2));
    for (let i = 0; i < count; i += 1) {
      const route = routes[i % routes.length];
      const sample = this.sampleRoute(route, i * 11.7 + (i % routes.length) * 5.3);
      const kind = CAR_KINDS[(i + 2) % CAR_KINDS.length];
      const color = CAR_COLORS[(i + 3) % CAR_COLORS.length];
      const car = this.spawnVehicle(sample.position, sample.heading, kind, color, true);
      car.ai = {
        route,
        waypoint: (sample.waypoint + 1) % route.length,
        paused: false,
      };
    }
  }

  private sampleRoute(
    route: Vec3[],
    distance: number,
  ): { position: THREE.Vector3; heading: number; waypoint: number } {
    const total = Math.max(0.001, routeLength(route));
    let remaining = ((distance % total) + total) % total;
    for (let i = 0; i < route.length; i += 1) {
      const a = route[i];
      const b = route[(i + 1) % route.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dz);
      if (remaining <= length || i === route.length - 1) {
        const t = length > 1e-6 ? clamp(remaining / length, 0, 1) : 0;
        return {
          position: new THREE.Vector3(a.x + dx * t, 0, a.z + dz * t),
          heading: Math.atan2(dx, dz),
          waypoint: i,
        };
      }
      remaining -= length;
    }
    const fallback = route[0];
    return { position: new THREE.Vector3(fallback.x, 0, fallback.z), heading: 0, waypoint: 0 };
  }

  private spawnVehicle(
    position: Vec3,
    heading: number,
    kind: CarKind,
    color: number,
    traffic: boolean,
  ): VehicleState {
    const spec = CAR_SPECS[kind];
    const visual = this.createVehicleVisual(kind, color);
    const id = this.nextId++;
    const car: VehicleState = {
      id,
      name: `${kind[0].toUpperCase()}${kind.slice(1)} ${id}`,
      kind,
      color,
      spec,
      position: new THREE.Vector3(finite(position.x), spec.wheelRadius + 0.41, finite(position.z)),
      velocity: new THREE.Vector3(),
      heading: finite(heading),
      yawRate: 0,
      hp: SHARED_VEHICLE.maxHp,
      maxHp: SHARED_VEHICLE.maxHp,
      destroyed: false,
      explosionEmitted: false,
      group: visual.group,
      body: visual.body,
      paintMeshes: visual.paintMeshes,
      glassMeshes: visual.glassMeshes,
      lightMeshes: visual.lightMeshes,
      wheels: visual.wheels,
      input: { ...ZERO_INPUT },
      ai: traffic ? { route: [], waypoint: 0, paused: false } : null,
      roll: 0,
      pitch: 0,
      rollTarget: 0,
      pitchTarget: 0,
      skid: 0,
      load: 1,
      rpm: 800,
      gear: 0,
      lateralAccel: 0,
      longitudinalAccel: 0,
      collisionTimes: new Map<string, number>(),
    };
    car.group.position.copy(car.position);
    car.group.rotation.y = car.heading;
    this.group.add(car.group);
    this.vehicles.set(id, car);
    return car;
  }

  private paintMaterial(color: number): THREE.MeshToonMaterial {
    let material = this.paintMaterials.get(color);
    if (!material) {
      material = toonMaterial(color);
      this.paintMaterials.set(color, material);
    }
    return material;
  }

  private tireGeometry(radius: number): THREE.CylinderGeometry {
    const key = Math.round(radius * 1000);
    let geometry = this.tireGeometries.get(key);
    if (!geometry) {
      geometry = new THREE.CylinderGeometry(radius, radius, 0.24, 12);
      geometry.rotateZ(Math.PI / 2);
      this.tireGeometries.set(key, geometry);
    }
    return geometry;
  }

  private addBox(
    parent: THREE.Object3D,
    material: THREE.Material,
    position: [number, number, number],
    scale: [number, number, number],
    paintMeshes?: THREE.Mesh[],
    glassMeshes?: THREE.Mesh[],
    lightMeshes?: THREE.Mesh[],
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.boxGeometry, material);
    mesh.position.set(...position);
    mesh.scale.set(...scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    paintMeshes?.push(mesh);
    glassMeshes?.push(mesh);
    lightMeshes?.push(mesh);
    return mesh;
  }

  private createVehicleVisual(kind: CarKind, color: number): VisualParts {
    const spec = CAR_SPECS[kind];
    const group = new THREE.Group();
    group.name = `${kind}-vehicle`;
    const body = new THREE.Group();
    group.add(body);
    const paintMeshes: THREE.Mesh[] = [];
    const glassMeshes: THREE.Mesh[] = [];
    const lightMeshes: THREE.Mesh[] = [];
    const paint = this.paintMaterial(color);
    const bodyHeight = spec.height * 0.36;
    const cabinHeight = spec.height * 0.34;
    const cabinLength = spec.length * (kind === 'van' ? 0.62 : 0.48);
    const cabinZ = kind === 'muscle' ? -spec.length * 0.08 : kind === 'van' ? spec.length * 0.08 : -spec.length * 0.05;
    const cabinY = bodyHeight * 0.5 + cabinHeight * 0.5 - 0.02;
    const roofY = cabinY + cabinHeight * 0.5;

    this.addBox(body, paint, [0, 0.02, 0], [spec.width, bodyHeight, spec.length], paintMeshes);
    this.addBox(
      body,
      this.glassMaterial,
      [0, cabinY, cabinZ],
      [spec.width * 0.82, cabinHeight, cabinLength],
      undefined,
      glassMeshes,
    );
    this.addBox(
      body,
      paint,
      [0, roofY, cabinZ],
      [spec.width * 0.86, 0.08, cabinLength * 0.94],
      paintMeshes,
    );
    this.addBox(body, this.trimMaterial, [0, -bodyHeight * 0.35, spec.length * 0.5], [spec.width * 0.96, 0.12, 0.12]);
    this.addBox(body, this.trimMaterial, [0, -bodyHeight * 0.35, -spec.length * 0.5], [spec.width * 0.96, 0.12, 0.12]);
    for (const side of [-1, 1]) {
      this.addBox(
        body,
        this.headlightMaterial,
        [side * spec.width * 0.32, bodyHeight * 0.15, spec.length * 0.5 + 0.01],
        [0.28, 0.16, 0.06],
        undefined,
        undefined,
        lightMeshes,
      );
      this.addBox(
        body,
        this.taillightMaterial,
        [side * spec.width * 0.32, bodyHeight * 0.15, -spec.length * 0.5 - 0.01],
        [0.25, 0.14, 0.06],
        undefined,
        undefined,
        lightMeshes,
      );
    }
    if (kind === 'taxi') {
      this.addBox(
        body,
        this.taxiSignMaterial,
        [0, roofY + 0.16, cabinZ],
        [0.55, 0.18, 0.25],
        undefined,
        undefined,
        lightMeshes,
      );
    }

    const wheels: WheelState[] = [];
    for (const front of [true, false]) {
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        const localX = side * spec.track * 0.5;
        const localZ = (front ? 1 : -1) * spec.wheelbase * 0.5;
        pivot.position.set(
          localX,
          VEHICLE_TUNING.suspensionMountY - VEHICLE_TUNING.suspensionRestLength + VEHICLE_TUNING.restCompression,
          localZ,
        );
        const mesh = new THREE.Mesh(this.tireGeometry(spec.wheelRadius), this.tireMaterial);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        pivot.add(mesh);
        group.add(pivot);
        wheels.push({
          localX,
          localZ,
          front,
          pivot,
          mesh,
          compression: VEHICLE_TUNING.restCompression,
          load: 0,
          steerAngle: 0,
          spin: 0,
          contact: true,
        });
      }
    }
    return { group, body, paintMeshes, glassMeshes, lightMeshes, wheels };
  }

  private step(dt: number): void {
    for (const car of this.vehicles.values()) {
      if (car.destroyed) {
        this.stepDestroyed(car, dt);
        continue;
      }
      if (car.id === this.playerId) {
        car.input = sanitizeVehicleInput(this.playerInput);
      } else if (car.ai) {
        this.updateAI(car);
      } else {
        car.input = { ...ZERO_INPUT };
      }
      this.stepVehicle(car, dt);
    }
    this.resolveCarCollisions();
    for (const car of this.vehicles.values()) this.resolveBounds(car);
  }

  private updateAI(car: VehicleState): void {
    const ai = car.ai;
    if (!ai || ai.paused || ai.route.length < 2) {
      car.input = { ...ZERO_INPUT };
      return;
    }
    const forward = headingForward(car.heading);
    const forwardSpeed = car.velocity.x * forward.x + car.velocity.z * forward.z;
    const speed = Math.abs(forwardSpeed);
    let target = ai.route[ai.waypoint];
    let dx = target.x - car.position.x;
    let dz = target.z - car.position.z;
    const lookahead = 3.5 + speed * 0.55;
    if (dx * dx + dz * dz < lookahead * lookahead) {
      ai.waypoint = (ai.waypoint + 1) % ai.route.length;
      target = ai.route[ai.waypoint];
      dx = target.x - car.position.x;
      dz = target.z - car.position.z;
    }
    const desired = Math.atan2(dx, dz);
    const difference = wrapAngle(desired - car.heading);
    const targetSpeed = clamp(11.5 - Math.abs(difference) * 5.5, 4.5, 11.5);
    let throttle = clamp((targetSpeed - speed) * 0.42, 0, 1);
    if (speed > targetSpeed + 2) throttle = -0.72;
    car.input = {
      throttle,
      steer: clamp(difference * 1.8, -1, 1),
      handbrake: false,
    };
  }

  private stepDestroyed(car: VehicleState, dt: number): void {
    car.velocity.multiplyScalar(Math.exp(-3.2 * dt));
    car.velocity.y -= VEHICLE_TUNING.gravity * dt;
    car.position.addScaledVector(car.velocity, dt);
    const minimumY = car.spec.wheelRadius + 0.12;
    if (car.position.y < minimumY) {
      car.position.y = minimumY;
      car.velocity.y = Math.max(0, -car.velocity.y * 0.15);
    }
    car.yawRate *= Math.exp(-4 * dt);
    car.heading = wrapAngle(car.heading + car.yawRate * dt);
    car.skid = 0;
    car.rpm = 800;
    car.gear = 0;
    this.sanitizeState(car);
  }

  private stepVehicle(car: VehicleState, dt: number): void {
    const spec = car.spec;
    const input = sanitizeVehicleInput(car.input);
    car.input = input;
    const forward2 = headingForward(car.heading);
    const right2 = headingRight(car.heading);
    const forward = new THREE.Vector3(forward2.x, 0, forward2.z);
    const right = new THREE.Vector3(right2.x, 0, right2.z);
    const forwardSpeed = car.velocity.dot(forward);
    const totalForce = new THREE.Vector3();
    let torque = 0;
    let suspensionLoad = 0;
    let maxSlip = 0;
    const springStiffness = (spec.mass * VEHICLE_TUNING.gravity) / (4 * VEHICLE_TUNING.restCompression);
    const springDamper = 2 * Math.sqrt(springStiffness * spec.mass * 0.25) * 0.42;
    const restDistance = VEHICLE_TUNING.suspensionRestLength + spec.wheelRadius;

    for (const wheel of car.wheels) {
      const mount = new THREE.Vector3(wheel.localX, VEHICLE_TUNING.suspensionMountY, wheel.localZ)
        .applyAxisAngle(UP, car.heading)
        .add(car.position);
      const compression = clamp(
        restDistance - mount.y,
        0,
        VEHICLE_TUNING.suspensionMaxCompression,
      );
      const contact = mount.y <= restDistance + VEHICLE_TUNING.suspensionContactMargin && mount.y >= -0.25;
      const spring = contact
        ? clamp(
            springStiffness * compression - springDamper * car.velocity.y,
            0,
            spec.mass * VEHICLE_TUNING.gravity * 2.5,
          )
        : 0;
      wheel.compression = compression;
      wheel.load = spring;
      wheel.contact = contact;
      suspensionLoad += spring;
      totalForce.y += spring;

      if (!contact) {
        wheel.steerAngle = 0;
        continue;
      }
      const offset = new THREE.Vector3(wheel.localX, 0, wheel.localZ)
        .applyAxisAngle(UP, car.heading);
      const rotationalVelocity = right.clone().multiplyScalar(wheel.localZ * car.yawRate)
        .add(forward.clone().multiplyScalar(-wheel.localX * car.yawRate));
      const wheelVelocity = car.velocity.clone().add(rotationalVelocity);
      const steerAngle = wheel.front
        ? speedSensitiveSteering(input.steer, forwardSpeed, spec.steerMax)
        : 0;
      wheel.steerAngle = steerAngle;
      const wheelForward = forward.clone().multiplyScalar(Math.cos(steerAngle))
        .add(right.clone().multiplyScalar(Math.sin(steerAngle)));
      const wheelRight = right.clone().multiplyScalar(Math.cos(steerAngle))
        .add(forward.clone().multiplyScalar(-Math.sin(steerAngle)));
      const longitudinal = wheelVelocity.dot(wheelForward);
      const lateral = wheelVelocity.dot(wheelRight);
      const slip = Math.atan2(lateral, Math.max(Math.abs(longitudinal), 1.1));
      maxSlip = Math.max(maxSlip, Math.abs(slip));
      const grip = input.handbrake && !wheel.front ? spec.grip * 0.28 : spec.grip;
      let lateralForce = clampTireForce(-slip * spec.corneringStiffness, spring, grip);
      lateralForce *= clamp(Math.abs(longitudinal) / 1.2, 0, 1);
      const lateralVector = wheelRight.clone().multiplyScalar(lateralForce);
      totalForce.add(lateralVector);
      torque += offset.z * lateralVector.x - offset.x * lateralVector.z;

      if (input.handbrake && !wheel.front && Math.abs(longitudinal) > 0.15) {
        const lockMagnitude = Math.min(
          Math.abs(longitudinal) * spec.mass * 1.5,
          spec.brakeForce * 0.22,
        );
        const lockVector = wheelForward.clone().multiplyScalar(-Math.sign(longitudinal) * lockMagnitude);
        totalForce.add(lockVector);
        torque += offset.z * lockVector.x - offset.x * lockVector.z;
      }
    }

    let driveForce = 0;
    if (input.throttle > 0) {
      driveForce = forwardSpeed < -0.2
        ? -spec.brakeForce * input.throttle
        : engineForceAtSpeed(forwardSpeed, spec.maxSpeed, spec.engineForce) * input.throttle;
    } else if (input.throttle < 0) {
      driveForce = forwardSpeed > 0.2
        ? spec.brakeForce * input.throttle
        : -engineForceAtSpeed(forwardSpeed, spec.maxSpeed * 0.28, spec.engineForce * 0.42) * -input.throttle;
    }
    totalForce.addScaledVector(forward, driveForce);

    const rolling = spec.mass * VEHICLE_TUNING.gravity * 0.012;
    const drag = spec.dragCoefficient * forwardSpeed * Math.abs(forwardSpeed);
    const resistanceMagnitude = Math.min(
      Math.abs(forwardSpeed) * spec.mass * 2,
      rolling + Math.abs(drag),
    );
    totalForce.addScaledVector(forward, -Math.sign(forwardSpeed) * resistanceMagnitude);
    if (input.handbrake && Math.abs(forwardSpeed) > 0.1) {
      totalForce.addScaledVector(forward, -Math.sign(forwardSpeed) * spec.brakeForce * 0.35);
    }
    totalForce.y -= spec.mass * VEHICLE_TUNING.gravity;

    car.lateralAccel = totalForce.dot(right) / spec.mass;
    car.longitudinalAccel = totalForce.dot(forward) / spec.mass;
    car.rollTarget = clamp(car.lateralAccel * VEHICLE_TUNING.bodyRollScale, -0.13, 0.13);
    car.pitchTarget = clamp(-car.longitudinalAccel * VEHICLE_TUNING.bodyPitchScale, -0.1, 0.1);
    car.load = suspensionLoad / (spec.mass * VEHICLE_TUNING.gravity);
    car.skid = Math.max(
      car.skid * 0.88,
      clamp((maxSlip - 0.08) * 3 + (input.handbrake && Math.abs(forwardSpeed) > 4 ? 0.35 : 0), 0, 1),
    );
    const gearRpm = gearAndRpm(forwardSpeed, spec.maxSpeed, input.throttle);
    car.gear = gearRpm.gear;
    car.rpm = gearRpm.rpm;

    car.yawRate += (torque / ((spec.mass * (spec.length * spec.length + spec.width * spec.width)) / 12)) * dt;
    car.yawRate *= Math.exp(-VEHICLE_TUNING.yawDamping * dt);
    car.yawRate = clamp(car.yawRate, -VEHICLE_TUNING.maxYawRate, VEHICLE_TUNING.maxYawRate);
    car.velocity.addScaledVector(totalForce, dt / spec.mass);
    const velocityLength = car.velocity.length();
    if (velocityLength > VEHICLE_TUNING.maxVelocity) {
      car.velocity.multiplyScalar(VEHICLE_TUNING.maxVelocity / velocityLength);
    }
    car.position.addScaledVector(car.velocity, dt);
    car.heading = wrapAngle(car.heading + car.yawRate * dt);

    const minimumY = spec.wheelRadius + 0.12;
    if (car.position.y < minimumY) {
      car.position.y = minimumY;
      car.velocity.y = Math.max(0, -car.velocity.y * 0.15);
    }
    this.sanitizeState(car);
    this.resolveStructuralCollisions(car);
    this.resolveBounds(car);
  }

  private sanitizeState(car: VehicleState): void {
    if (
      !Number.isFinite(car.position.x) ||
      !Number.isFinite(car.position.y) ||
      !Number.isFinite(car.position.z) ||
      !Number.isFinite(car.velocity.x) ||
      !Number.isFinite(car.velocity.y) ||
      !Number.isFinite(car.velocity.z) ||
      !Number.isFinite(car.heading) ||
      !Number.isFinite(car.yawRate)
    ) {
      car.position.set(0, car.spec.wheelRadius + 0.41, 0);
      car.velocity.set(0, 0, 0);
      car.heading = 0;
      car.yawRate = 0;
    }
  }

  private chunkBox(chunk: StructuralChunkDef): AABB {
    return {
      minX: chunk.center[0] - chunk.size[0] * 0.5,
      minY: chunk.center[1] - chunk.size[1] * 0.5,
      minZ: chunk.center[2] - chunk.size[2] * 0.5,
      maxX: chunk.center[0] + chunk.size[0] * 0.5,
      maxY: chunk.center[1] + chunk.size[1] * 0.5,
      maxZ: chunk.center[2] + chunk.size[2] * 0.5,
    };
  }

  private resolveStructuralCollisions(car: VehicleState): void {
    if (car.destroyed) return;
    const spec = car.spec;
    const cos = Math.abs(Math.cos(car.heading));
    const sin = Math.abs(Math.sin(car.heading));
    const halfX = cos * spec.width * 0.5 + sin * spec.length * 0.5;
    const halfZ = sin * spec.width * 0.5 + cos * spec.length * 0.5;
    const chunks = this.structural.queryAABB(
      car.position.x - halfX - 0.6,
      0,
      car.position.z - halfZ - 0.6,
      car.position.x + halfX + 0.6,
      car.position.y + spec.height + 1,
      car.position.z + halfZ + 0.6,
    );
    if (chunks.length === 0) return;
    const forward = headingForward(car.heading);
    const sphereRadius = spec.width * 0.48;
    const offsets = [-spec.length * 0.28, 0, spec.length * 0.28];

    for (const chunk of chunks) {
      if (car.destroyed) return;
      const box = this.chunkBox(chunk);
      for (const offset of offsets) {
        const center = new THREE.Vector3(
          car.position.x + forward.x * offset,
          car.position.y,
          car.position.z + forward.z * offset,
        );
        const closest = new THREE.Vector3(
          clamp(center.x, box.minX, box.maxX),
          clamp(center.y, box.minY, box.maxY),
          clamp(center.z, box.minZ, box.maxZ),
        );
        const delta = center.clone().sub(closest);
        let distance = delta.length();
        let normal: THREE.Vector3;
        let penetration: number;
        if (distance > 1e-6) {
          if (distance >= sphereRadius) continue;
          normal = delta.multiplyScalar(1 / distance);
          penetration = sphereRadius - distance;
        } else {
          const left = center.x - box.minX;
          const right = box.maxX - center.x;
          const back = center.z - box.minZ;
          const front = box.maxZ - center.z;
          const down = center.y - box.minY;
          const up = box.maxY - center.y;
          const nearest = Math.min(left, right, back, front, down, up);
          normal = new THREE.Vector3();
          if (nearest === left) normal.x = -1;
          else if (nearest === right) normal.x = 1;
          else if (nearest === back) normal.z = -1;
          else if (nearest === front) normal.z = 1;
          else if (nearest === down) normal.y = -1;
          else normal.y = 1;
          penetration = sphereRadius + nearest;
          distance = 0;
        }
        const point = closest.clone();
        const normalImpact = Math.max(0, -car.velocity.dot(normal));
        let smashed = false;
        let impulseMagnitude = 0;
        if (normalImpact > VEHICLE_TUNING.structureDamageThreshold && this.canCollide(car, `chunk:${chunk.id}`)) {
          impulseMagnitude = normalImpact * (1 + VEHICLE_TUNING.structureRestitution) * spec.mass;
          const direction = normal.clone().negate();
          const source: DamageSource = {
            type: 'vehicle',
            id: car.id,
            direction,
            impulse: normal.clone().multiplyScalar(-impulseMagnitude),
          };
          const damage = (normalImpact - VEHICLE_TUNING.structureDamageThreshold) * VEHICLE_TUNING.structureDamageScale;
          const result = this.structural.applyDamage(chunk.id, damage, point, source);
          smashed = result.destroyedIds.includes(chunk.id);
          this.markCollision(car, `chunk:${chunk.id}`);
          this.events.emit('vehicle:collision', {
            vehicleId: car.id,
            impact: normalImpact,
            point: vector(point),
            other: 'chunk',
          });
          this.damageVehicle(car.id, Math.max(0, normalImpact - 2) * VEHICLE_TUNING.vehicleImpactDamageScale, 'collision');
        }
        if (car.destroyed) return;
        const correction = smashed ? penetration * 0.08 : penetration;
        car.position.addScaledVector(normal, correction);
        if (normalImpact > 0) {
          const bounce = normalImpact * (1 + VEHICLE_TUNING.structureRestitution) * (smashed ? 0.25 : 1);
          car.velocity.addScaledVector(normal, bounce);
        }
        // Only the deepest sphere needs a positional correction for this chunk.
        break;
      }
    }
  }

  private resolveCarCollisions(): void {
    const cars = [...this.vehicles.values()];
    for (let i = 0; i < cars.length; i += 1) {
      const a = cars[i];
      for (let j = i + 1; j < cars.length; j += 1) {
        const b = cars[j];
        if (a.destroyed && b.destroyed) continue;
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const broadphase = (a.spec.length + b.spec.length) * 0.55;
        if (dx * dx + dz * dz > broadphase * broadphase) continue;
        const forwardA = headingForward(a.heading);
        const forwardB = headingForward(b.heading);
        const offsetsA = [-a.spec.length * 0.28, 0, a.spec.length * 0.28];
        const offsetsB = [-b.spec.length * 0.28, 0, b.spec.length * 0.28];
        const radiusA = a.spec.width * 0.48;
        const radiusB = b.spec.width * 0.48;
        let contacted = false;
        for (const offsetA of offsetsA) {
          const centerA = new THREE.Vector3(
            a.position.x + forwardA.x * offsetA,
            a.position.y,
            a.position.z + forwardA.z * offsetA,
          );
          for (const offsetB of offsetsB) {
            const centerB = new THREE.Vector3(
              b.position.x + forwardB.x * offsetB,
              b.position.y,
              b.position.z + forwardB.z * offsetB,
            );
            const delta = centerB.clone().sub(centerA);
            let distance = delta.length();
            const minimum = radiusA + radiusB;
            if (distance >= minimum) continue;
            let normal: THREE.Vector3;
            if (distance > 1e-6) normal = delta.multiplyScalar(1 / distance);
            else {
              const forward = headingForward(a.heading);
              normal = new THREE.Vector3(forward.x, 0, forward.z);
              distance = 0;
            }
            const penetration = minimum - distance;
            const invMassA = a.destroyed ? 0 : 1 / a.spec.mass;
            const invMassB = b.destroyed ? 0 : 1 / b.spec.mass;
            const invMassSum = invMassA + invMassB;
            if (invMassSum <= 0) continue;
            a.position.addScaledVector(normal, -penetration * invMassA / invMassSum);
            b.position.addScaledVector(normal, penetration * invMassB / invMassSum);
            const relativeVelocity = b.velocity.clone().sub(a.velocity);
            const normalSpeed = relativeVelocity.dot(normal);
            if (normalSpeed < 0) {
              const impact = -normalSpeed;
              const impulse = -(1 + VEHICLE_TUNING.carRestitution) * normalSpeed / invMassSum;
              a.velocity.addScaledVector(normal, -impulse * invMassA);
              b.velocity.addScaledVector(normal, impulse * invMassB);
              if (impact > VEHICLE_TUNING.structureDamageThreshold) {
                const point = centerA.clone().addScaledVector(normal, radiusA);
                if (!a.destroyed && this.canCollide(a, `car:${b.id}`)) {
                  this.markCollision(a, `car:${b.id}`);
                  this.events.emit('vehicle:collision', {
                    vehicleId: a.id,
                    impact,
                    point: vector(point),
                    other: 'vehicle',
                  });
                  this.damageVehicle(a.id, impact * VEHICLE_TUNING.carImpactDamageScale, 'collision');
                }
                if (!b.destroyed && this.canCollide(b, `car:${a.id}`)) {
                  this.markCollision(b, `car:${a.id}`);
                  this.events.emit('vehicle:collision', {
                    vehicleId: b.id,
                    impact,
                    point: vector(point),
                    other: 'vehicle',
                  });
                  this.damageVehicle(b.id, impact * VEHICLE_TUNING.carImpactDamageScale, 'collision');
                }
              }
            }
            contacted = true;
            break;
          }
          if (contacted) break;
        }
      }
    }
  }

  private resolveBounds(car: VehicleState): void {
    const bounds = this.city.mapBounds;
    const cos = Math.abs(Math.cos(car.heading));
    const sin = Math.abs(Math.sin(car.heading));
    const halfX = cos * car.spec.width * 0.5 + sin * car.spec.length * 0.5;
    const halfZ = sin * car.spec.width * 0.5 + cos * car.spec.length * 0.5;
    const minX = bounds.minX + halfX;
    const maxX = bounds.maxX - halfX;
    const minZ = bounds.minZ + halfZ;
    const maxZ = bounds.maxZ - halfZ;
    let impact = 0;
    let hit = false;
    if (car.position.x < minX) {
      impact = Math.max(impact, -car.velocity.x);
      car.position.x = minX;
      car.velocity.x = Math.abs(car.velocity.x) * VEHICLE_TUNING.boundsRestitution;
      hit = true;
    } else if (car.position.x > maxX) {
      impact = Math.max(impact, car.velocity.x);
      car.position.x = maxX;
      car.velocity.x = -Math.abs(car.velocity.x) * VEHICLE_TUNING.boundsRestitution;
      hit = true;
    }
    if (car.position.z < minZ) {
      impact = Math.max(impact, -car.velocity.z);
      car.position.z = minZ;
      car.velocity.z = Math.abs(car.velocity.z) * VEHICLE_TUNING.boundsRestitution;
      hit = true;
    } else if (car.position.z > maxZ) {
      impact = Math.max(impact, car.velocity.z);
      car.position.z = maxZ;
      car.velocity.z = -Math.abs(car.velocity.z) * VEHICLE_TUNING.boundsRestitution;
      hit = true;
    }
    if (hit && impact > VEHICLE_TUNING.structureDamageThreshold && !car.destroyed && this.canCollide(car, 'world')) {
      this.markCollision(car, 'world');
      this.events.emit('vehicle:collision', {
        vehicleId: car.id,
        impact,
        point: vector(car.position),
        other: 'world',
      });
      this.damageVehicle(car.id, (impact - 2) * VEHICLE_TUNING.vehicleImpactDamageScale, 'bounds');
    }
  }

  private canCollide(car: VehicleState, key: string): boolean {
    const last = car.collisionTimes.get(key) ?? -Infinity;
    return this.simTime - last >= VEHICLE_TUNING.collisionCooldown;
  }

  private markCollision(car: VehicleState, key: string): void {
    car.collisionTimes.set(key, this.simTime);
  }

  private raycastCar(
    car: VehicleState,
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDist: number,
  ): { distance: number; normal: THREE.Vector3 } | null {
    const cos = Math.cos(car.heading);
    const sin = Math.sin(car.heading);
    const relative = origin.clone().sub(car.position);
    const localOrigin = new THREE.Vector3(
      cos * relative.x - sin * relative.z,
      relative.y - 0.1,
      sin * relative.x + cos * relative.z,
    );
    const localDirection = new THREE.Vector3(
      cos * direction.x - sin * direction.z,
      direction.y,
      sin * direction.x + cos * direction.z,
    ).normalize();
    const half = new THREE.Vector3(car.spec.width * 0.5, car.spec.height * 0.5, car.spec.length * 0.5);
    let near = 0;
    let far = maxDist;
    let localNormal = new THREE.Vector3();
    const axes: [number, number, number][] = [
      [localOrigin.x, localDirection.x, half.x],
      [localOrigin.y, localDirection.y, half.y],
      [localOrigin.z, localDirection.z, half.z],
    ];
    for (let axis = 0; axis < 3; axis += 1) {
      const [o, d, h] = axes[axis];
      if (Math.abs(d) < 1e-8) {
        if (o < -h || o > h) return null;
        continue;
      }
      let entry = (-h - o) / d;
      let exit = (h - o) / d;
      const normal = new THREE.Vector3();
      normal.setComponent(axis, d > 0 ? -1 : 1);
      if (entry > exit) [entry, exit] = [exit, entry];
      if (entry > near) {
        near = entry;
        localNormal = normal;
      }
      far = Math.min(far, exit);
      if (near > far) return null;
    }
    if (far < 0 || near > maxDist) return null;
    if (localNormal.lengthSq() < 1e-8) localNormal.copy(localDirection).negate();
    const normal = new THREE.Vector3(
      cos * localNormal.x + sin * localNormal.z,
      localNormal.y,
      -sin * localNormal.x + cos * localNormal.z,
    ).normalize();
    return { distance: near, normal };
  }

  private updateVisuals(dt: number): void {
    const blend = 1 - Math.exp(-VEHICLE_TUNING.bodyVisualResponse * Math.max(0, dt));
    for (const car of this.vehicles.values()) {
      car.group.position.copy(car.position);
      car.group.rotation.y = car.heading;
      if (!car.destroyed) {
        car.roll += (car.rollTarget - car.roll) * blend;
        car.pitch += (car.pitchTarget - car.pitch) * blend;
        car.body.rotation.x = car.pitch;
        car.body.rotation.z = car.roll;
      }
      const forward = headingForward(car.heading);
      const forwardSpeed = car.velocity.x * forward.x + car.velocity.z * forward.z;
      for (const wheel of car.wheels) {
        wheel.pivot.position.y = VEHICLE_TUNING.suspensionMountY
          - VEHICLE_TUNING.suspensionRestLength + wheel.compression;
        wheel.pivot.rotation.y = wheel.steerAngle;
        if (wheel.contact && !car.destroyed) {
          wheel.spin += (forwardSpeed * dt) / car.spec.wheelRadius;
          wheel.mesh.rotation.x = wheel.spin;
        }
      }
    }
  }

  private emitEngine(_elapsed: number): void {
    const car = this.activeCar();
    if (!car) {
      this.events.emit('vehicle:engine', {
        active: false,
        rpm: 800,
        load: 0,
        speed: 0,
        skid: 0,
        kind: 'sedan',
      });
      return;
    }
    const forward = headingForward(car.heading);
    const speed = car.velocity.x * forward.x + car.velocity.z * forward.z;
    this.events.emit('vehicle:engine', {
      active: true,
      rpm: car.rpm,
      load: clamp(Math.abs(car.input.throttle) + Math.max(0, car.load - 1) * 0.2, 0, 1),
      speed: Math.abs(speed),
      skid: car.skid,
      kind: car.kind,
    });
  }

  private destroyVehicle(car: VehicleState): void {
    if (car.destroyed || car.explosionEmitted) return;
    car.destroyed = true;
    car.explosionEmitted = true;
    car.hp = 0;
    car.input = { ...ZERO_INPUT };
    car.velocity.multiplyScalar(0.18);
    car.yawRate = 0;
    for (const mesh of [...car.paintMeshes, ...car.glassMeshes]) mesh.material = this.charredMaterial;
    for (const mesh of car.lightMeshes) mesh.visible = false;
    car.body.position.y = -0.08;
    car.body.rotation.z = 0.08;
    if (this.playerId === car.id) this.playerId = null;
    const position = car.position.clone();
    position.y += 0.35;
    this.events.emit('vehicle:destroyed', {
      vehicleId: car.id,
      position: vector(position),
      name: car.name,
    });
    this.events.emit('vehicle:explode', {
      vehicleId: car.id,
      position: vector(position),
      radius: SHARED_VEHICLE.explosionRadius,
      damage: SHARED_VEHICLE.explosionDamage,
      impulse: SHARED_VEHICLE.explosionImpulse,
      source: 'vehicle',
      sourceId: car.id,
    });
  }
}

import * as THREE from 'three';
import { WEAPONS, WEAPON_ORDER } from '../game/config';
import type { EventBus } from '../game/events';
import type {
  CityData,
  DamageResult,
  DamageSource,
  GlassHit,
  NpcRayHit,
  StructuralHit,
  Vec3,
  VehicleHudState,
  VehicleRayHit,
  WeaponDef,
  WeaponHudState,
  WeaponId,
} from '../game/types';
import { createToonMaterial } from '../render/materials';
import type { NpcQuery } from '../player/contracts';

export interface WeaponStructuralSystem {
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): StructuralHit | null;
  applyDamage(
    chunkId: number,
    amount: number,
    hitPoint?: Vec3,
    source?: DamageSource,
  ): DamageResult;
}

export interface WeaponBuildingsSystem {
  raycastGlass(origin: Vec3, direction: Vec3, maxDist: number): GlassHit | null;
  shatterGlass(paneId: number, point?: Vec3, direction?: Vec3): boolean;
}

export interface WeaponVehicleSystem {
  raycast(origin: Vec3, direction: Vec3, maxDist: number): VehicleRayHit | null;
  damageVehicle(id: number, amount: number, source?: string): void;
  getVehicleHud(id: number): VehicleHudState | null;
}

export interface WeaponContext {
  scene: THREE.Scene;
  events: EventBus;
  structural: WeaponStructuralSystem;
  buildings: WeaponBuildingsSystem;
  vehicles: WeaponVehicleSystem;
  npcs?: NpcQuery | null;
  city: CityData;
  getAimRay: () => { origin: THREE.Vector3; direction: THREE.Vector3 };
  getMuzzle: () => THREE.Vector3;
  isAiming: () => boolean;
  getMovement: () => { speed: number; sprinting: boolean };
  applyRecoil: (weapon: WeaponDef) => void;
}

interface WeaponRuntime {
  def: WeaponDef;
  ammo: number;
  reloading: boolean;
  reloadRemaining: number;
  cooldown: number;
  recoilHeat: number;
}

interface Rocket {
  mesh: THREE.Group;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
}

type Surface = 'structure' | 'glass' | 'vehicle' | 'npc' | 'ground' | 'prop';

interface ShotHit {
  surface: Surface;
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  direction: THREE.Vector3;
  chunkId?: number;
  paneId?: number;
  vehicleId?: number;
  npcId?: number;
}

const UP = new THREE.Vector3(0, 1, 0);

function asVector(value: Vec3): THREE.Vector3 {
  return new THREE.Vector3(value.x, value.y, value.z);
}

function disposeObject(object: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      geometries.add(child.geometry);
      const childMaterials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of childMaterials) materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  object.removeFromParent();
}

/** Owns weapon state, hitscan resolution, and visible rocket projectiles. */
export class WeaponSystem {
  private readonly context: WeaponContext;
  private readonly runtimes = new Map<WeaponId, WeaponRuntime>();
  private readonly rockets: Rocket[] = [];
  private active: WeaponId = 'sidearm';
  private triggerHeld = false;

  constructor(context: WeaponContext) {
    this.context = context;
    for (const id of WEAPON_ORDER) {
      const def = WEAPONS[id];
      this.runtimes.set(id, {
        def,
        ammo: def.magazine,
        reloading: false,
        reloadRemaining: 0,
        cooldown: 0,
        recoilHeat: 0,
      });
    }
  }

  getActiveWeapon(): WeaponId {
    return this.active;
  }

  getWeaponStates(): WeaponHudState[] {
    return WEAPON_ORDER.map((id) => {
      const runtime = this.runtimes.get(id)!;
      return {
        id,
        name: runtime.def.name,
        shortName: runtime.def.shortName,
        slot: runtime.def.slot,
        ammo: runtime.ammo,
        reserve: 999,
        magazine: runtime.def.magazine,
        reloading: runtime.reloading,
        reloadProgress: runtime.reloading
          ? 1 - Math.max(0, runtime.reloadRemaining) / runtime.def.reloadTime
          : 0,
      };
    });
  }

  getSpread(aiming: boolean, speed = 0, sprinting = false): number {
    const runtime = this.runtimes.get(this.active)!;
    const base = aiming ? runtime.def.aimSpread : runtime.def.spread;
    return base + Math.min(0.018, speed * 0.0008) + (sprinting ? 0.008 : 0) + runtime.recoilHeat * 0.12;
  }

  canFire(canControl: boolean): boolean {
    const runtime = this.runtimes.get(this.active)!;
    return canControl && !runtime.reloading && runtime.cooldown <= 0 && runtime.ammo > 0;
  }

  triggerDown(canControl: boolean): void {
    this.triggerHeld = true;
    if (!this.runtimes.get(this.active)!.def.auto) this.tryFire(canControl);
  }

  triggerUp(): void {
    this.triggerHeld = false;
  }

  tryFire(canControl: boolean): boolean {
    const runtime = this.runtimes.get(this.active)!;
    const def = runtime.def;
    if (!canControl || runtime.reloading || runtime.cooldown > 0) return false;
    if (runtime.ammo <= 0) {
      runtime.cooldown = 0.25;
      this.context.events.emit('weapon:empty', { weaponId: def.id });
      return false;
    }

    runtime.ammo -= 1;
    runtime.cooldown = 1 / def.fireRate;
    runtime.recoilHeat += def.recoil;
    this.triggerHeld = def.auto;
    const ray = this.context.getAimRay();
    const movement = this.context.getMovement();
    const direction = this.applySpread(
      ray.direction,
      this.getSpread(this.context.isAiming(), movement.speed, movement.sprinting),
    );
    const muzzle = this.context.getMuzzle();
    this.context.applyRecoil(def);

    if (def.projectile === 'rocket') {
      this.spawnRocket(muzzle, direction, def);
    }
    this.context.events.emit('weapon:fire', {
      weaponId: def.id,
      origin: ray.origin,
      direction,
      muzzle,
    });
    this.context.events.emit('camera:shake', { strength: def.shake, duration: 0.14 });

    if (def.projectile === 'hitscan') {
      const hit = this.castRay(ray.origin, direction, def.range, false);
      if (hit) this.applyDirectHit(hit, def, 'bullet');
    }
    return true;
  }

  reload(): boolean {
    const runtime = this.runtimes.get(this.active)!;
    if (runtime.reloading || runtime.ammo >= runtime.def.magazine) return false;
    runtime.reloading = true;
    runtime.reloadRemaining = runtime.def.reloadTime;
    this.triggerHeld = false;
    this.context.events.emit('weapon:reloadStart', {
      weaponId: runtime.def.id,
      duration: runtime.def.reloadTime,
    });
    return true;
  }

  switchTo(id: WeaponId): void {
    if (id === this.active || !this.runtimes.has(id)) return;
    const previous = this.runtimes.get(this.active)!;
    previous.reloading = false;
    previous.reloadRemaining = 0;
    this.active = id;
    this.triggerHeld = false;
    this.context.events.emit('weapon:switch', { weaponId: id });
  }

  cycle(direction: number): void {
    const index = WEAPON_ORDER.indexOf(this.active);
    const next = (index + (direction >= 0 ? 1 : -1) + WEAPON_ORDER.length) % WEAPON_ORDER.length;
    this.switchTo(WEAPON_ORDER[next]);
  }

  refill(): void {
    for (const runtime of this.runtimes.values()) {
      runtime.ammo = runtime.def.magazine;
      runtime.reloading = false;
      runtime.reloadRemaining = 0;
      runtime.cooldown = 0;
      runtime.recoilHeat = 0;
    }
    this.triggerHeld = false;
  }

  update(dt: number, canControl: boolean): void {
    const step = Math.max(0, Math.min(dt, 0.05));
    for (const runtime of this.runtimes.values()) {
      runtime.cooldown = Math.max(0, runtime.cooldown - step);
      runtime.recoilHeat = Math.max(0, runtime.recoilHeat - step * 0.22);
      if (!runtime.reloading) continue;
      runtime.reloadRemaining -= step;
      if (runtime.reloadRemaining <= 0) {
        runtime.reloading = false;
        runtime.reloadRemaining = 0;
        runtime.ammo = runtime.def.magazine;
        this.context.events.emit('weapon:reloadEnd', { weaponId: runtime.def.id });
      }
    }
    if (canControl && this.triggerHeld && this.runtimes.get(this.active)!.def.auto) {
      this.tryFire(true);
    }
    this.updateRockets(step);
  }

  getDebugState(): Record<string, unknown> {
    const runtime = this.runtimes.get(this.active)!;
    return {
      activeWeapon: this.active,
      ammo: runtime.ammo,
      reloading: runtime.reloading,
      rockets: this.rockets.length,
    };
  }

  clearRockets(): void {
    while (this.rockets.length) this.removeRocket(this.rockets.length - 1);
  }

  dispose(): void {
    this.clearRockets();
    this.triggerHeld = false;
  }

  private applySpread(direction: THREE.Vector3, spread: number): THREE.Vector3 {
    const normalized = direction.clone().normalize();
    if (spread <= 0 || !Number.isFinite(spread)) return normalized;
    const reference = Math.abs(normalized.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : UP;
    const right = new THREE.Vector3().crossVectors(normalized, reference).normalize();
    const up = new THREE.Vector3().crossVectors(right, normalized).normalize();
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random()) * spread;
    return normalized
      .addScaledVector(right, Math.cos(angle) * radius)
      .addScaledVector(up, Math.sin(angle) * radius)
      .normalize();
  }

  private castRay(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
    includeBounds: boolean,
  ): ShotHit | null {
    let best: ShotHit | null = null;
    const consider = (hit: ShotHit | null) => {
      if (!hit || hit.distance < 0 || hit.distance > maxDistance) return;
      if (!best || hit.distance < best.distance) best = hit;
    };

    const structural = this.context.structural.raycast(origin, direction, maxDistance);
    if (structural) {
      consider({
        surface: 'structure',
        distance: structural.distance,
        point: asVector(structural.point),
        normal: asVector(structural.normal),
        direction: direction.clone(),
        chunkId: structural.chunkId,
      });
    }
    const glass = this.context.buildings.raycastGlass(origin, direction, maxDistance);
    if (glass) {
      consider({
        surface: 'glass',
        distance: glass.distance,
        point: asVector(glass.point),
        normal: asVector(glass.normal),
        direction: direction.clone(),
        paneId: glass.paneId,
      });
    }
    const vehicle = this.context.vehicles.raycast(origin, direction, maxDistance);
    if (vehicle) {
      consider({
        surface: 'vehicle',
        distance: vehicle.distance,
        point: asVector(vehicle.point),
        normal: asVector(vehicle.normal),
        direction: direction.clone(),
        vehicleId: vehicle.vehicleId,
      });
    }
    const npc = this.context.npcs?.raycast(origin, direction, maxDistance) ?? null;
    if (npc) {
      consider({
        surface: 'npc',
        distance: npc.distance,
        point: asVector(npc.point),
        normal: direction.clone().negate(),
        direction: direction.clone(),
        npcId: npc.npcId,
      });
    }

    if (direction.y < -0.000001) {
      const distance = -origin.y / direction.y;
      if (distance >= 0 && distance <= maxDistance) {
        consider({
          surface: 'ground',
          distance,
          point: origin.clone().addScaledVector(direction, distance),
          normal: new THREE.Vector3(0, 1, 0),
          direction: direction.clone(),
        });
      }
    }

    if (includeBounds) {
      const boundsHit = this.raycastBounds(origin, direction, maxDistance);
      if (boundsHit) consider(boundsHit);
    }
    return best;
  }

  private raycastBounds(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): ShotHit | null {
    const bounds = this.context.city.mapBounds;
    if (
      origin.x < bounds.minX || origin.x > bounds.maxX ||
      origin.z < bounds.minZ || origin.z > bounds.maxZ
    ) {
      return {
        surface: 'prop',
        distance: 0,
        point: origin.clone(),
        normal: direction.clone().negate(),
        direction: direction.clone(),
      };
    }
    let bestDistance = maxDistance;
    let normal: THREE.Vector3 | null = null;
    const test = (distance: number, axisNormal: THREE.Vector3) => {
      if (distance >= 0 && distance < bestDistance) {
        bestDistance = distance;
        normal = axisNormal;
      }
    };
    if (direction.x > 0.000001) test((bounds.maxX - origin.x) / direction.x, new THREE.Vector3(-1, 0, 0));
    if (direction.x < -0.000001) test((bounds.minX - origin.x) / direction.x, new THREE.Vector3(1, 0, 0));
    if (direction.z > 0.000001) test((bounds.maxZ - origin.z) / direction.z, new THREE.Vector3(0, 0, -1));
    if (direction.z < -0.000001) test((bounds.minZ - origin.z) / direction.z, new THREE.Vector3(0, 0, 1));
    if (!normal || bestDistance > maxDistance) return null;
    return {
      surface: 'prop',
      distance: bestDistance,
      point: origin.clone().addScaledVector(direction, bestDistance),
      normal,
      direction: direction.clone(),
    };
  }

  private applyDirectHit(hit: ShotHit, def: WeaponDef, sourceType: 'bullet' | 'rocket'): void {
    let damage = 0;
    let killed: boolean | undefined;
    if (hit.surface === 'structure' && hit.chunkId !== undefined) {
      const impulse = sourceType === 'rocket'
        ? hit.direction.clone().multiplyScalar(def.explosionImpulse ?? 0)
        : undefined;
      const source: DamageSource = {
        type: sourceType,
        point: hit.point,
        direction: hit.direction,
        impulse,
      };
      const result = this.context.structural.applyDamage(
        hit.chunkId,
        def.structureDamage,
        hit.point,
        source,
      );
      damage = def.structureDamage;
      killed = result.destroyedIds.includes(hit.chunkId);
    } else if (hit.surface === 'glass' && hit.paneId !== undefined) {
      this.context.buildings.shatterGlass(hit.paneId, hit.point, hit.direction);
      damage = def.damage;
    } else if (hit.surface === 'vehicle' && hit.vehicleId !== undefined) {
      const before = this.context.vehicles.getVehicleHud(hit.vehicleId)?.hp;
      this.context.vehicles.damageVehicle(hit.vehicleId, def.vehicleDamage, sourceType);
      const after = this.context.vehicles.getVehicleHud(hit.vehicleId)?.hp;
      damage = def.vehicleDamage;
      if (before !== undefined && after !== undefined) killed = after <= 0 && before > 0;
    } else if (hit.surface === 'npc' && hit.npcId !== undefined) {
      this.context.npcs?.damage(hit.npcId, def.damage, hit.point, hit.direction);
      damage = def.damage;
    }

    this.context.events.emit('weapon:hit', {
      point: hit.point,
      normal: hit.normal,
      surface: hit.surface,
      damage,
      killed,
      vehicleId: hit.vehicleId,
      npcId: hit.npcId,
    });
  }

  private spawnRocket(origin: THREE.Vector3, direction: THREE.Vector3, def: WeaponDef): void {
    const mesh = this.createRocketMesh(def.tracerColor);
    const position = origin.clone();
    mesh.position.copy(position);
    mesh.quaternion.setFromUnitVectors(UP, direction);
    this.context.scene.add(mesh);
    this.rockets.push({
      mesh,
      position,
      velocity: direction.clone().multiplyScalar(def.rocketSpeed ?? 58),
      age: 0,
    });
  }

  private updateRockets(dt: number): void {
    const def = WEAPONS.rocket;
    for (let index = this.rockets.length - 1; index >= 0; index -= 1) {
      const rocket = this.rockets[index];
      rocket.age += dt;
      rocket.velocity.y -= (def.rocketGravity ?? 6.2) * dt;
      const previous = rocket.position.clone();
      const next = previous.clone().addScaledVector(rocket.velocity, dt);
      const segment = next.clone().sub(previous);
      const length = segment.length();
      const direction = length > 0.000001 ? segment.clone().normalize() : rocket.velocity.clone().normalize();
      const hit = length > 0.000001 ? this.castRay(previous, direction, length, true) : null;
      if (hit) {
        this.applyDirectHit(hit, def, 'rocket');
        this.removeRocket(index);
        this.emitRocketExplosion(hit.point);
        continue;
      }

      rocket.position.copy(next);
      rocket.mesh.position.copy(next);
      if (length > 0.000001) rocket.mesh.quaternion.setFromUnitVectors(UP, direction);
      const bounds = this.context.city.mapBounds;
      const outside = next.x < bounds.minX || next.x > bounds.maxX || next.z < bounds.minZ || next.z > bounds.maxZ;
      if (outside || rocket.age >= 6 || next.y < -2) {
        const impact = next.clone();
        impact.x = Math.max(bounds.minX, Math.min(bounds.maxX, impact.x));
        impact.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, impact.z));
        this.removeRocket(index);
        this.context.events.emit('weapon:hit', {
          point: impact,
          surface: 'prop',
          damage: 0,
        });
        this.emitRocketExplosion(impact);
      }
    }
  }

  private emitRocketExplosion(position: THREE.Vector3): void {
    const def = WEAPONS.rocket;
    this.context.events.emit('explosion', {
      position,
      radius: def.explosionRadius ?? 10.5,
      damage: def.explosionDamage ?? 560,
      impulse: def.explosionImpulse ?? 20,
      source: 'rocket',
    });
    this.context.events.emit('camera:shake', { strength: 0.9, duration: 0.48 });
  }

  private removeRocket(index: number): void {
    const rocket = this.rockets[index];
    if (!rocket) return;
    disposeObject(rocket.mesh);
    this.rockets.splice(index, 1);
  }

  private createRocketMesh(color: number): THREE.Group {
    const group = new THREE.Group();
    const bodyMaterial = createToonMaterial(color);
    const darkMaterial = createToonMaterial(0x26343d);
    const glowMaterial = new THREE.MeshBasicMaterial({ color: 0xffc24b, toneMapped: false });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.65, 8), bodyMaterial);
    body.castShadow = true;
    group.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 8), bodyMaterial);
    nose.position.y = 0.435;
    group.add(nose);
    const exhaust = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.28, 7), glowMaterial);
    exhaust.rotation.x = Math.PI;
    exhaust.position.y = -0.45;
    group.add(exhaust);
    for (const x of [-0.11, 0.11]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.18), darkMaterial);
      fin.position.set(x, -0.25, 0);
      group.add(fin);
    }
    return group;
  }
}

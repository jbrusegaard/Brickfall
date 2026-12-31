import * as THREE from 'three';
import { EventBus } from '../game/events';
import { PALETTE, WEAPONS } from '../game/config';
import type { Vec3, WeaponId } from '../game/types';
import {
  DecalPool,
  DebrisPool,
  ParticlePool,
  RingPool,
  TracerPool,
} from './pools';
import type { DebrisOptions, ParticleOptions } from './pools';

const MAX_PARTICLES = 1200;
const ADDITIVE_PARTICLES = 420;
const ALPHA_PARTICLES = MAX_PARTICLES - ADDITIVE_PARTICLES;
const MAX_TRACERS = 64;
const MAX_DECALS = 96;
const MAX_RINGS = 24;
const MAX_DEBRIS = 240;
const MAX_WRECKS = 12;
const MAX_COLLAPSES = 8;

const _cameraDirection = new THREE.Vector3();
const _effectPosition = new THREE.Vector3();

interface WreckEmitter {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  duration: number;
  nextSmoke: number;
  nextFire: number;
}

interface CollapseBurst {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  duration: number;
  nextBurst: number;
  count: number;
}

/** Event-driven, pooled toon VFX. All geometries and materials are shared. */
export class VFXSystem {
  private readonly scene: THREE.Scene;
  private readonly events: EventBus;
  private readonly camera: THREE.Camera;
  private readonly group = new THREE.Group();
  private readonly additiveParticles: ParticlePool;
  private readonly alphaParticles: ParticlePool;
  private readonly tracers: TracerPool;
  private readonly decals: DecalPool;
  private readonly rings: RingPool;
  private readonly debris: DebrisPool;
  private readonly wrecks: WreckEmitter[];
  private readonly collapses: CollapseBurst[];
  private readonly unsubscribe: Array<() => void> = [];
  private readonly buildingPoints = new Map<number, { x: number; y: number; z: number }>();
  private readonly particleOptions: ParticleOptions = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
    life: 1, size: 0.1, endSize: 0.1, color: 0xffffff,
  };
  private readonly debrisOptions: DebrisOptions = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
    sx: 0.1, sy: 0.1, sz: 0.1, color: 0xffffff, life: 2,
  };
  private readonly lastMuzzle = new THREE.Vector3();
  private readonly lastDirection = new THREE.Vector3(0, 0, -1);
  private lastShotWeapon: WeaponId = 'sidearm';
  private lastShotAge = 100;
  private lastTracerIndex = -1;
  private wreckCursor = 0;
  private collapseCursor = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, events: EventBus, camera: THREE.Camera) {
    this.scene = scene;
    this.events = events;
    this.camera = camera;
    this.group.name = 'brickfall-vfx';
    this.scene.add(this.group);

    this.additiveParticles = new ParticlePool(
      ADDITIVE_PARTICLES,
      THREE.AdditiveBlending,
      'vfx-particles-additive',
      this.group,
    );
    this.alphaParticles = new ParticlePool(
      ALPHA_PARTICLES,
      THREE.NormalBlending,
      'vfx-particles-alpha',
      this.group,
    );
    this.tracers = new TracerPool(MAX_TRACERS, this.group);
    this.decals = new DecalPool(MAX_DECALS, this.group);
    this.rings = new RingPool(MAX_RINGS, this.group);
    this.debris = new DebrisPool(MAX_DEBRIS, this.group);
    this.wrecks = Array.from({ length: MAX_WRECKS }, () => ({
      active: false, x: 0, y: 0, z: 0, age: 0, duration: 8, nextSmoke: 0, nextFire: 0,
    }));
    this.collapses = Array.from({ length: MAX_COLLAPSES }, () => ({
      active: false, x: 0, y: 0, z: 0, age: 0, duration: 2.4, nextBurst: 0, count: 0,
    }));

    this.unsubscribe.push(
      events.on('weapon:fire', (payload) => this.onWeaponFire(payload)),
      events.on('weapon:hit', (payload) => this.onWeaponHit(payload)),
      events.on('explosion', (payload) => this.onExplosion(payload)),
      events.on('chunk:hit', (payload) => this.onChunkHit(payload)),
      events.on('chunk:destroyed', (payload) => this.onChunkDestroyed(payload)),
      events.on('building:collapseStart', (payload) => this.onCollapseStart(payload)),
      events.on('glass:shatter', (payload) => this.onGlassShatter(payload)),
      events.on('vehicle:collision', (payload) => this.onVehicleCollision(payload)),
      events.on('vehicle:destroyed', (payload) => this.onVehicleDestroyed(payload)),
      events.on('player:land', (payload) => this.onPlayerLand(payload)),
    );
  }

  private random(min: number, max: number): number {
    return min + Math.random() * (max - min);
  }

  private rememberBuildingPoint(buildingId: number, point: Vec3): void {
    let center = this.buildingPoints.get(buildingId);
    if (!center) {
      center = { x: point.x, y: point.y, z: point.z };
      this.buildingPoints.set(buildingId, center);
    } else {
      center.x = point.x;
      center.y = point.y;
      center.z = point.z;
    }
  }

  private spawnDust(position: Vec3, count: number, strength = 1, tint: number = PALETTE.paperDim): void {
    for (let i = 0; i < count; i += 1) {
      const options = this.particleOptions;
      const angle = this.random(0, Math.PI * 2);
      const radial = this.random(0.15, 0.85) * strength;
      options.x = position.x + this.random(-0.25, 0.25) * strength;
      options.y = position.y + this.random(0, 0.35) * strength;
      options.z = position.z + this.random(-0.25, 0.25) * strength;
      options.vx = Math.cos(angle) * radial;
      options.vy = this.random(0.25, 1.1) * strength;
      options.vz = Math.sin(angle) * radial;
      options.life = this.random(0.8, 1.8) * (0.8 + strength * 0.15);
      options.size = this.random(0.35, 0.75) * strength;
      options.endSize = options.size * this.random(1.6, 2.6);
      options.color = i % 3 === 0 ? PALETTE.ochre : tint;
      options.alpha = this.random(0.22, 0.42);
      options.gravity = 0.12;
      options.drag = 1.4;
      options.kind = 0;
      options.bounce = false;
      this.alphaParticles.spawn(options);
    }
  }

  private spawnSmoke(
    position: Vec3,
    count: number,
    radius: number,
    lifeMin = 1.5,
    lifeMax = 3.5,
    dark = true,
  ): void {
    for (let i = 0; i < count; i += 1) {
      const options = this.particleOptions;
      const angle = this.random(0, Math.PI * 2);
      const radial = this.random(0.15, 0.8);
      options.x = position.x + this.random(-radius * 0.18, radius * 0.18);
      options.y = position.y + this.random(0, radius * 0.16);
      options.z = position.z + this.random(-radius * 0.18, radius * 0.18);
      options.vx = Math.cos(angle) * radial;
      options.vy = this.random(0.5, 1.4);
      options.vz = Math.sin(angle) * radial;
      options.life = this.random(lifeMin, lifeMax);
      options.size = Math.max(0.22, radius * this.random(0.07, 0.14));
      options.endSize = options.size * this.random(1.6, 2.4);
      options.color = dark ? (i % 2 === 0 ? 0x7a4030 : 0xa85b38) : PALETTE.paperDim;
      options.alpha = this.random(0.14, 0.28);
      options.gravity = -0.12;
      options.drag = 0.7;
      options.kind = 0;
      options.bounce = false;
      this.alphaParticles.spawn(options);
    }
  }

  private spawnFire(position: Vec3, count: number, radius: number): void {
    for (let i = 0; i < count; i += 1) {
      const options = this.particleOptions;
      const angle = this.random(0, Math.PI * 2);
      const radial = this.random(0.5, 2.5);
      const core = i < 4;
      options.x = position.x + this.random(-radius * 0.16, radius * 0.16);
      options.y = position.y + this.random(0, radius * 0.14);
      options.z = position.z + this.random(-radius * 0.16, radius * 0.16);
      options.vx = Math.cos(angle) * radial;
      options.vy = this.random(0.8, 3);
      options.vz = Math.sin(angle) * radial;
      options.life = core ? this.random(0.35, 0.55) : this.random(0.3, 0.75);
      options.size = core ? radius * this.random(0.22, 0.34) : Math.max(0.3, radius * this.random(0.12, 0.24));
      options.endSize = options.size * 0.45;
      options.color = i % 4 === 0 ? PALETTE.amber : PALETTE.orange;
      options.alpha = this.random(0.85, 1);
      options.gravity = -1.2;
      options.drag = 2.2;
      options.kind = 2;
      options.bounce = false;
      // Normal blending keeps overlapping fire orange instead of clipping to white.
      this.alphaParticles.spawn(options);
    }
  }

  private spawnSparks(position: Vec3, count: number, color: number = PALETTE.amber, direction?: Vec3): void {
    for (let i = 0; i < count; i += 1) {
      const options = this.particleOptions;
      const angle = this.random(0, Math.PI * 2);
      const horizontal = this.random(1, 4);
      options.x = position.x;
      options.y = position.y + 0.05;
      options.z = position.z;
      options.vx = Math.cos(angle) * horizontal + (direction?.x ?? 0) * this.random(1, 4);
      options.vy = this.random(1.5, 5) + (direction?.y ?? 0) * 2;
      options.vz = Math.sin(angle) * horizontal + (direction?.z ?? 0) * this.random(1, 4);
      options.life = this.random(0.25, 0.65);
      options.size = this.random(0.06, 0.14);
      options.endSize = 0.02;
      options.color = color;
      options.alpha = 1;
      options.gravity = 9;
      options.drag = 0.5;
      options.kind = 1;
      options.bounce = true;
      this.additiveParticles.spawn(options);
    }
  }

  private spawnDebris(
    position: Vec3,
    count: number,
    color: number,
    sizeX = 0.18,
    sizeY = 0.18,
    sizeZ = 0.18,
    direction?: Vec3,
  ): void {
    for (let i = 0; i < count; i += 1) {
      const options = this.debrisOptions;
      const angle = this.random(0, Math.PI * 2);
      const radial = this.random(1, 4);
      options.x = position.x + this.random(-0.2, 0.2);
      options.y = position.y + this.random(0, 0.3);
      options.z = position.z + this.random(-0.2, 0.2);
      options.vx = Math.cos(angle) * radial + (direction?.x ?? 0) * 2;
      options.vy = this.random(2, 6) + (direction?.y ?? 0) * 2;
      options.vz = Math.sin(angle) * radial + (direction?.z ?? 0) * 2;
      options.sx = sizeX * this.random(0.55, 1.45);
      options.sy = sizeY * this.random(0.55, 1.45);
      options.sz = sizeZ * this.random(0.55, 1.45);
      options.color = i % 4 === 0 ? PALETTE.ochre : color;
      options.life = this.random(1.8, 3.5);
      options.rx = this.random(0, Math.PI);
      options.ry = this.random(0, Math.PI);
      options.rz = this.random(0, Math.PI);
      options.wx = this.random(-8, 8);
      options.wy = this.random(-8, 8);
      options.wz = this.random(-8, 8);
      options.bounce = true;
      this.debris.spawn(options);
    }
  }

  private spawnGlass(position: Vec3, direction?: Vec3): void {
    for (let i = 0; i < 24; i += 1) {
      const options = this.debrisOptions;
      const angle = this.random(0, Math.PI * 2);
      const radial = this.random(1, 4);
      options.x = position.x + this.random(-0.35, 0.35);
      options.y = position.y + this.random(-0.25, 0.25);
      options.z = position.z + this.random(-0.35, 0.35);
      options.vx = Math.cos(angle) * radial + (direction?.x ?? 0) * 3;
      options.vy = this.random(1, 4) + (direction?.y ?? 0) * 2;
      options.vz = Math.sin(angle) * radial + (direction?.z ?? 0) * 3;
      options.sx = this.random(0.08, 0.18);
      options.sy = this.random(0.025, 0.07);
      options.sz = this.random(0.12, 0.28);
      options.color = i % 3 === 0 ? PALETTE.cyan : (i % 3 === 1 ? PALETTE.paper : 0xffffff);
      options.life = this.random(1.2, 2.6);
      options.rx = this.random(0, Math.PI);
      options.ry = this.random(0, Math.PI);
      options.rz = this.random(0, Math.PI);
      options.wx = this.random(-10, 10);
      options.wy = this.random(-10, 10);
      options.wz = this.random(-10, 10);
      options.bounce = true;
      this.debris.spawn(options);
    }
    this.spawnSparks(position, 8, PALETTE.cyan, direction);
  }

  private spawnMuzzleFlash(muzzle: Vec3, direction: Vec3): void {
    for (let i = 0; i < 7; i += 1) {
      const options = this.particleOptions;
      options.x = muzzle.x + direction.x * 0.12;
      options.y = muzzle.y + direction.y * 0.12;
      options.z = muzzle.z + direction.z * 0.12;
      options.vx = direction.x * this.random(2, 6) + this.random(-0.18, 0.18);
      options.vy = direction.y * this.random(2, 6) + this.random(-0.18, 0.18);
      options.vz = direction.z * this.random(2, 6) + this.random(-0.18, 0.18);
      options.life = this.random(0.07, 0.16);
      options.size = i === 0 ? 0.65 : this.random(0.18, 0.42);
      options.endSize = 0.04;
      options.color = i % 2 === 0 ? PALETTE.amber : PALETTE.orange;
      options.alpha = 0.9;
      options.gravity = 0;
      options.drag = 3;
      options.kind = 2;
      options.bounce = false;
      this.additiveParticles.spawn(options);
    }
  }

  private onWeaponFire(payload: { weaponId: WeaponId; origin: Vec3; direction: Vec3; muzzle: Vec3 }): void {
    const weapon = WEAPONS[payload.weaponId];
    const range = weapon.projectile === 'rocket' ? 18 : weapon.range;
    this.lastMuzzle.set(payload.muzzle.x, payload.muzzle.y, payload.muzzle.z);
    this.lastDirection.set(payload.direction.x, payload.direction.y, payload.direction.z).normalize();
    this.lastShotWeapon = payload.weaponId;
    this.lastShotAge = 0;
    this.lastTracerIndex = this.tracers.spawn(
      payload.muzzle.x, payload.muzzle.y, payload.muzzle.z,
      payload.muzzle.x + this.lastDirection.x * range,
      payload.muzzle.y + this.lastDirection.y * range,
      payload.muzzle.z + this.lastDirection.z * range,
      weapon.tracerColor,
      weapon.projectile === 'rocket' ? 0.18 : 0.1,
      payload.weaponId === 'rifle' ? 0.018 : 0.026,
    );
    this.spawnMuzzleFlash(payload.muzzle, payload.direction);
  }

  private onWeaponHit(payload: {
    point: Vec3;
    normal?: Vec3;
    surface: 'structure' | 'glass' | 'vehicle' | 'npc' | 'ground' | 'prop';
    damage: number;
    killed?: boolean;
    vehicleId?: number;
    npcId?: number;
  }): void {
    if (this.lastShotAge < 0.3) {
      if (this.lastTracerIndex >= 0 && this.tracers.isActive(this.lastTracerIndex)) {
        this.tracers.setEnd(this.lastTracerIndex, payload.point);
      } else {
        const weapon = WEAPONS[this.lastShotWeapon];
        this.lastTracerIndex = this.tracers.spawn(
          this.lastMuzzle.x, this.lastMuzzle.y, this.lastMuzzle.z,
          payload.point.x, payload.point.y, payload.point.z,
          weapon.tracerColor, 0.12, 0.022,
        );
      }
    }

    if (payload.surface === 'glass') {
      this.spawnSparks(payload.point, 5, PALETTE.cyan);
      return;
    }
    if (payload.surface === 'npc') {
      this.spawnDust(payload.point, 4, 0.5);
      return;
    }
    this.spawnSparks(payload.point, payload.surface === 'vehicle' ? 8 : 5);
    this.spawnDust(payload.point, 4, 0.65);
    this.decals.spawn(payload.point, payload.normal, payload.surface === 'vehicle' ? 0.14 : 0.2);
    if (payload.surface === 'vehicle') this.spawnSmoke(payload.point, 3, 0.4, 0.6, 1.2, false);
  }

  private onChunkHit(payload: {
    chunkId: number;
    buildingId: number;
    point: Vec3;
    normal?: Vec3;
    damage: number;
    hp: number;
    maxHp: number;
    material: string;
    kind: string;
  }): void {
    this.rememberBuildingPoint(payload.buildingId, payload.point);
    this.spawnDust(
      payload.point,
      Math.min(10, 3 + Math.floor(payload.damage / 25)),
      0.65,
      payload.material === 'steel' ? PALETTE.slate : PALETTE.paperDim,
    );
    if (payload.material === 'steel') this.spawnSparks(payload.point, 4);
  }

  private onChunkDestroyed(payload: {
    chunkId: number;
    buildingId: number;
    point: Vec3;
    kind: string;
    material: string;
    color: number;
    size: [number, number, number];
  }): void {
    this.rememberBuildingPoint(payload.buildingId, payload.point);
    this.spawnDust(payload.point, 18, 1.25);
    this.spawnDebris(
      payload.point,
      10 + Math.min(10, Math.floor((payload.size[0] * payload.size[1] * payload.size[2]) / 2)),
      payload.color,
      Math.max(0.08, Math.min(0.5, payload.size[0] * 0.18)),
      Math.max(0.08, Math.min(0.5, payload.size[1] * 0.18)),
      Math.max(0.08, Math.min(0.5, payload.size[2] * 0.18)),
    );
    if (payload.material === 'steel') this.spawnSparks(payload.point, 6);
  }

  private onGlassShatter(payload: { paneId: number; buildingId: number; point: Vec3; direction?: Vec3 }): void {
    this.spawnGlass(payload.point, payload.direction);
    this.spawnDust(payload.point, 5, 0.5, PALETTE.cyan);
  }

  private onExplosion(payload: {
    position: Vec3;
    radius: number;
    damage: number;
    impulse: number;
    source: 'rocket' | 'vehicle' | 'barrel' | 'debug';
    sourceId?: number;
  }): void {
    const radius = Math.max(2, Math.min(14, payload.radius));
    this.spawnFire(payload.position, Math.round(18 + radius * 2), radius);
    this.spawnSmoke(payload.position, Math.round(10 + radius), radius, 2.5, 5.5, true);
    this.spawnSparks(payload.position, Math.round(18 + radius * 2));
    this.spawnDebris(payload.position, Math.round(8 + radius), PALETTE.brick);
    this.spawnSmoke(payload.position, 5, radius * 0.5, 5, 8, true);
    this.rings.spawn(payload.position, radius * 1.4, PALETTE.orange);
    this.events.emit('camera:shake', {
      strength: Math.max(0.6, Math.min(1, 0.6 + radius * 0.035)),
      duration: Math.max(0.4, Math.min(0.8, 0.4 + radius * 0.035)),
    });
  }

  private onVehicleCollision(payload: {
    vehicleId: number;
    impact: number;
    point: Vec3;
    other: 'world' | 'vehicle' | 'chunk' | 'npc';
  }): void {
    const impact = Math.max(0, payload.impact);
    this.spawnSmoke(payload.point, Math.min(12, 4 + Math.floor(impact * 0.35)), 0.7, 0.8, 1.8, false);
    if (impact > 6) this.spawnSparks(payload.point, Math.min(14, 3 + Math.floor(impact * 0.3)));
    if (impact > 20) this.spawnFire(payload.point, 3, 0.5);
    if (impact > 12) {
      this.events.emit('camera:shake', {
        strength: Math.max(0.2, Math.min(0.6, 0.2 + impact * 0.015)),
        duration: Math.max(0.25, Math.min(0.5, 0.25 + impact * 0.01)),
      });
    }
  }

  private onVehicleDestroyed(payload: { vehicleId: number; position: Vec3; name: string }): void {
    const emitter = this.wrecks[this.wreckCursor];
    this.wreckCursor = (this.wreckCursor + 1) % this.wrecks.length;
    emitter.active = true;
    emitter.x = payload.position.x;
    emitter.y = payload.position.y + 0.4;
    emitter.z = payload.position.z;
    emitter.age = 0;
    emitter.duration = 8;
    emitter.nextSmoke = 0;
    emitter.nextFire = 0.1;
    this.spawnSmoke(payload.position, 8, 1.2, 4, 7, true);
    this.spawnFire(payload.position, 5, 1);
  }

  private onPlayerLand(payload: { impact: number }): void {
    const impact = Math.max(0, payload.impact);
    _effectPosition.set(this.camera.position.x, 0.12, this.camera.position.z);
    this.spawnDust(_effectPosition, Math.min(20, 5 + Math.floor(impact * 1.5)), 0.8 + impact * 0.04);
    if (impact > 14) this.events.emit('camera:shake', { strength: 0.25, duration: 0.25 });
  }

  private onCollapseStart(payload: {
    buildingId: number;
    name: string;
    chunkCount: number;
    chaosValue: number;
  }): void {
    const center = this.buildingPoints.get(payload.buildingId);
    if (center) {
      _effectPosition.set(center.x, Math.max(0.3, center.y), center.z);
    } else {
      this.camera.getWorldDirection(_cameraDirection);
      _effectPosition.set(
        this.camera.position.x + _cameraDirection.x * 18,
        0.4,
        this.camera.position.z + _cameraDirection.z * 18,
      );
    }
    const count = Math.min(60, 20 + Math.floor(payload.chunkCount / 3));
    this.spawnDust(_effectPosition, count, 1.6);
    const burst = this.collapses[this.collapseCursor];
    this.collapseCursor = (this.collapseCursor + 1) % this.collapses.length;
    burst.active = true;
    burst.x = _effectPosition.x;
    burst.y = _effectPosition.y;
    burst.z = _effectPosition.z;
    burst.age = 0;
    burst.duration = 2.4;
    burst.nextBurst = 0.35;
    burst.count = count;
    this.events.emit('camera:shake', {
      strength: payload.chunkCount >= 40 ? 1 : 0.65,
      duration: payload.chunkCount >= 40 ? 0.8 : 0.55,
    });
  }

  private updateWrecks(dt: number): void {
    for (const emitter of this.wrecks) {
      if (!emitter.active) continue;
      emitter.age += dt;
      if (emitter.age >= emitter.duration) {
        emitter.active = false;
        continue;
      }
      emitter.nextSmoke -= dt;
      if (emitter.nextSmoke <= 0) {
        _effectPosition.set(
          emitter.x + this.random(-0.35, 0.35),
          emitter.y + this.random(0, 0.5),
          emitter.z + this.random(-0.35, 0.35),
        );
        this.spawnSmoke(_effectPosition, 2, 0.8, 2.5, 4.5, true);
        emitter.nextSmoke = this.random(0.25, 0.5);
      }
      emitter.nextFire -= dt;
      if (emitter.nextFire <= 0 && emitter.age < 4) {
        _effectPosition.set(emitter.x, emitter.y, emitter.z);
        this.spawnFire(_effectPosition, 2, 0.6);
        emitter.nextFire = this.random(0.18, 0.35);
      }
    }
  }

  private updateCollapses(dt: number): void {
    for (const burst of this.collapses) {
      if (!burst.active) continue;
      burst.age += dt;
      if (burst.age >= burst.duration) {
        burst.active = false;
        continue;
      }
      burst.nextBurst -= dt;
      if (burst.nextBurst <= 0) {
        _effectPosition.set(
          burst.x + this.random(-3, 3),
          0.3 + this.random(0, 1.5),
          burst.z + this.random(-3, 3),
        );
        this.spawnDust(_effectPosition, 8 + Math.floor(burst.count / 10), 1.2);
        burst.nextBurst = this.random(0.3, 0.55);
      }
    }
  }

  update(dt: number, elapsed: number): void {
    if (this.disposed) return;
    void elapsed;
    const step = Math.min(0.1, Math.max(0, dt));
    this.lastShotAge += step;
    this.updateWrecks(step);
    this.updateCollapses(step);
    this.additiveParticles.update(step);
    this.alphaParticles.update(step);
    this.tracers.update(step);
    this.decals.update(step);
    this.rings.update(step);
    this.debris.update(step);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.scene.remove(this.group);
    this.group.clear();
    this.additiveParticles.dispose();
    this.alphaParticles.dispose();
    this.tracers.dispose();
    this.decals.dispose();
    this.rings.dispose();
    this.debris.dispose();
    this.buildingPoints.clear();
    this.wrecks.length = 0;
    this.collapses.length = 0;
  }
}

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../game/events';
import type {
  CityData,
  DamageResult,
  DamageSource,
  StructuralChunkDef,
  Vec3,
} from '../../game/types';
import { VehicleSystem } from '../VehicleSystem';
import type { VehicleStructuralSystem } from '../VehicleSystem';

function makeCity(withTraffic = false): CityData {
  return {
    playerSpawn: { position: [2.5, 0, 31], yaw: 0 },
    parkedCarSpots: [
      { position: [0, 0, 0], heading: 0, kind: 'sedan', color: 0xff5b35 },
    ],
    trafficRoutes: withTraffic
      ? [[
          { x: 20, y: 0, z: 20 },
          { x: 20, y: 0, z: 50 },
          { x: 50, y: 0, z: 50 },
          { x: 50, y: 0, z: 20 },
        ]]
      : [],
    sidewalkPaths: [],
    mapBounds: { minX: -127, maxX: 127, minZ: -127, maxZ: 127 },
    landmarkBuildingId: 0,
  };
}

function makeStructural(chunks: StructuralChunkDef[] = []): VehicleStructuralSystem {
  const result: DamageResult = {
    destroyedIds: [],
    detachedIds: [],
    buildingIdsCollapsed: [],
    totalDamage: 0,
  };
  return {
    queryAABB: () => chunks,
    applyDamage: (_chunkId: number, _amount: number, _point?: Vec3, _source?: DamageSource) => result,
  };
}

function makeSystem(city = makeCity(), structural = makeStructural()) {
  const scene = new THREE.Scene();
  const events = new EventBus();
  const system = new VehicleSystem(scene, events, structural, city);
  return { scene, events, system };
}

describe('VehicleSystem headless contract', () => {
  it('spawns traffic, accepts player input, and keeps poses finite', () => {
    const { system } = makeSystem(makeCity(true));
    expect(system.getMinimapEntities().length).toBeGreaterThanOrEqual(11);
    system.setPlayerVehicle(1);
    system.setInput({ throttle: 1, steer: 0, handbrake: false });
    for (let i = 0; i < 120; i += 1) system.update(1 / 60, i / 60);
    const pose = system.getActivePose();
    expect(pose).not.toBeNull();
    expect(Number.isFinite(pose?.position.x)).toBe(true);
    expect(Number.isFinite(pose?.position.y)).toBe(true);
    expect(Number.isFinite(pose?.position.z)).toBe(true);
    expect(pose?.forwardSpeed).toBeGreaterThan(0);
    expect(system.getActiveHud()?.speedKmh).toBeGreaterThan(0);
    system.dispose();
  });

  it('emits one vehicle explosion and no generic explosion on destruction', () => {
    const { events, system } = makeSystem();
    let explosions = 0;
    let destroyed = 0;
    let genericExplosions = 0;
    events.on('vehicle:explode', () => { explosions += 1; });
    events.on('vehicle:destroyed', () => { destroyed += 1; });
    events.on('explosion', () => { genericExplosions += 1; });
    system.setPlayerVehicle(1);
    system.damageVehicle(1, 10_000);
    system.damageVehicle(1, 10_000);
    system.applyBlast({ x: 0, y: 0, z: 0 }, 10, 1_000, 10);
    expect(explosions).toBe(1);
    expect(destroyed).toBe(1);
    expect(genericExplosions).toBe(0);
    expect(system.getPlayerVehicleId()).toBeNull();
    system.dispose();
  });

  it('raycasts cars and resolves a player point out of the body', () => {
    const { system } = makeSystem();
    const hit = system.raycast({ x: 0, y: 0.8, z: -6 }, { x: 0, y: 0, z: 1 }, 20);
    expect(hit?.vehicleId).toBe(1);
    expect(hit?.distance).toBeGreaterThan(0);
    const resolved = system.resolvePlayerCollision({ x: 0, y: 0, z: 0 }, 0.42);
    expect(Number.isFinite(resolved.x)).toBe(true);
    expect(Number.isFinite(resolved.z)).toBe(true);
    expect(Math.hypot(resolved.x, resolved.z)).toBeGreaterThan(0.5);
    system.dispose();
  });

  it('reaches a stable sedan top speed without vertical instability', () => {
    const city = makeCity();
    city.mapBounds = { minX: -10_000, maxX: 10_000, minZ: -10_000, maxZ: 10_000 };
    const { system } = makeSystem(city);
    system.setPlayerVehicle(1);
    system.setInput({ throttle: 1, steer: 0, handbrake: false });
    let maximumKmh = 0;
    for (let i = 0; i < 60 * 15; i += 1) {
      system.update(1 / 60, i / 60);
      const pose = system.getActivePose();
      expect(Number.isFinite(pose?.position.y)).toBe(true);
      maximumKmh = Math.max(maximumKmh, system.getActiveHud()?.speedKmh ?? 0);
    }
    expect(maximumKmh).toBeGreaterThan(150);
    expect(maximumKmh).toBeLessThan(175);
    system.dispose();
  });

  it('damages a facade and emits a collision on a real impact', () => {
    const chunk: StructuralChunkDef = {
      id: 42,
      buildingId: 0,
      kind: 'facade',
      center: [0, 1, 5],
      size: [4, 2, 1],
      material: 'brick',
      hp: 60,
      mass: 100,
      color: 0xb54a36,
      groundAnchored: true,
      floor: 0,
    };
    const damage: number[] = [];
    const structural: VehicleStructuralSystem = {
      queryAABB: () => [chunk],
      applyDamage: (_chunkId, amount) => {
        damage.push(amount);
        return {
          destroyedIds: [],
          detachedIds: [],
          buildingIdsCollapsed: [],
          totalDamage: amount,
        };
      },
    };
    const city = makeCity();
    city.mapBounds = { minX: -10_000, maxX: 10_000, minZ: -10_000, maxZ: 10_000 };
    const { events, system } = makeSystem(city, structural);
    let collisions = 0;
    events.on('vehicle:collision', () => { collisions += 1; });
    system.setPlayerVehicle(1);
    system.setInput({ throttle: 1, steer: 0, handbrake: false });
    for (let i = 0; i < 60 * 4; i += 1) system.update(1 / 60, i / 60);
    expect(damage.length).toBeGreaterThan(0);
    expect(damage[0]).toBeGreaterThan(0);
    expect(collisions).toBeGreaterThan(0);
    expect(Number.isFinite(system.getActivePose()?.position.z)).toBe(true);
    system.dispose();
  });
});

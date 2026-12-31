import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../../game/events';
import type { Vec3, VehiclePoseInfo } from '../../game/types';
import type { StructuralSystem } from '../../physics/Structure';
import type { VehicleSystem } from '../../vehicles/VehicleSystem';
import { createCityData } from '../../world/city/data';
import { NPCSystem } from '../NPCSystem';

const activeSystems: NPCSystem[] = [];

afterEach(() => {
  while (activeSystems.length > 0) activeSystems.pop()?.dispose();
});

function makeSystem(poses: VehiclePoseInfo[] = []): {
  system: NPCSystem;
  events: EventBus;
  scene: THREE.Scene;
} {
  const scene = new THREE.Scene();
  const events = new EventBus();
  const vehicles = { getVehiclePoses: () => poses } as unknown as VehicleSystem;
  const structural = {} as StructuralSystem;
  const system = new NPCSystem(scene, events, createCityData(), vehicles, structural);
  activeSystems.push(system);
  return { system, events, scene };
}

function groundAt(snapshot: ReturnType<NPCSystem['getSnapshot']>, index = 0): Vec3 {
  const npc = snapshot[index];
  return { x: npc.x, y: 0, z: npc.z };
}

describe('NPCSystem headless integration', () => {
  it('spawns a deterministic crowd and removes its listeners and scene group on dispose', () => {
    const { system, events, scene } = makeSystem();
    const snapshot = system.getSnapshot();
    expect(snapshot).toHaveLength(39);
    expect(new Set(snapshot.map((npc) => npc.id)).size).toBe(39);
    expect(snapshot.every((npc) => !npc.down)).toBe(true);
    expect(events.listenerCount('weapon:fire')).toBe(1);

    system.dispose();
    expect(events.listenerCount('weapon:fire')).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  it('raycasts a living pedestrian and emits npc:down exactly once', () => {
    const { system, events } = makeSystem();
    const target = groundAt(system.getSnapshot());
    const hit = system.raycast(
      { x: target.x - 2, y: 1.1, z: target.z },
      { x: 1, y: 0, z: 0 },
      5,
    );
    expect(hit).not.toBeNull();
    expect(hit?.kind).toBe('pedestrian');
    if (!hit) throw new Error('expected a pedestrian hit');

    const downed: number[] = [];
    events.on('npc:down', (payload) => downed.push(payload.npcId));
    system.damage(hit.npcId, 1000);
    system.damage(hit.npcId, 1000);
    expect(downed.filter((id) => id === hit.npcId)).toHaveLength(1);
    expect(system.getSnapshot().find((npc) => npc.id === hit.npcId)?.down).toBe(true);
    expect(system.raycast(
      { x: target.x - 2, y: 1.1, z: target.z },
      { x: 1, y: 0, z: 0 },
      5,
    )?.npcId).not.toBe(hit.npcId);
  });

  it('applies blast falloff, excludes downed NPCs from the minimap, and does not double-count', () => {
    const { system, events } = makeSystem();
    const target = groundAt(system.getSnapshot());
    let downEvents = 0;
    events.on('npc:down', () => { downEvents += 1; });

    system.applyBlast(target, 5, 1000);
    expect(system.getSnapshot().find((npc) => npc.x === target.x && npc.z === target.z)?.down).toBe(true);
    expect(downEvents).toBeGreaterThan(0);
    expect(system.getMinimapEntities().some((npc) => npc.x === target.x && npc.z === target.z)).toBe(false);

    const countAfterBlast = downEvents;
    system.applyBlast(target, 5, 1000);
    expect(downEvents).toBe(countAfterBlast);
  });

  it('panics a nearby crowd once per rate-limited event cluster', () => {
    const { system, events } = makeSystem();
    const target = groundAt(system.getSnapshot());
    system.update(0, 0, target);
    const panicPayloads: Array<{ position: Vec3; radius: number }> = [];
    events.on('npc:panic', (payload) => panicPayloads.push(payload));
    const fire = {
      weaponId: 'sidearm' as const,
      origin: target,
      direction: { x: 1, y: 0, z: 0 },
      muzzle: target,
    };
    events.emit('weapon:fire', fire);
    events.emit('weapon:fire', fire);

    expect(panicPayloads).toHaveLength(1);
    expect(panicPayloads[0].radius).toBeGreaterThanOrEqual(18);
    expect(panicPayloads[0].radius).toBeLessThanOrEqual(26);
  });

  it('knocks down a pedestrian overlapped by a moving vehicle', () => {
    const initial = makeSystem();
    const targetSnapshot = initial.system.getSnapshot()[0];
    const target = groundAt(initial.system.getSnapshot());
    initial.system.dispose();
    activeSystems.pop();

    const poses: VehiclePoseInfo[] = [{
      id: 1,
      position: { x: target.x, y: 0.75, z: target.z },
      velocity: { x: 5, y: 0, z: 0 },
      speed: 5,
      halfLength: 2.5,
      halfWidth: 1,
      height: 1.5,
    }];
    const { system, events } = makeSystem(poses);
    let downEvents = 0;
    events.on('npc:down', () => { downEvents += 1; });
    system.update(1 / 60, 1 / 60, { x: target.x + 20, y: 0, z: target.z });

    expect(downEvents).toBeGreaterThan(0);
    expect(system.getSnapshot().find((npc) => npc.id === targetSnapshot.id)?.down).toBe(true);
  });
});

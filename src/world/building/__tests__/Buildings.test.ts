import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EventBus } from '../../../game/events';
import type { DebrisBody } from '../../../game/types';
import { BUILDING_PLANS } from '../../plans';
import { createBuildings } from '../../Buildings';

describe('Buildings instance', () => {
  it('creates the contract, shatters once, updates debris, and disposes', () => {
    const scene = new THREE.Scene();
    const events = new EventBus();
    const buildings = createBuildings(scene, events, BUILDING_PLANS);
    expect(buildings.buildingDefs).toHaveLength(14);
    expect(buildings.chunkDefs.length).toBeGreaterThan(1000);
    expect(buildings.walkSurfaces.length).toBeGreaterThan(0);
    expect(scene.children).toContain(buildings.group);
    const pane = buildings.glassPanes[0];
    let shatterEvents = 0;
    events.on('glass:shatter', () => shatterEvents++);
    expect(buildings.shatterGlass(pane.id)).toBe(true);
    expect(buildings.shatterGlass(pane.id)).toBe(false);
    expect(pane.shattered).toBe(true);
    expect(shatterEvents).toBe(1);
    const body: DebrisBody = {
      id: 1, chunkId: 1, buildingId: 0, position: { x: 0, y: 1, z: 0 }, quaternion: [0, 0, 0, 1],
      velocity: { x: 0, y: 0, z: 0 }, angularVelocity: { x: 0, y: 0, z: 0 }, halfExtents: [0.5, 0.5, 0.5],
      color: 0xff0000, material: 'concrete', kind: 'column', age: 0, sleeping: false, dead: false,
    };
    expect(() => buildings.update(1 / 60, { getDebris: () => [body] })).not.toThrow();
    buildings.dispose();
    expect(scene.children).not.toContain(buildings.group);
  });
});

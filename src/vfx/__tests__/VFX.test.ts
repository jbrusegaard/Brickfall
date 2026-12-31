import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../game/events';
import { VFXSystem } from '../VFX';

function activeParticleCount(scene: THREE.Scene): number {
  let count = 0;
  scene.traverse((object) => {
    if (!(object instanceof THREE.Points)) return;
    const alpha = object.geometry.getAttribute('aAlpha');
    for (let i = 0; i < alpha.count; i += 1) {
      if (alpha.getX(i) > 0.001) count += 1;
    }
  });
  return count;
}

describe('VFXSystem event integration', () => {
  let scene: THREE.Scene;
  let events: EventBus;
  let camera: THREE.PerspectiveCamera;
  let vfx: VFXSystem;

  beforeEach(() => {
    scene = new THREE.Scene();
    events = new EventBus();
    camera = new THREE.PerspectiveCamera(62, 1, 0.08, 1100);
    camera.position.set(0, 3, 8);
    camera.lookAt(0, 0, 0);
    vfx = new VFXSystem(scene, events, camera);
  });

  it('uses the generic explosion event without duplicating vehicle explosions', () => {
    const shake = vi.fn();
    events.on('camera:shake', shake);
    const position = { x: 2, y: 1, z: -4 };

    events.emit('explosion', {
      position,
      radius: 9,
      damage: 400,
      impulse: 15,
      source: 'rocket',
    });
    vfx.update(1 / 60, 1 / 60);

    expect(shake).toHaveBeenCalledTimes(1);
    expect(shake.mock.calls[0][0].strength).toBeGreaterThanOrEqual(0.6);
    expect(activeParticleCount(scene)).toBeGreaterThan(0);

    const afterExplosion = activeParticleCount(scene);
    events.emit('vehicle:explode', {
      vehicleId: 4,
      position,
      radius: 9,
      damage: 400,
      impulse: 15,
      source: 'vehicle',
    });
    vfx.update(1 / 60, 1 / 60);

    expect(shake).toHaveBeenCalledTimes(1);
    expect(activeParticleCount(scene)).toBe(afterExplosion);
  });

  it('adds lingering wreck effects without emitting another blast', () => {
    const shake = vi.fn();
    events.on('camera:shake', shake);

    events.emit('vehicle:destroyed', {
      vehicleId: 7,
      position: { x: 4, y: 0.5, z: 2 },
      name: 'MUSCLE',
    });
    vfx.update(1 / 60, 1 / 60);

    expect(activeParticleCount(scene)).toBeGreaterThan(0);
    expect(shake).not.toHaveBeenCalled();
  });

  it('spawns weapon, impact, glass, collapse, and landing effects', () => {
    const position = { x: 0, y: 1, z: 0 };
    events.emit('weapon:fire', {
      weaponId: 'rifle',
      origin: position,
      direction: { x: 0, y: 0, z: -1 },
      muzzle: { x: 0.4, y: 1.4, z: -0.5 },
    });
    events.emit('weapon:hit', {
      point: { x: 0, y: 1, z: -12 },
      normal: { x: 0, y: 0, z: 1 },
      surface: 'structure',
      damage: 27,
    });
    events.emit('glass:shatter', { paneId: 500001, buildingId: 2, point: position });
    events.emit('chunk:destroyed', {
      chunkId: 10,
      buildingId: 2,
      point: position,
      kind: 'wall',
      material: 'brick',
      color: 0xb54a36,
      size: [2, 1, 0.5],
    });
    events.emit('building:collapseStart', {
      buildingId: 2,
      name: 'TEST BLOCK',
      chunkCount: 80,
      chaosValue: 2500,
    });
    events.emit('player:land', { impact: 8 });
    vfx.update(1 / 60, 1 / 60);

    expect(activeParticleCount(scene)).toBeGreaterThan(20);
  });

  it('caps particles and unsubscribes and disposes cleanly', () => {
    for (let i = 0; i < 30; i += 1) {
      events.emit('explosion', {
        position: { x: i, y: 1, z: 0 },
        radius: 10,
        damage: 400,
        impulse: 15,
        source: 'debug',
      });
    }
    vfx.update(1 / 60, 1 / 60);
    expect(activeParticleCount(scene)).toBeLessThanOrEqual(1200);

    vfx.dispose();
    expect(events.listenerCount('explosion')).toBe(0);
    expect(events.listenerCount('weapon:fire')).toBe(0);
    expect(scene.children).toHaveLength(0);
  });
});

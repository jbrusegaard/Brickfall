import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../game/events';
import { createCity } from '../../City';

describe('createCity', () => {
  it('attaches a populated city, lighting, and horizon fog to the scene', () => {
    const scene = new THREE.Scene();
    const city = createCity(scene, new EventBus());

    expect(city.group.parent).toBe(scene);
    expect(city.group.children.length).toBeGreaterThan(10);
    expect(city.data.playerSpawn.position).toEqual([2.5, 0, 31]);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    expect(scene.children.some((child) => child instanceof THREE.DirectionalLight)).toBe(true);
    expect(scene.children.some((child) => child instanceof THREE.HemisphereLight)).toBe(true);
    expect(scene.children.some((child) => child instanceof THREE.AmbientLight)).toBe(true);

    city.dispose();
  });

  it('updates animation and cleanly removes its scene resources', () => {
    const scene = new THREE.Scene();
    const city = createCity(scene, new EventBus());

    expect(() => city.update(1 / 60, 2.5)).not.toThrow();
    city.dispose();

    expect(city.group.parent).toBeNull();
    expect(scene.fog).toBeNull();
  });
});

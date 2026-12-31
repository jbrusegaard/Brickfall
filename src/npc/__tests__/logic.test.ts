import { describe, expect, it } from 'vitest';
import type { Vec3, VehiclePoseInfo } from '../../game/types';
import {
  advanceLoopDistance,
  blastFalloff,
  makeLoopPath,
  raycastVerticalCapsule,
  sampleLoop,
  vehicleOverlapsNpc,
} from '../logic';

function squarePath(): Vec3[] {
  return [
    { x: 0, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 10, y: 0, z: 10 },
    { x: 0, y: 0, z: 10 },
  ];
}

function movingCar(): VehiclePoseInfo {
  return {
    id: 1,
    position: { x: 0, y: 0.75, z: 0 },
    velocity: { x: 5, y: 0, z: 0 },
    speed: 5,
    halfLength: 2.5,
    halfWidth: 1,
    height: 1.5,
  };
}

describe('closed sidewalk paths', () => {
  it('samples position and heading around a loop', () => {
    const path = makeLoopPath(squarePath());
    expect(path.length).toBe(40);

    const firstSide = sampleLoop(path, 5);
    expect(firstSide.x).toBeCloseTo(5);
    expect(firstSide.z).toBeCloseTo(0);
    expect(firstSide.heading).toBeCloseTo(Math.PI / 2);

    const secondSide = sampleLoop(path, 15);
    expect(secondSide.x).toBeCloseTo(10);
    expect(secondSide.z).toBeCloseTo(5);
    expect(secondSide.heading).toBeCloseTo(0);
  });

  it('wraps forward and reverse distance without leaving the loop', () => {
    const path = makeLoopPath(squarePath());
    expect(advanceLoopDistance(path, 39, 2, 1)).toBeCloseTo(1);
    expect(advanceLoopDistance(path, 1, 2, -1)).toBeCloseTo(39);
  });
});

describe('vertical capsule raycasts', () => {
  const center: Vec3 = { x: 0, y: 0, z: 0 };

  it('returns the near side hit with a world-space point', () => {
    const hit = raycastVerticalCapsule(
      { x: -2, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      5,
      center,
      0.35,
      1.8,
    );
    expect(hit).not.toBeNull();
    expect(hit?.distance).toBeCloseTo(1.65);
    expect(hit?.point.x).toBeCloseTo(-0.35);
    expect(hit?.point.y).toBeCloseTo(1);
  });

  it('hits the rounded top and rejects misses, zero rays, and short ranges', () => {
    const top = raycastVerticalCapsule(
      { x: 0, y: 3, z: 0 },
      { x: 0, y: -1, z: 0 },
      5,
      center,
      0.35,
      1.8,
    );
    expect(top?.distance).toBeCloseTo(1.2);
    expect(top?.point.y).toBeCloseTo(1.8);

    expect(raycastVerticalCapsule(
      { x: -2, y: 1, z: 2 },
      { x: 1, y: 0, z: 0 },
      5,
      center,
      0.35,
      1.8,
    )).toBeNull();
    expect(raycastVerticalCapsule(
      { x: -2, y: 1, z: 0 },
      { x: 0, y: 0, z: 0 },
      5,
      center,
      0.35,
      1.8,
    )).toBeNull();
    expect(raycastVerticalCapsule(
      { x: -2, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      1,
      center,
      0.35,
      1.8,
    )).toBeNull();
  });

  it('does not treat a point outside a short spherical capsule as inside', () => {
    expect(raycastVerticalCapsule(
      { x: 0.55, y: 0.5, z: 0 },
      { x: 1, y: 0, z: 0 },
      1,
      center,
      0.6,
      1,
    )).toBeNull();
  });
});

describe('combat overlap helpers', () => {
  it('uses the specified blast falloff curve and clamps outside radius', () => {
    expect(blastFalloff(0, 10)).toBe(1);
    expect(blastFalloff(5, 10)).toBeCloseTo(Math.pow(0.5, 1.35));
    expect(blastFalloff(10, 10)).toBe(0);
    expect(blastFalloff(12, 10)).toBe(0);
    expect(blastFalloff(2, 0)).toBe(0);
  });

  it('checks a moving oriented vehicle against the pedestrian capsule', () => {
    const car = movingCar();
    expect(vehicleOverlapsNpc(car, { x: 0, y: 0, z: 0, height: 1.8, radius: 0.35 })).toBe(true);
    expect(vehicleOverlapsNpc(car, { x: 0, y: 0, z: 1.2, height: 1.8, radius: 0.35 })).toBe(true);
    expect(vehicleOverlapsNpc(car, { x: 4, y: 0, z: 0, height: 1.8, radius: 0.35 })).toBe(false);
    expect(vehicleOverlapsNpc(car, { x: 0, y: 0, z: 2, height: 1.8, radius: 0.35 })).toBe(false);
    expect(vehicleOverlapsNpc({ ...car, speed: 2 }, { x: 0, y: 0, z: 0, height: 1.8, radius: 0.35 })).toBe(false);
  });
});

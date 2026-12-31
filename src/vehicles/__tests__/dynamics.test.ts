import { describe, expect, it } from 'vitest';
import {
  blastFalloff,
  clampTireForce,
  engineForceAtSpeed,
  gearAndRpm,
  headingForward,
  headingRight,
  sanitizeVehicleInput,
  speedSensitiveSteering,
  wrapAngle,
} from '../dynamics';

describe('vehicle dynamics helpers', () => {
  it('uses +Z as heading zero and +X as right', () => {
    expect(headingForward(0)).toEqual({ x: 0, z: 1 });
    expect(headingForward(Math.PI / 2).x).toBeCloseTo(1);
    expect(headingForward(Math.PI / 2).z).toBeCloseTo(0);
    expect(headingRight(0)).toEqual({ x: 1, z: 0 });
  });

  it('wraps angles without changing their direction', () => {
    expect(wrapAngle(Math.PI * 3)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI * 3)).toBeCloseTo(-Math.PI);
  });

  it('reduces engine force to zero at the speed limit', () => {
    expect(engineForceAtSpeed(0, 50, 10_000)).toBe(10_000);
    expect(engineForceAtSpeed(50, 50, 10_000)).toBe(0);
    expect(engineForceAtSpeed(25, 50, 10_000)).toBeGreaterThan(0);
    expect(engineForceAtSpeed(25, 50, 10_000)).toBeLessThan(10_000);
  });

  it('reduces steering lock as speed increases', () => {
    expect(speedSensitiveSteering(1, 0, 0.55)).toBeCloseTo(0.55);
    expect(speedSensitiveSteering(1, 40, 0.55)).toBeLessThan(0.55);
    expect(speedSensitiveSteering(-1, 40, 0.55)).toBeLessThan(0);
  });

  it('limits lateral tire force by the available friction load', () => {
    expect(clampTireForce(1_000, 500, 0.8)).toBe(400);
    expect(clampTireForce(-1_000, 500, 0.8)).toBe(-400);
  });

  it('derives bounded gears and rpm in both directions', () => {
    expect(gearAndRpm(0, 50, 0)).toEqual({ gear: 0, rpm: 800 });
    expect(gearAndRpm(-5, 50, 0).gear).toBe(-1);
    const low = gearAndRpm(2, 50, 1);
    const high = gearAndRpm(40, 50, 1);
    expect(high.gear).toBeGreaterThan(low.gear);
    expect(low.rpm).toBeGreaterThanOrEqual(800);
    expect(high.rpm).toBeLessThanOrEqual(7_000);
  });

  it('uses smooth blast falloff and clamps invalid inputs', () => {
    expect(blastFalloff(0, 10)).toBe(1);
    expect(blastFalloff(5, 10)).toBeCloseTo(0.5 ** 1.35);
    expect(blastFalloff(10, 10)).toBe(0);
    expect(blastFalloff(11, 10)).toBe(0);
    expect(sanitizeVehicleInput({ throttle: 4, steer: -3, handbrake: true })).toEqual({
      throttle: 1,
      steer: -1,
      handbrake: true,
    });
    expect(sanitizeVehicleInput({ throttle: Number.NaN, steer: Number.NaN, handbrake: false })).toEqual({
      throttle: 0,
      steer: 0,
      handbrake: false,
    });
  });
});

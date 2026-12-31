import type { VehicleInput } from '../game/types';

const TAU = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Forward vector for the shared vehicle convention: heading zero faces +Z. */
export function headingForward(heading: number): { x: number; z: number } {
  return { x: Math.sin(heading), z: Math.cos(heading) };
}

/** Right vector for the shared vehicle convention. */
export function headingRight(heading: number): { x: number; z: number } {
  const z = -Math.sin(heading);
  return { x: Math.cos(heading), z: z === 0 ? 0 : z };
}

/** Wrap to [-PI, PI], retaining the positive boundary for positive inputs. */
export function wrapAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const wrapped = ((angle + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (wrapped === -Math.PI && angle > 0) return Math.PI;
  return wrapped;
}

/** Engine force falls away as the car approaches its kind-specific top speed. */
export function engineForceAtSpeed(speed: number, maxSpeed: number, maxForce: number): number {
  if (maxSpeed <= 0 || maxForce <= 0) return 0;
  const ratio = clamp(Math.abs(speed) / maxSpeed, 0, 1);
  return maxForce * Math.max(0, 1 - ratio ** 1.35);
}

/** Less lock at speed keeps high-speed inputs stable while preserving low-speed turn-in. */
export function speedSensitiveSteering(steer: number, speed: number, maxSteer: number): number {
  const safeSteer = Number.isFinite(steer) ? clamp(steer, -1, 1) : 0;
  const safeSpeed = Number.isFinite(speed) ? Math.abs(speed) : 0;
  return maxSteer * safeSteer / (1 + safeSpeed * 0.035);
}

/** Coulomb-style friction ceiling for a tire's lateral force. */
export function clampTireForce(force: number, load: number, friction: number): number {
  const limit = Math.max(0, load) * Math.max(0, friction);
  return clamp(Number.isFinite(force) ? force : 0, -limit, limit);
}

export interface GearRpm {
  gear: number;
  rpm: number;
}

/** A readable five-speed automatic approximation for HUD and audio. */
export function gearAndRpm(forwardSpeed: number, maxSpeed: number, throttle: number): GearRpm {
  const speed = Number.isFinite(forwardSpeed) ? forwardSpeed : 0;
  const safeMaxSpeed = Math.max(1, maxSpeed);
  const pedal = Number.isFinite(throttle) ? Math.abs(clamp(throttle, -1, 1)) : 0;
  if (speed < -0.5) {
    const reverseRatio = clamp(Math.abs(speed) / (safeMaxSpeed * 0.28), 0, 1);
    return { gear: -1, rpm: Math.round(clamp(900 + reverseRatio * 4_200 + pedal * 500, 800, 7_000)) };
  }
  if (Math.abs(speed) < 0.5 && pedal === 0) return { gear: 0, rpm: 800 };
  const ratio = clamp(Math.abs(speed) / safeMaxSpeed, 0, 1);
  const gear = clamp(1 + Math.floor(ratio * 5), 1, 5);
  const rpm = Math.round(clamp(900 + ratio * 5_200 + pedal * 500, 800, 7_000));
  return { gear, rpm };
}

/** Shared explosion falloff; no damage is applied outside the radius. */
export function blastFalloff(distance: number, radius: number): number {
  if (!Number.isFinite(distance) || !Number.isFinite(radius) || radius <= 0) return 0;
  const remaining = clamp(1 - Math.max(0, distance) / radius, 0, 1);
  return remaining ** 1.35;
}

/** Sanitize keyboard/AI input before it reaches the fixed-step solver. */
export function sanitizeVehicleInput(input: VehicleInput): VehicleInput {
  return {
    throttle: Number.isFinite(input.throttle) ? clamp(input.throttle, -1, 1) : 0,
    steer: Number.isFinite(input.steer) ? clamp(input.steer, -1, 1) : 0,
    handbrake: input.handbrake === true,
  };
}

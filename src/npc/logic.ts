import type { Vec3, VehiclePoseInfo } from '../game/types';

const EPSILON = 1e-8;

export interface LoopPath {
  readonly points: readonly Vec3[];
  readonly lengths: readonly number[];
  /** Distance at the start of each segment. */
  readonly cumulative: readonly number[];
  readonly length: number;
}

export interface PathSample {
  x: number;
  y: number;
  z: number;
  /** Forward tangent heading; heading 0 faces +Z. */
  heading: number;
  segmentIndex: number;
}

export interface CapsuleHit {
  distance: number;
  point: Vec3;
}

export interface NpcOverlapShape {
  x: number;
  y: number;
  z: number;
  height: number;
  radius: number;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeDistance(path: LoopPath, distance: number): number {
  if (path.length <= EPSILON || !Number.isFinite(distance)) return 0;
  const wrapped = distance % path.length;
  return wrapped < 0 ? wrapped + path.length : wrapped;
}

/** Build immutable segment metrics for a closed XZ waypoint loop. */
export function makeLoopPath(points: Vec3[]): LoopPath {
  const clean = points
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z))
    .map((point) => ({ x: point.x, y: point.y, z: point.z }));
  const lengths: number[] = [];
  const cumulative: number[] = [];
  let total = 0;
  for (let index = 0; index < clean.length; index += 1) {
    const a = clean[index];
    const b = clean[(index + 1) % clean.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    cumulative.push(total);
    lengths.push(length);
    total += length;
  }
  return { points: clean, lengths, cumulative, length: total };
}

/** Sample a closed loop at an arbitrary distance, including reverse tangents via the caller. */
export function sampleLoop(path: LoopPath, distance: number): PathSample {
  const points = path.points;
  if (points.length === 0) return { x: 0, y: 0, z: 0, heading: 0, segmentIndex: 0 };
  if (points.length === 1 || path.length <= EPSILON) {
    const point = points[0];
    return { x: point.x, y: point.y, z: point.z, heading: 0, segmentIndex: 0 };
  }

  const wrapped = normalizeDistance(path, distance);
  let segmentIndex = points.length - 1;
  for (let index = 0; index < points.length; index += 1) {
    const start = path.cumulative[index];
    const end = start + path.lengths[index];
    if (wrapped >= start && (wrapped < end || index === points.length - 1)) {
      segmentIndex = index;
      break;
    }
  }
  // Skip zero-length segments produced by duplicate waypoints.
  while (segmentIndex < points.length - 1 && path.lengths[segmentIndex] <= EPSILON) segmentIndex += 1;
  const a = points[segmentIndex];
  const b = points[(segmentIndex + 1) % points.length];
  const segmentLength = path.lengths[segmentIndex];
  const t = segmentLength > EPSILON ? clamp((wrapped - path.cumulative[segmentIndex]) / segmentLength, 0, 1) : 0;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    heading: Math.atan2(b.x - a.x, b.z - a.z),
    segmentIndex,
  };
}

/** Advance along a loop, wrapping at either end and honoring direction -1 or +1. */
export function advanceLoopDistance(
  path: LoopPath,
  distance: number,
  delta: number,
  direction: number,
): number {
  if (path.length <= EPSILON) return 0;
  const step = Number.isFinite(delta) ? delta : 0;
  const sign = direction < 0 ? -1 : 1;
  return normalizeDistance(path, distance + step * sign);
}

/** Shared explosion falloff: (1 - distance / radius)^1.35, clamped to [0, 1]. */
export function blastFalloff(distance: number, radius: number): number {
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(distance)) return 0;
  const remaining = clamp(1 - Math.max(0, distance) / radius, 0, 1);
  return Math.pow(remaining, 1.35);
}

function raySphere(
  origin: Vec3,
  direction: Vec3,
  center: Vec3,
  radius: number,
): number | null {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const oz = origin.z - center.z;
  const b = ox * direction.x + oy * direction.y + oz * direction.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const discriminant = b * b - c;
  if (discriminant < 0) return null;
  const root = Math.sqrt(Math.max(0, discriminant));
  let distance = -b - root;
  if (distance < 0) distance = -b + root;
  return distance >= 0 ? distance : null;
}

function originInsideCapsule(
  origin: Vec3,
  center: Vec3,
  radius: number,
  height: number,
): boolean {
  if (height <= radius * 2) {
    const sphereRadius = height * 0.5;
    const sphereY = center.y + sphereRadius;
    const dx = origin.x - center.x;
    const dy = origin.y - sphereY;
    const dz = origin.z - center.z;
    return dx * dx + dy * dy + dz * dz <= sphereRadius * sphereRadius;
  }
  const dx = origin.x - center.x;
  const dz = origin.z - center.z;
  const horizontal = dx * dx + dz * dz;
  const bottom = center.y + radius;
  const top = center.y + height - radius;
  if (origin.y >= bottom && origin.y <= top && horizontal <= radius * radius) return true;
  const bottomDistance = (origin.x - center.x) ** 2 + (origin.y - bottom) ** 2 + (origin.z - center.z) ** 2;
  const topDistance = (origin.x - center.x) ** 2 + (origin.y - top) ** 2 + (origin.z - center.z) ** 2;
  return bottomDistance <= radius * radius || topDistance <= radius * radius;
}

/**
 * Raycast a vertical capsule whose base is at center.y. The direction is normalized
 * internally, so distance and point are in world units even for non-unit input rays.
 */
export function raycastVerticalCapsule(
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
  center: Vec3,
  radius: number,
  height: number,
): CapsuleHit | null {
  if (
    !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z) ||
    !Number.isFinite(direction.x) || !Number.isFinite(direction.y) || !Number.isFinite(direction.z) ||
    !Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z) ||
    Number.isNaN(maxDistance) || maxDistance <= 0 || !Number.isFinite(radius) || !Number.isFinite(height) ||
    radius <= 0 || height <= 0
  ) return null;
  const directionLength = Math.hypot(direction.x, direction.y, direction.z);
  if (directionLength <= EPSILON) return null;
  const dir = {
    x: direction.x / directionLength,
    y: direction.y / directionLength,
    z: direction.z / directionLength,
  };
  const max = maxDistance === Number.POSITIVE_INFINITY ? maxDistance : maxDistance;
  const r = radius;
  const h = height;
  if (originInsideCapsule(origin, center, r, h)) {
    return { distance: 0, point: { x: origin.x, y: origin.y, z: origin.z } };
  }

  let nearest = Number.POSITIVE_INFINITY;
  const consider = (distance: number | null): void => {
    if (distance === null || distance < -EPSILON || distance > max + EPSILON) return;
    nearest = Math.min(nearest, Math.max(0, distance));
  };

  if (h <= r * 2) {
    const sphereRadius = h * 0.5;
    consider(raySphere(origin, dir, { x: center.x, y: center.y + h * 0.5, z: center.z }, sphereRadius));
  } else {
    const bottom = { x: center.x, y: center.y + r, z: center.z };
    const top = { x: center.x, y: center.y + h - r, z: center.z };
    consider(raySphere(origin, dir, bottom, r));
    consider(raySphere(origin, dir, top, r));

    // Intersect the infinite vertical cylinder, then retain only the side
    // between the two hemispherical cap centers.
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a > EPSILON) {
      const ox = origin.x - center.x;
      const oz = origin.z - center.z;
      const b = 2 * (ox * dir.x + oz * dir.z);
      const c = ox * ox + oz * oz - r * r;
      const discriminant = b * b - 4 * a * c;
      if (discriminant >= 0) {
        const root = Math.sqrt(discriminant);
        const distances = [(-b - root) / (2 * a), (-b + root) / (2 * a)];
        for (const distance of distances) {
          if (distance < -EPSILON || distance > max + EPSILON) continue;
          const y = origin.y + dir.y * distance;
          if (y >= bottom.y - EPSILON && y <= top.y + EPSILON) consider(distance);
        }
      }
    }
  }

  if (!Number.isFinite(nearest)) return null;
  return {
    distance: nearest,
    point: {
      x: origin.x + dir.x * nearest,
      y: origin.y + dir.y * nearest,
      z: origin.z + dir.z * nearest,
    },
  };
}

/**
 * Cheap oriented-rectangle versus vertical-capsule overlap. VehiclePoseInfo has
 * no heading, so the current velocity supplies the car's forward axis.
 */
export function vehicleOverlapsNpc(vehicle: VehiclePoseInfo, npc: NpcOverlapShape): boolean {
  const speed = Number.isFinite(vehicle.speed) ? vehicle.speed : Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
  if (!Number.isFinite(speed) || speed <= 3.5) return false;
  const carHeight = Math.max(0, finite(vehicle.height, 1.5));
  const npcHeight = Math.max(0, finite(npc.height, 1.8));
  const carBottom = vehicle.position.y - carHeight * 0.5;
  const carTop = vehicle.position.y + carHeight * 0.5;
  if (npc.y > carTop || npc.y + npcHeight < carBottom) return false;

  const velocityLength = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
  if (velocityLength <= EPSILON) return false;
  const forwardX = vehicle.velocity.x / velocityLength;
  const forwardZ = vehicle.velocity.z / velocityLength;
  const rightX = forwardZ;
  const rightZ = -forwardX;
  const relativeX = npc.x - vehicle.position.x;
  const relativeZ = npc.z - vehicle.position.z;
  const along = relativeX * forwardX + relativeZ * forwardZ;
  const side = relativeX * rightX + relativeZ * rightZ;
  const halfLength = Math.max(0, finite(vehicle.halfLength, 2.5));
  const halfWidth = Math.max(0, finite(vehicle.halfWidth, 1));
  const closestAlong = clamp(along, -halfLength, halfLength);
  const closestSide = clamp(side, -halfWidth, halfWidth);
  const dx = along - closestAlong;
  const dz = side - closestSide;
  const radius = Math.max(0, finite(npc.radius, 0.35));
  return dx * dx + dz * dz <= radius * radius + EPSILON;
}

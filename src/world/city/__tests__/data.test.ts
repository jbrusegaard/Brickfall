import { beforeEach, describe, expect, it } from 'vitest';
import type { CityData, Vec3 } from '../../../game/types';
import { BUILDING_PLANS } from '../../plans';
import { createCityData } from '../data';

function distanceToSegment(point: Vec3, a: Vec3, b: Vec3): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared === 0) return Math.hypot(point.x - a.x, point.z - a.z);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSquared));
  return Math.hypot(point.x - (a.x + dx * t), point.z - (a.z + dz * t));
}

function routeLength(route: Vec3[]): number {
  let length = 0;
  for (let i = 0; i < route.length; i += 1) {
    const next = route[(i + 1) % route.length];
    length += Math.hypot(next.x - route[i].x, next.z - route[i].z);
  }
  return length;
}

function pointInsideBuilding(point: Vec3, margin = 0): boolean {
  return BUILDING_PLANS.some((plan) => {
    const [x, z] = plan.center;
    const halfWidth = plan.footprint.width / 2 + margin;
    const halfDepth = plan.footprint.depth / 2 + margin;
    return Math.abs(point.x - x) <= halfWidth && Math.abs(point.z - z) <= halfDepth;
  });
}

describe('CityData', () => {
  let data: CityData;

  beforeEach(() => {
    data = createCityData();
  });

  it('provides the exact spawn, bounds, and landmark contract', () => {
    expect(data.playerSpawn).toEqual({ position: [2.5, 0, 31], yaw: 0 });
    expect(data.mapBounds).toEqual({ minX: -127, maxX: 127, minZ: -127, maxZ: 127 });
    expect(data.landmarkBuildingId).toBe(0);
  });

  it('includes the guaranteed orange muscle car and 9–13 additional spots', () => {
    expect(data.parkedCarSpots).toHaveLength(13);
    expect(data.parkedCarSpots[0]).toMatchObject({
      position: [8.2, 0, 34.6],
      heading: -Math.PI / 2,
      kind: 'muscle',
      color: 0xff5b35,
    });
    expect(new Set(data.parkedCarSpots.map((spot) => spot.position.join(','))).size).toBe(13);
  });

  it('keeps every parked car inside the map and outside building footprints', () => {
    for (const spot of data.parkedCarSpots) {
      const [x, y, z] = spot.position;
      expect(y).toBe(0);
      expect(x).toBeGreaterThan(data.mapBounds.minX + 2);
      expect(x).toBeLessThan(data.mapBounds.maxX - 2);
      expect(z).toBeGreaterThan(data.mapBounds.minZ + 2);
      expect(z).toBeLessThan(data.mapBounds.maxZ - 2);
      expect(pointInsideBuilding({ x, y, z }, 2.5)).toBe(false);
    }
  });

  it('provides long, closed right-hand traffic loops with 12–25m waypoint spacing', () => {
    expect(data.trafficRoutes.length).toBeGreaterThanOrEqual(4);
    for (const route of data.trafficRoutes) {
      expect(route.length).toBeGreaterThanOrEqual(4);
      expect(routeLength(route)).toBeGreaterThanOrEqual(80);
      for (let i = 0; i < route.length; i += 1) {
        const a = route[i];
        const b = route[(i + 1) % route.length];
        expect(a.y).toBe(0);
        expect(b.y).toBe(0);
        const spacing = Math.hypot(b.x - a.x, b.z - a.z);
        expect(spacing).toBeGreaterThanOrEqual(12 - 1e-6);
        expect(spacing).toBeLessThanOrEqual(25 + 1e-6);
        for (let step = 0; step <= 10; step += 1) {
          const t = step / 10;
          expect(pointInsideBuilding({ x: a.x + (b.x - a.x) * t, y: 0, z: a.z + (b.z - a.z) * t }, 1)).toBe(false);
        }
      }
    }
  });

  it('keeps traffic lanes clear of parked cars', () => {
    for (const route of data.trafficRoutes) {
      for (const spot of data.parkedCarSpots) {
        const [x, , z] = spot.position;
        const point = { x, y: 0, z };
        for (let i = 0; i < route.length; i += 1) {
          const distance = distanceToSegment(point, route[i], route[(i + 1) % route.length]);
          expect(distance).toBeGreaterThan(3);
        }
      }
    }
  });

  it('provides nine closed sidewalk rings at the center of each block ring', () => {
    expect(data.sidewalkPaths).toHaveLength(9);
    const centers = new Set<string>();
    for (const path of data.sidewalkPaths) {
      expect(path.length).toBeGreaterThanOrEqual(4);
      const centerX = path.reduce((sum, point) => sum + point.x, 0) / path.length;
      const centerZ = path.reduce((sum, point) => sum + point.z, 0) / path.length;
      centers.add(`${centerX},${centerZ}`);
      expect(routeLength(path)).toBeGreaterThanOrEqual(80);
      for (let i = 0; i < path.length; i += 1) {
        const point = path[i];
        const next = path[(i + 1) % path.length];
        expect(point.y).toBe(0);
        expect(Math.hypot(next.x - point.x, next.z - point.z)).toBeGreaterThan(0);
        expect(Math.max(Math.abs(point.x - centerX), Math.abs(point.z - centerZ))).toBeLessThanOrEqual(30 + 1e-6);
        expect(Math.max(Math.abs(point.x - centerX), Math.abs(point.z - centerZ))).toBeGreaterThanOrEqual(30 - 1e-6);
      }
    }
    expect(centers).toEqual(new Set(['-80,-80', '-80,0', '-80,80', '0,-80', '0,0', '0,80', '80,-80', '80,0', '80,80']));
  });

  it('keeps pedestrian rings clear of parked cars', () => {
    for (const path of data.sidewalkPaths) {
      for (const spot of data.parkedCarSpots) {
        const [x, , z] = spot.position;
        const point = { x, y: 0, z };
        for (let i = 0; i < path.length; i += 1) {
          expect(distanceToSegment(point, path[i], path[(i + 1) % path.length])).toBeGreaterThan(4);
        }
      }
    }
  });
});

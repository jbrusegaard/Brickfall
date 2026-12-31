import { describe, expect, it } from 'vitest';
import type { BuildingDef, WalkSurface } from '../../game/types';
import { buildingAtPosition, walkSurfaceHeight } from '../movement';

const surface: WalkSurface = {
  id: 1,
  buildingId: 0,
  minX: 0,
  maxX: 2,
  minZ: 0,
  maxZ: 10,
  y0: 0,
  y1: 3.6,
  axis: 'z',
  dir: 1,
};

const meridian: BuildingDef = {
  id: 0,
  name: 'THE MERIDIAN',
  subtitle: 'Grand hotel',
  kind: 'landmark',
  center: [0, 0, -6],
  footprint: { width: 36, depth: 30 },
  floors: 5,
  floorHeight: 3.6,
  groundFloorHeight: 4.6,
  totalChunks: 100,
  landmark: true,
};

describe('player movement queries', () => {
  it('interpolates ramp height and honors reversed ramps', () => {
    expect(walkSurfaceHeight(surface, 1, 5)).toBeCloseTo(1.8);
    expect(walkSurfaceHeight(surface, 1, -1)).toBeNull();
    expect(walkSurfaceHeight({ ...surface, dir: -1 }, 1, 0)).toBeCloseTo(3.6);
    expect(walkSurfaceHeight({ ...surface, dir: -1 }, 1, 10)).toBeCloseTo(0);
  });

  it('detects building interiors only inside the footprint and below the roof', () => {
    expect(buildingAtPosition({ x: 0, y: 0, z: 0 }, [meridian])?.name).toBe('THE MERIDIAN');
    expect(buildingAtPosition({ x: 0, y: 19, z: 0 }, [meridian])).toBeNull();
    expect(buildingAtPosition({ x: 30, y: 0, z: 0 }, [meridian])).toBeNull();
  });
});

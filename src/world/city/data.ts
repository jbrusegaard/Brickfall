import { CITY } from '../../game/config';
import type { CarKind, CityData, ParkedCarSpot, Vec3, Vec3Tuple } from '../../game/types';
import { LANDMARK_BUILDING_ID } from '../plans';

const LANE_OFFSET = 2;
const SIDEWALK_RADIUS = 30;
const TRAFFIC_SEGMENTS_PER_SIDE = 7;
const SIDEWALK_SEGMENTS_PER_SIDE = 4;

/** Four right-hand rectangular loops, spread across the district. */
const TRAFFIC_BLOCKS: ReadonlyArray<readonly [number, number]> = [
  [-80, -80],
  [0, 0],
  [80, -80],
  [-80, 80],
];

function rectangularLoop(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  segmentsPerSide: number,
): Vec3[] {
  // Start at the south-east corner and travel north, west, south, east.
  // This keeps the block on the driver's right on each road.
  const corners: ReadonlyArray<readonly [number, number]> = [
    [maxX, maxZ],
    [maxX, minZ],
    [minX, minZ],
    [minX, maxZ],
  ];
  const points: Vec3[] = [];
  for (let side = 0; side < corners.length; side += 1) {
    const [startX, startZ] = corners[side];
    const [endX, endZ] = corners[(side + 1) % corners.length];
    for (let step = 0; step < segmentsPerSide; step += 1) {
      const t = step / segmentsPerSide;
      points.push({
        x: startX + (endX - startX) * t,
        y: 0,
        z: startZ + (endZ - startZ) * t,
      });
    }
  }
  return points;
}

function trafficLoop(centerX: number, centerZ: number): Vec3[] {
  // Roads around a block are 40m from its center. The 2m lane offset
  // leaves a wide curb/parking shoulder beside the 16m road.
  const half = 40 + LANE_OFFSET;
  return rectangularLoop(
    centerX - half,
    centerX + half,
    centerZ - half,
    centerZ + half,
    TRAFFIC_SEGMENTS_PER_SIDE,
  );
}

function sidewalkLoop(centerX: number, centerZ: number): Vec3[] {
  return rectangularLoop(
    centerX - SIDEWALK_RADIUS,
    centerX + SIDEWALK_RADIUS,
    centerZ - SIDEWALK_RADIUS,
    centerZ + SIDEWALK_RADIUS,
    SIDEWALK_SEGMENTS_PER_SIDE,
  );
}

function parkedSpot(
  position: Vec3Tuple,
  heading: number,
  kind: CarKind,
  color: number,
): ParkedCarSpot {
  return { position, heading, kind, color };
}

const PARKED_CAR_SPOTS: ReadonlyArray<ParkedCarSpot> = [
  parkedSpot([8.2, 0, 34.6], -Math.PI / 2, 'muscle', 0xff5b35),
  parkedSpot([-18.5, 0, 45.4], Math.PI / 2, 'sedan', 0x54d6cc),
  parkedSpot([18.5, 0, -45.4], -Math.PI / 2, 'taxi', 0xffc24b),
  parkedSpot([-58.5, 0, -45.4], -Math.PI / 2, 'van', 0x3c5a66),
  parkedSpot([58.5, 0, 45.4], Math.PI / 2, 'hatch', 0xf4ecd9),
  parkedSpot([-18.5, 0, 114.6], -Math.PI / 2, 'muscle', 0x1c6c72),
  parkedSpot([58.5, 0, -114.6], Math.PI / 2, 'sedan', 0xb54a36),
  parkedSpot([-45.4, 0, 18.5], 0, 'hatch', 0xd99a45),
  parkedSpot([45.4, 0, -18.5], Math.PI, 'taxi', 0xff5b35),
  parkedSpot([-114.6, 0, 58.5], Math.PI, 'van', 0x9dc6b3),
  parkedSpot([114.6, 0, -58.5], 0, 'sedan', 0x1b2f3d),
  parkedSpot([34.6, 0, 58.5], 0, 'muscle', 0xe7d2a7),
  parkedSpot([-34.6, 0, -58.5], Math.PI, 'hatch', 0x54d6cc),
];

/** Build a fresh, serializable city contract for vehicles, NPCs, and the player. */
export function createCityData(): CityData {
  const sidewalkPaths: Vec3[][] = [];
  for (const centerZ of CITY.blockCenters) {
    for (const centerX of CITY.blockCenters) {
      sidewalkPaths.push(sidewalkLoop(centerX, centerZ));
    }
  }

  return {
    playerSpawn: { position: [2.5, 0, 31], yaw: 0 },
    parkedCarSpots: PARKED_CAR_SPOTS.map((spot) => ({
      ...spot,
      position: [...spot.position] as Vec3Tuple,
    })),
    trafficRoutes: TRAFFIC_BLOCKS.map(([x, z]) => trafficLoop(x, z)),
    sidewalkPaths,
    mapBounds: { minX: -127, maxX: 127, minZ: -127, maxZ: 127 },
    landmarkBuildingId: LANDMARK_BUILDING_ID,
  };
}

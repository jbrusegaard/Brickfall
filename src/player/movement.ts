import type { BuildingDef, Vec3, WalkSurface } from '../game/types';

/** Height of a walkable ramp at a world XZ position, or null outside it. */
export function walkSurfaceHeight(surface: WalkSurface, x: number, z: number): number | null {
  if (x < surface.minX || x > surface.maxX || z < surface.minZ || z > surface.maxZ) {
    return null;
  }
  const span = surface.axis === 'x' ? surface.maxX - surface.minX : surface.maxZ - surface.minZ;
  if (span <= 0) return null;
  const coordinate = surface.axis === 'x' ? x : z;
  const min = surface.axis === 'x' ? surface.minX : surface.minZ;
  let t = (coordinate - min) / span;
  if (surface.dir === -1) t = 1 - t;
  t = Math.max(0, Math.min(1, t));
  return surface.y0 + (surface.y1 - surface.y0) * t;
}

/** Return the building containing a point below its roof, if any. */
export function buildingAtPosition(position: Vec3, buildings: BuildingDef[]): BuildingDef | null {
  for (const building of buildings) {
    const [centerX, , centerZ] = building.center;
    const halfWidth = building.footprint.width / 2;
    const halfDepth = building.footprint.depth / 2;
    if (
      position.x < centerX - halfWidth ||
      position.x > centerX + halfWidth ||
      position.z < centerZ - halfDepth ||
      position.z > centerZ + halfDepth
    ) {
      continue;
    }
    const roofHeight = building.groundFloorHeight + (building.floors - 1) * building.floorHeight;
    if (position.y >= -0.5 && position.y < roofHeight) return building;
  }
  return null;
}

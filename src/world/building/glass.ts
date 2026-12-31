import type { GlassHit, GlassPaneDef, Vec3 } from '../../game/types';

const PANE_THICKNESS = 0.08;

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface RayHit {
  distance: number;
  normal: Vec3;
}

function paneBox(pane: GlassPaneDef): Box {
  const [x, y, z] = pane.center;
  const vertical = pane.facing === 'north' || pane.facing === 'south';
  const halfX = vertical ? pane.width / 2 : PANE_THICKNESS / 2;
  const halfZ = vertical ? PANE_THICKNESS / 2 : pane.width / 2;
  return {
    minX: x - halfX,
    maxX: x + halfX,
    minY: y - pane.height / 2,
    maxY: y + pane.height / 2,
    minZ: z - halfZ,
    maxZ: z + halfZ,
  };
}

/** Slab intersection, retaining the entry face normal for VFX. */
function intersectBox(origin: Vec3, direction: Vec3, box: Box, maxDist: number): RayHit | null {
  let near = 0;
  let far = maxDist;
  let normal: Vec3 = { x: 0, y: 0, z: 0 };
  const axes = [
    { origin: origin.x, direction: direction.x, min: box.minX, max: box.maxX, axis: 'x' as const },
    { origin: origin.y, direction: direction.y, min: box.minY, max: box.maxY, axis: 'y' as const },
    { origin: origin.z, direction: direction.z, min: box.minZ, max: box.maxZ, axis: 'z' as const },
  ];
  for (const axis of axes) {
    if (Math.abs(axis.direction) < 1e-9) {
      if (axis.origin < axis.min || axis.origin > axis.max) return null;
      continue;
    }
    let axisNear: number;
    let axisFar: number;
    let axisNormal: Vec3;
    if (axis.direction > 0) {
      axisNear = (axis.min - axis.origin) / axis.direction;
      axisFar = (axis.max - axis.origin) / axis.direction;
      axisNormal = { x: 0, y: 0, z: 0, [axis.axis]: -1 };
    } else {
      axisNear = (axis.max - axis.origin) / axis.direction;
      axisFar = (axis.min - axis.origin) / axis.direction;
      axisNormal = { x: 0, y: 0, z: 0, [axis.axis]: 1 };
    }
    if (axisNear > near) {
      near = axisNear;
      normal = axisNormal;
    }
    far = Math.min(far, axisFar);
    if (near > far) return null;
  }
  if (near < 0 || near > maxDist) return null;
  return { distance: near, normal };
}

/** Raycast only intact panes and return the closest hit within maxDist. */
export function raycastGlassPanes(
  panes: GlassPaneDef[],
  origin: Vec3,
  direction: Vec3,
  maxDist: number,
): GlassHit | null {
  if (!Number.isFinite(maxDist) || maxDist < 0) return null;
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(length) || length < 1e-9) return null;
  const dir = { x: direction.x / length, y: direction.y / length, z: direction.z / length };
  let best: GlassHit | null = null;
  for (const pane of panes) {
    if (pane.shattered) continue;
    const hit = intersectBox(origin, dir, paneBox(pane), maxDist);
    if (!hit || (best && hit.distance >= best.distance)) continue;
    best = {
      paneId: pane.id,
      distance: hit.distance,
      point: {
        x: origin.x + dir.x * hit.distance,
        y: origin.y + dir.y * hit.distance,
        z: origin.z + dir.z * hit.distance,
      },
      normal: hit.normal,
    };
  }
  return best;
}

/** Mark a pane shattered; false means it was already gone. */
export function shatterGlassPane(pane: GlassPaneDef): boolean {
  if (pane.shattered) return false;
  pane.shattered = true;
  return true;
}

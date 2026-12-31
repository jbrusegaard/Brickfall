export interface MapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatChaos(value: number): string {
  return Math.round(clamp(Number.isFinite(value) ? value : 0, 0, Number.MAX_SAFE_INTEGER))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatReserve(reserve: number): string {
  return reserve >= 900 ? '∞' : Math.max(0, Math.round(reserve)).toString();
}

export function normalizeProgress(value: number, target: number): number {
  if (target <= 0) return 1;
  return clamp(value / target, 0, 1);
}

export function getHeatLevel(heat: number): number {
  return Math.round(clamp(Number.isFinite(heat) ? heat : 0, 0, 5));
}

export function getMinimapPoint(
  x: number,
  z: number,
  bounds: MapBounds,
  size: number,
): { x: number; y: number } {
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const depth = Math.max(1, bounds.maxZ - bounds.minZ);
  return {
    x: ((x - bounds.minX) / width) * size,
    y: ((z - bounds.minZ) / depth) * size,
  };
}

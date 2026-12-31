import { describe, expect, it } from 'vitest';
import { BUILDING_PLANS } from '../../plans';
import type { BuildingPlan, StructuralChunkDef, Vec3Tuple, WalkSurface } from '../../../game/types';
import { CHUNK_BASE_HP, MATERIAL_HP_MULT } from '../../../game/config';
import { generateBuildings } from '../generate';

const generated = generateBuildings(BUILDING_PLANS);

function bounds(chunk: StructuralChunkDef) {
  const [x, y, z] = chunk.center;
  const [w, h, d] = chunk.size;
  return { minX: x - w / 2, maxX: x + w / 2, minY: y - h / 2, maxY: y + h / 2, minZ: z - d / 2, maxZ: z + d / 2 };
}

function gap(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): number {
  const dx = Math.max(a.minX - b.maxX, b.minX - a.maxX, 0);
  const dy = Math.max(a.minY - b.maxY, b.minY - a.maxY, 0);
  const dz = Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ, 0);
  return Math.max(dx, dy, dz);
}

function verticalOverlap(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): number {
  return Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
}

function contactAxis(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): number {
  let result = -1;
  const axes = [
    [a.minX, a.maxX, b.minX, b.maxX],
    [a.minY, a.maxY, b.minY, b.maxY],
    [a.minZ, a.maxZ, b.minZ, b.maxZ],
  ];
  for (let axis = 0; axis < axes.length; axis++) {
    const [aMin, aMax, bMin, bMax] = axes[axis];
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    if (overlap > 0.06) continue;
    if (overlap < -0.06) return -1;
    if (result !== -1) return -1;
    result = axis;
  }
  return result;
}

function faceContact(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>): boolean {
  return contactAxis(a, b) >= 0;
}

function canConnect(a: StructuralChunkDef, b: StructuralChunkDef): boolean {
  if (a.buildingId !== b.buildingId) return false;
  const axis = contactAxis(bounds(a), bounds(b));
  if (axis < 0) return false;
  if (a.kind === 'column' && b.kind === 'column') return axis === 1;
  if ((a.kind === 'column' && b.kind === 'slab') || (a.kind === 'slab' && b.kind === 'column')) return true;
  if (a.kind === 'slab' && b.kind === 'slab') return axis === 0 || axis === 2;
  const skin = (kind: StructuralChunkDef['kind']) => kind === 'wall' || kind === 'facade' || kind === 'trim' || kind === 'roof';
  if (skin(a.kind) && skin(b.kind)) return a.floor === b.floor;
  if ((skin(a.kind) && b.kind === 'column') || (a.kind === 'column' && skin(b.kind))) return true;
  return false;
}

function floorBase(plan: BuildingPlan, floor: number): number {
  return floor === 0 ? 0 : plan.groundFloorHeight + (floor - 1) * plan.floorHeight;
}

function entranceCenter(plan: BuildingPlan): { x: number; z: number; axis: 'x' | 'z'; sign: number } {
  const [cx, cz] = plan.center;
  const { width, depth } = plan.footprint;
  switch (plan.entranceSide) {
    case 'north': return { x: cx, z: cz - depth / 2, axis: 'x', sign: -1 };
    case 'south': return { x: cx, z: cz + depth / 2, axis: 'x', sign: 1 };
    case 'east': return { x: cx + width / 2, z: cz, axis: 'z', sign: 1 };
    case 'west': return { x: cx - width / 2, z: cz, axis: 'z', sign: -1 };
  }
}

describe('building generation invariants', () => {
  it('generates all plans with unique finite chunks and contract health', () => {
    expect(generated.buildingDefs).toHaveLength(14);
    expect(generated.chunkDefs.length).toBeGreaterThan(1000);
    const ids = new Set(generated.chunkDefs.map((chunk) => chunk.id));
    expect(ids.size).toBe(generated.chunkDefs.length);
    for (const chunk of generated.chunkDefs) {
      expect(chunk.id).toBeGreaterThan(0);
      expect(chunk.center.every(Number.isFinite)).toBe(true);
      expect(chunk.size.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
      expect(chunk.hp).toBeCloseTo(CHUNK_BASE_HP[chunk.kind] * MATERIAL_HP_MULT[chunk.material]);
      expect(chunk.mass).toBeGreaterThan(0);
      expect(Number.isFinite(chunk.color)).toBe(true);
    }
    for (const plan of BUILDING_PLANS) {
      expect(generated.buildingDefs.some((building) => building.id === plan.id)).toBe(true);
      expect(generated.chunkDefs.some((chunk) => chunk.buildingId === plan.id)).toBe(true);
    }
  });

  it('anchors ground columns and ground wall skins', () => {
    for (const plan of BUILDING_PLANS) {
      const chunks = generated.chunkDefs.filter((chunk) => chunk.buildingId === plan.id);
      const groundColumns = chunks.filter((chunk) => chunk.floor === 0 && chunk.kind === 'column');
      const groundSkins = chunks.filter((chunk) => chunk.floor === 0 && (chunk.kind === 'wall' || chunk.kind === 'facade'));
      expect(groundColumns.length).toBeGreaterThan(0);
      expect(groundSkins.length).toBeGreaterThan(0);
      expect(groundColumns.every((chunk) => chunk.groundAnchored)).toBe(true);
      expect(groundSkins.every((chunk) => chunk.groundAnchored)).toBe(true);
      expect(chunks.filter((chunk) => chunk.floor > 0 && chunk.kind !== 'trim').every((chunk) => !chunk.groundAnchored)).toBe(true);
    }
  });

  it('leaves a clear entrance on every plan entrance side', () => {
    for (const plan of BUILDING_PLANS) {
      const door = entranceCenter(plan);
      const chunks = generated.chunkDefs.filter((chunk) => chunk.buildingId === plan.id && chunk.floor === 0);
      const clearance = { minX: door.x - 1, maxX: door.x + 1, minY: 0, maxY: 2.7, minZ: door.z - 1, maxZ: door.z + 1 };
      if (door.axis === 'x') {
        clearance.minX = door.x - 1;
        clearance.maxX = door.x + 1;
        clearance.minZ = door.z - 0.8;
        clearance.maxZ = door.z + 0.8;
      } else {
        clearance.minX = door.x - 0.8;
        clearance.maxX = door.x + 0.8;
        clearance.minZ = door.z - 1;
        clearance.maxZ = door.z + 1;
      }
      for (const chunk of chunks) {
        const box = bounds(chunk);
        const intersects = box.minX < clearance.maxX && box.maxX > clearance.minX && box.minY < clearance.maxY && box.maxY > clearance.minY && box.minZ < clearance.maxZ && box.maxZ > clearance.minZ;
        expect(intersects, `${plan.name} chunk ${chunk.id} blocks entrance`).toBe(false);
      }
    }
  });

  it('creates connected floor slabs and columns without wall-to-slab vertical contact', () => {
    for (const plan of BUILDING_PLANS) {
      const chunks = generated.chunkDefs.filter((chunk) => chunk.buildingId === plan.id);
      const columns = chunks.filter((chunk) => chunk.kind === 'column');
      const slabs = chunks.filter((chunk) => chunk.kind === 'slab');
      const slabsAndRoof = chunks.filter((chunk) => chunk.kind === 'slab' || chunk.kind === 'roof');
      expect(columns.every((column) => slabsAndRoof.some((slab) => faceContact(bounds(column), bounds(slab))))).toBe(true);
      expect(slabs.some((a) => slabs.some((b) => a.id !== b.id && gap(bounds(a), bounds(b)) <= 0.02))).toBe(true);
      for (const column of columns.filter((chunk) => chunk.floor > 0)) {
        const below = columns.find((candidate) => candidate.floor === column.floor - 1 && candidate.center[0] === column.center[0] && candidate.center[2] === column.center[2]);
        expect(below).toBeDefined();
        expect(gap(bounds(below!), bounds(column))).toBeLessThanOrEqual(0.02);
      }
      for (const skin of chunks.filter((chunk) => chunk.kind === 'wall' || chunk.kind === 'facade' || chunk.kind === 'trim')) {
        for (const slab of slabs) {
          if (skin.buildingId !== slab.buildingId) continue;
          expect(verticalOverlap(bounds(skin), bounds(slab)), `${plan.name}: skin ${skin.id} (${skin.kind}, floor ${skin.floor}, center ${skin.center}, size ${skin.size}) overlaps slab ${slab.id} (floor ${slab.floor}, center ${slab.center}, size ${slab.size})`).toBeLessThanOrEqual(0);
        }
      }
    }
  });

  it('connects every structural chunk to a ground anchor', () => {
    for (const plan of BUILDING_PLANS) {
      const chunks = generated.chunkDefs.filter((chunk) => chunk.buildingId === plan.id);
      const visited = new Set<number>(chunks.filter((chunk) => chunk.groundAnchored).map((chunk) => chunk.id));
      const queue = [...visited];
      for (let index = 0; index < queue.length; index++) {
        const current = chunks.find((chunk) => chunk.id === queue[index])!;
        for (const other of chunks) {
          if (visited.has(other.id) || !canConnect(current, other)) continue;
          visited.add(other.id);
          queue.push(other.id);
        }
      }
      const unanchored = chunks.filter((chunk) => !visited.has(chunk.id)).map((chunk) => `${chunk.id}:${chunk.kind}:f${chunk.floor}`);
      expect(visited.size, `${plan.name}: unanchored ${unanchored.join(', ')}`).toBe(chunks.length);
    }
  });

  it('provides alternating stairs with slab openings and upper landings', () => {
    for (const plan of BUILDING_PLANS) {
      const surfaces = generated.walkSurfaces.filter((surface) => surface.buildingId === plan.id);
      expect(surfaces).toHaveLength(plan.floors - 1);
      const chunks = generated.chunkDefs.filter((chunk) => chunk.buildingId === plan.id);
      for (let floor = 0; floor < plan.floors - 1; floor++) {
        const surface: WalkSurface = surfaces[floor];
        expect(surface.y0).toBeCloseTo(floorBase(plan, floor));
        expect(surface.y1).toBeCloseTo(floorBase(plan, floor + 1));
        const run = surface.axis === 'x' ? surface.maxX - surface.minX : surface.maxZ - surface.minZ;
        const width = surface.axis === 'x' ? surface.maxZ - surface.minZ : surface.maxX - surface.minX;
        expect(run).toBeGreaterThanOrEqual(5);
        expect(run).toBeLessThanOrEqual(6.05);
        expect(width).toBeGreaterThanOrEqual(1.6);
        const upperSlabs = chunks.filter((chunk) => chunk.kind === 'slab' && chunk.floor === floor + 1).map(bounds);
        const midX = (surface.minX + surface.maxX) / 2;
        const midZ = (surface.minZ + surface.maxZ) / 2;
        const midY = (surface.y0 + surface.y1) / 2;
        expect(upperSlabs.some((slab) => midX > slab.minX && midX < slab.maxX && midZ > slab.minZ && midZ < slab.maxZ && midY > slab.minY && midY < slab.maxY)).toBe(false);
        const endX = surface.dir === 1 ? surface.maxX : surface.minX;
        const endZ = surface.dir === 1 ? surface.maxZ : surface.minZ;
        const landingX = surface.axis === 'x' ? endX : midX;
        const landingZ = surface.axis === 'z' ? endZ : midZ;
        expect(upperSlabs.some((slab) => Math.abs(slab.maxY - surface.y1) < 0.001 && landingX >= slab.minX - 0.02 && landingX <= slab.maxX + 0.02 && landingZ >= slab.minZ - 0.02 && landingZ <= slab.maxZ + 0.02)).toBe(true);
      }
    }
  });

  it('hosted glass panes have valid unique ids and hosts', () => {
    const chunkIds = new Set(generated.chunkDefs.map((chunk) => chunk.id));
    const paneIds = new Set(generated.glassPanes.map((pane) => pane.id));
    expect(paneIds.size).toBe(generated.glassPanes.length);
    expect(generated.glassPanes.length).toBeGreaterThan(100);
    for (const pane of generated.glassPanes) {
      expect(pane.id).toBeGreaterThanOrEqual(500000);
      expect(chunkIds.has(pane.hostChunkId)).toBe(true);
      expect(pane.center.every(Number.isFinite)).toBe(true);
      expect(pane.width).toBeGreaterThan(0);
      expect(pane.height).toBeGreaterThan(0);
    }
  });
});

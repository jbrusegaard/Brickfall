import {
  CHUNK_BASE_HP,
  MATERIAL_HP_MULT,
  MATERIAL_MASS_MULT,
} from '../../game/config';
import type {
  BuildingDef,
  BuildingPlan,
  EntranceSide,
  GlassPaneDef,
  MaterialKind,
  StructuralChunkDef,
  StructuralKind,
  WalkSurface,
} from '../../game/types';

export interface GeneratedBuildings {
  chunkDefs: StructuralChunkDef[];
  buildingDefs: BuildingDef[];
  glassPanes: GlassPaneDef[];
  walkSurfaces: WalkSurface[];
}

interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface Grid {
  min: number;
  max: number;
  /** Column center lines, inset by half a column at the perimeter. */
  lines: number[];
  /** Slab tile boundaries; outer tiles reach the footprint edge. */
  slabBounds: number[];
  bays: number;
}

interface Stairwell extends Rect {
  run: number;
  width: number;
  xBay: number;
  zBay: number;
}

const SLAB_THICKNESS = 0.35;
const COLUMN_SIZE = 0.6;
const FACADE_THICKNESS = 0.28;
const WALL_THICKNESS = 0.18;
// A small physical separation keeps skins out of the slab contact graph.
const SKIN_SLAB_GAP = 0.05;
const ENTRANCE_WIDTH = 2.4;
const ENTRANCE_HEIGHT = 3.0;
const INTERIOR_DOOR_WIDTH = 2.2;
const INTERIOR_DOOR_HEIGHT = 2.8;
const STAIR_WIDTH = 1.8;
const STAIR_RUN = 5.6;
const MATERIAL_DENSITY: Record<MaterialKind, number> = {
  concrete: 2400,
  brick: 1800,
  steel: 7850,
  glass: 2500,
  wood: 600,
  stone: 2600,
  plastic: 1200,
};

function floorBase(plan: BuildingPlan, floor: number): number {
  return floor === 0 ? 0 : plan.groundFloorHeight + (floor - 1) * plan.floorHeight;
}

function floorHeight(plan: BuildingPlan, floor: number): number {
  return floor === 0 ? plan.groundFloorHeight : plan.floorHeight;
}

/**
 * Use odd bay counts so the middle of every facade is a bay, not a column.
 * The clear bay must also fit the stair run plus a small column clearance.
 */
function bayCount(length: number): number {
  const usable = length - COLUMN_SIZE;
  const maxByClearance = Math.max(1, Math.floor(usable / (STAIR_RUN + 0.4 + COLUMN_SIZE)));
  const maxOdd = maxByClearance % 2 === 0 ? maxByClearance - 1 : maxByClearance;
  let count = Math.max(1, Math.round(usable / 6));
  if (count % 2 === 0) count += count > 1 ? -1 : 1;
  count = Math.min(count, Math.max(1, maxOdd));
  if (count % 2 === 0) count -= 1;
  return Math.max(1, count);
}

function makeGrid(min: number, max: number, bays: number): Grid {
  const half = COLUMN_SIZE / 2;
  const lines = Array.from({ length: bays + 1 }, (_, index) =>
    min + half + ((max - min - COLUMN_SIZE) * index) / bays,
  );
  return {
    min,
    max,
    lines,
    slabBounds: [min, ...lines.slice(1, -1), max],
    bays,
  };
}

function clearBay(grid: Grid, bay: number): [number, number] {
  const half = COLUMN_SIZE / 2;
  return [grid.lines[bay] + half, grid.lines[bay + 1] - half];
}

function refinedCoordinates(grid: Grid): number[] {
  const values = [grid.min, grid.max];
  for (const line of grid.lines) values.push(line - COLUMN_SIZE / 2, line + COLUMN_SIZE / 2);
  values.sort((a, b) => a - b);
  return values.filter((value, index) => index === 0 || Math.abs(value - values[index - 1]) > 1e-6);
}

function intervalKey(min: number, max: number): string {
  return `${min.toFixed(6)}:${max.toFixed(6)}`;
}

function facadeMaterial(plan: BuildingPlan): MaterialKind {
  if (plan.style === 'brick' || plan.style === 'diner' || plan.style === 'apartment' || plan.style === 'market') return 'brick';
  if (plan.style === 'meridian' || plan.style === 'bank') return 'stone';
  if (plan.style === 'industrial' || plan.style === 'garage' || plan.style === 'radio') return 'steel';
  return 'concrete';
}

function columnMaterial(plan: BuildingPlan): MaterialKind {
  if (plan.style === 'industrial' || plan.style === 'garage' || plan.style === 'radio') return 'steel';
  return 'concrete';
}

function interiorMaterial(plan: BuildingPlan): MaterialKind {
  if (plan.style === 'brick' || plan.style === 'diner' || plan.style === 'apartment' || plan.style === 'market') return 'brick';
  if (plan.style === 'meridian' || plan.style === 'bank') return 'wood';
  return 'concrete';
}

function trimMaterial(plan: BuildingPlan): MaterialKind {
  if (plan.style === 'industrial' || plan.style === 'garage' || plan.style === 'radio' || plan.style === 'tower') return 'steel';
  if (plan.style === 'brick' || plan.style === 'diner' || plan.style === 'apartment' || plan.style === 'market') return 'wood';
  return 'concrete';
}

/** Generate deterministic, world-space structural and walkability data. */
export function generateBuildings(plans: BuildingPlan[]): GeneratedBuildings {
  const chunkDefs: StructuralChunkDef[] = [];
  const buildingDefs: BuildingDef[] = [];
  const glassPanes: GlassPaneDef[] = [];
  const walkSurfaces: WalkSurface[] = [];
  let nextChunkId = 1;
  let nextGlassId = 500000;
  let nextWalkId = 1;

  const addChunk = (
    plan: BuildingPlan,
    kind: StructuralKind,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    material: MaterialKind,
    color: number,
    floor: number,
    groundAnchored: boolean,
  ): StructuralChunkDef | undefined => {
    const width = maxX - minX;
    const height = maxY - minY;
    const depth = maxZ - minZ;
    if (width <= 0.0001 || height <= 0.0001 || depth <= 0.0001) return undefined;
    if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite)) return undefined;
    const chunk: StructuralChunkDef = {
      id: nextChunkId++,
      buildingId: plan.id,
      kind,
      center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
      size: [width, height, depth],
      material,
      hp: CHUNK_BASE_HP[kind] * MATERIAL_HP_MULT[material],
      mass: Math.max(1, width * height * depth * MATERIAL_DENSITY[material] * MATERIAL_MASS_MULT[material]),
      color,
      groundAnchored,
      floor,
    };
    chunkDefs.push(chunk);
    return chunk;
  };

  for (const plan of plans) {
    const [cx, cz] = plan.center;
    const minX = cx - plan.footprint.width / 2;
    const maxX = cx + plan.footprint.width / 2;
    const minZ = cz - plan.footprint.depth / 2;
    const maxZ = cz + plan.footprint.depth / 2;
    const xGrid = makeGrid(minX, maxX, bayCount(plan.footprint.width));
    const zGrid = makeGrid(minZ, maxZ, bayCount(plan.footprint.depth));
    const roofBase = floorBase(plan, plan.floors - 1) + floorHeight(plan, plan.floors - 1);

    // Keep the stair in a back corner, opposite the entrance circulation.
    const xBay = plan.entranceSide === 'east' ? xGrid.bays - 1 : 0;
    const zBay = plan.entranceSide === 'north' ? zGrid.bays - 1 : 0;
    const [stairClearMinX, stairClearMaxX] = clearBay(xGrid, xBay);
    const [stairClearMinZ, stairClearMaxZ] = clearBay(zGrid, zBay);
    const stairRun = Math.min(STAIR_RUN, Math.max(1, stairClearMaxX - stairClearMinX - 0.4));
    const stairWidth = Math.min(STAIR_WIDTH, Math.max(1, stairClearMaxZ - stairClearMinZ - 0.4));
    const stairCenterX = (stairClearMinX + stairClearMaxX) / 2;
    const stairCenterZ = (stairClearMinZ + stairClearMaxZ) / 2;
    const stairwell: Stairwell = {
      minX: stairCenterX - stairRun / 2,
      maxX: stairCenterX + stairRun / 2,
      minZ: stairCenterZ - stairWidth / 2,
      maxZ: stairCenterZ + stairWidth / 2,
      run: stairRun,
      width: stairWidth,
      xBay,
      zBay,
    };

    // Tile floors around the actual column footprints. A slab beside a column
    // shares one face with it; it does not deeply overlap all three axes, which
    // the structural contact graph deliberately rejects as a corner overlap.
    const xCoordinates = refinedCoordinates(xGrid);
    const zCoordinates = refinedCoordinates(zGrid);
    const columnX = new Set(xGrid.lines.map((line) => intervalKey(line - COLUMN_SIZE / 2, line + COLUMN_SIZE / 2)));
    const columnZ = new Set(zGrid.lines.map((line) => intervalKey(line - COLUMN_SIZE / 2, line + COLUMN_SIZE / 2)));
    const floorRects: Rect[] = [];
    for (let xIndex = 0; xIndex < xCoordinates.length - 1; xIndex++) {
      for (let zIndex = 0; zIndex < zCoordinates.length - 1; zIndex++) {
        const minX = xCoordinates[xIndex];
        const maxX = xCoordinates[xIndex + 1];
        const minZ = zCoordinates[zIndex];
        const maxZ = zCoordinates[zIndex + 1];
        if (columnX.has(intervalKey(minX, maxX)) && columnZ.has(intervalKey(minZ, maxZ))) continue;
        floorRects.push({ minX, maxX, minZ, maxZ });
      }
    }

    // Columns are segmented at each floor line; their end faces touch the next
    // segment and the refined slab edges meet their side faces.
    for (let floor = 0; floor < plan.floors; floor++) {
      const base = floorBase(plan, floor);
      const bottom = floor === 0 ? -SLAB_THICKNESS : base;
      const top = base + floorHeight(plan, floor);
      const material = columnMaterial(plan);
      for (const x of xGrid.lines) {
        for (const z of zGrid.lines) {
          addChunk(
            plan,
            'column',
            x - COLUMN_SIZE / 2,
            x + COLUMN_SIZE / 2,
            bottom,
            top,
            z - COLUMN_SIZE / 2,
            z + COLUMN_SIZE / 2,
            material,
            floor === 0 ? plan.palette.base : plan.palette.accent,
            floor,
            floor === 0,
          );
        }
      }
    }

    const addSlabRect = (
      floor: number,
      rect: Rect,
      kind: 'slab' | 'roof',
      opening?: Rect,
    ) => {
      const base = kind === 'roof' ? roofBase : floorBase(plan, floor);
      const minY = base - SLAB_THICKNESS;
      const maxY = base;
      const material: MaterialKind = kind === 'roof' ? 'concrete' : plan.style === 'bank' || plan.style === 'meridian' ? 'stone' : 'concrete';
      const color = kind === 'roof' ? plan.palette.base : floor === 0 ? plan.palette.base : plan.palette.trim;
      const emit = (piece: Rect) => {
        addChunk(
          plan,
          kind,
          piece.minX,
          piece.maxX,
          minY,
          maxY,
          piece.minZ,
          piece.maxZ,
          material,
          color,
          kind === 'roof' ? plan.floors - 1 : floor,
          false,
        );
      };
      if (!opening) {
        emit(rect);
        return;
      }
      const openMinX = Math.max(rect.minX, opening.minX);
      const openMaxX = Math.min(rect.maxX, opening.maxX);
      const openMinZ = Math.max(rect.minZ, opening.minZ);
      const openMaxZ = Math.min(rect.maxZ, opening.maxZ);
      if (openMinX >= openMaxX || openMinZ >= openMaxZ) {
        emit(rect);
        return;
      }
      // Subtract the stairwell from this bay into four touching rectangles.
      // The strips on either side of the run remain as landings on every floor.
      emit({ minX: rect.minX, maxX: openMinX, minZ: rect.minZ, maxZ: rect.maxZ });
      emit({ minX: openMaxX, maxX: rect.maxX, minZ: rect.minZ, maxZ: rect.maxZ });
      emit({ minX: openMinX, maxX: openMaxX, minZ: rect.minZ, maxZ: openMinZ });
      emit({ minX: openMinX, maxX: openMaxX, minZ: openMaxZ, maxZ: rect.maxZ });
    };

    for (let floor = 0; floor < plan.floors; floor++) {
      for (const rect of floorRects) {
        // Ground is a foundation with its top at y=0. Upper slabs have a real
        // opening over the stair run; side strips remain as ramp landings.
        addSlabRect(floor, rect, 'slab', floor > 0 ? stairwell : undefined);
      }
    }
    for (const rect of floorRects) addSlabRect(plan.floors - 1, rect, 'roof');

    const skinVertical = (floor: number): [number, number] => {
      const base = floorBase(plan, floor);
      const next = base + floorHeight(plan, floor);
      return [base + SKIN_SLAB_GAP, next - SLAB_THICKNESS - SKIN_SLAB_GAP];
    };

    const addFacadeBox = (
      plan: BuildingPlan,
      side: EntranceSide,
      axis: 'x' | 'z',
      alongMin: number,
      alongMax: number,
      minY: number,
      maxY: number,
      floor: number,
      material: MaterialKind,
      color: number,
    ): StructuralChunkDef | undefined => {
      if (side === 'north' || side === 'south') {
        const fixedMin = side === 'north' ? minZ : maxZ - FACADE_THICKNESS;
        const fixedMax = side === 'north' ? minZ + FACADE_THICKNESS : maxZ;
        return addChunk(
          plan,
          'facade',
          alongMin,
          alongMax,
          minY,
          maxY,
          fixedMin,
          fixedMax,
          material,
          color,
          floor,
          floor === 0,
        );
      }
      const fixedMin = side === 'west' ? minX : maxX - FACADE_THICKNESS;
      const fixedMax = side === 'west' ? minX + FACADE_THICKNESS : maxX;
      return addChunk(
        plan,
        'facade',
        fixedMin,
        fixedMax,
        minY,
        maxY,
        alongMin,
        alongMax,
        material,
        color,
        floor,
        floor === 0,
      );
    };

    const addGlass = (
      plan: BuildingPlan,
      side: EntranceSide,
      axis: 'x' | 'z',
      alongCenter: number,
      width: number,
      height: number,
      centerY: number,
      hostChunkId: number,
    ) => {
      let x = alongCenter;
      let z = cz;
      if (side === 'north' || side === 'south') {
        z = side === 'north' ? minZ - 0.035 : maxZ + 0.035;
      } else {
        x = side === 'west' ? minX - 0.035 : maxX + 0.035;
        z = alongCenter;
      }
      glassPanes.push({
        id: nextGlassId++,
        buildingId: plan.id,
        hostChunkId,
        center: [x, centerY, z],
        width: Math.max(0.1, width - 0.12),
        height: Math.max(0.1, height - 0.12),
        facing: side,
        color: plan.palette.window,
        shattered: false,
      });
    };

    const sides: EntranceSide[] = ['north', 'south', 'east', 'west'];
    for (let floor = 0; floor < plan.floors; floor++) {
      const [wallBottom, wallTop] = skinVertical(floor);
      const wallHeight = wallTop - wallBottom;
      const material = facadeMaterial(plan);
      for (const side of sides) {
        const axis: 'x' | 'z' = side === 'north' || side === 'south' ? 'x' : 'z';
        const grid = axis === 'x' ? xGrid : zGrid;
        const entranceBay = Math.floor(grid.bays / 2);
        for (let bay = 0; bay < grid.bays; bay++) {
          const [clearMin, clearMax] = clearBay(grid, bay);
          const clearLength = clearMax - clearMin;
          const isEntrance = floor === 0 && bay === entranceBay && side === plan.entranceSide;
          const openingWidth = isEntrance
            ? plan.kind === 'garage'
              ? Math.min(5.0, clearLength - 0.8)
              : Math.min(ENTRANCE_WIDTH, clearLength - 0.8)
            : Math.min(axis === 'x' ? 2.5 : 2.3, clearLength * 0.48);
          const openingCenter = (clearMin + clearMax) / 2;
          const openingMin = openingCenter - openingWidth / 2;
          const openingMax = openingCenter + openingWidth / 2;
          const openingHeight = isEntrance
            ? plan.kind === 'garage'
              ? Math.min(3.4, wallHeight - 0.2)
              : Math.min(ENTRANCE_HEIGHT, wallHeight - 0.2)
            : Math.min(floor === 0 ? 2.15 : 1.95, wallHeight * 0.58);
          const openingBottom = isEntrance ? 0 : wallBottom + (floor === 0 ? 0.45 : 0.65);
          const openingTop = Math.min(wallTop - 0.08, openingBottom + openingHeight);
          const color = floor === 0 ? plan.palette.base : plan.palette.facade;
          const left = addFacadeBox(plan, side, axis, clearMin, openingMin, wallBottom, wallTop, floor, material, color);
          const right = addFacadeBox(plan, side, axis, openingMax, clearMax, wallBottom, wallTop, floor, material, color);
          if (isEntrance) {
            addFacadeBox(plan, side, axis, openingMin, openingMax, openingTop, wallTop, floor, material, color);
            continue;
          }
          const bottom = addFacadeBox(plan, side, axis, openingMin, openingMax, wallBottom, openingBottom, floor, material, color);
          const top = addFacadeBox(plan, side, axis, openingMin, openingMax, openingTop, wallTop, floor, material, color);
          const host = left ?? right ?? bottom ?? top;
          if (host && openingTop > openingBottom + 0.2) {
            addGlass(plan, side, axis, openingCenter, openingWidth, openingTop - openingBottom, (openingTop + openingBottom) / 2, host.id);
          }
        }
      }
    }

    // One interior partition per floor, with a real door gap in the middle bay.
    // It is on the side away from the stair, so the ramp and lobby stay clear.
    const partitionIndex = plan.entranceSide === 'east' ? 1 : xGrid.bays - 1;
    const partitionX = xGrid.lines[Math.max(1, Math.min(xGrid.bays - 1, partitionIndex))];
    const partitionDoorBay = Math.floor(zGrid.bays / 2);
    for (let floor = 0; floor < plan.floors; floor++) {
      const [wallBottom, wallTop] = skinVertical(floor);
      const wallHeight = wallTop - wallBottom;
      const material = interiorMaterial(plan);
      for (let bay = 0; bay < zGrid.bays; bay++) {
        const [clearMin, clearMax] = clearBay(zGrid, bay);
        const emitWall = (minZ: number, maxZ: number, minY: number, maxY: number) =>
          addChunk(
            plan,
            'wall',
            partitionX - WALL_THICKNESS / 2,
            partitionX + WALL_THICKNESS / 2,
            minY,
            maxY,
            minZ,
            maxZ,
            material,
            floor === 0 ? plan.palette.base : plan.palette.facade,
            floor,
            floor === 0,
          );
        if (bay !== partitionDoorBay) {
          emitWall(clearMin, clearMax, wallBottom, wallTop);
          continue;
        }
        const center = (clearMin + clearMax) / 2;
        const doorWidth = Math.min(INTERIOR_DOOR_WIDTH, clearMax - clearMin - 0.8);
        const doorHeight = Math.min(INTERIOR_DOOR_HEIGHT, wallHeight - 0.2);
        const doorMin = center - doorWidth / 2;
        const doorMax = center + doorWidth / 2;
        emitWall(clearMin, doorMin, wallBottom, wallTop);
        emitWall(doorMax, clearMax, wallBottom, wallTop);
        emitWall(doorMin, doorMax, wallBottom + doorHeight, wallTop);
      }
    }

    // Cornices sit just outside the facade and stop below the next slab.
    for (let floor = 0; floor < plan.floors; floor++) {
      const [, wallTop] = skinVertical(floor);
      const trimBottom = wallTop - 0.22;
      for (const side of sides) {
        if (side === 'north' || side === 'south') {
          const fixedMin = side === 'north' ? minZ - 0.18 : maxZ - 0.03;
          const fixedMax = side === 'north' ? minZ + 0.03 : maxZ + 0.18;
          addChunk(plan, 'trim', minX, maxX, trimBottom, wallTop, fixedMin, fixedMax, trimMaterial(plan), plan.palette.trim, floor, false);
        } else {
          const fixedMin = side === 'west' ? minX - 0.18 : maxX - 0.03;
          const fixedMax = side === 'west' ? minX + 0.03 : maxX + 0.18;
          addChunk(plan, 'trim', fixedMin, fixedMax, trimBottom, wallTop, minZ, maxZ, trimMaterial(plan), plan.palette.trim, floor, false);
        }
      }
    }

    // Parapets overlap the roof edge and the top of perimeter columns slightly,
    // giving the physics graph a real roof/trim connection without slab contact.
    for (const side of sides) {
      const axis: 'x' | 'z' = side === 'north' || side === 'south' ? 'x' : 'z';
      const grid = axis === 'x' ? xGrid : zGrid;
      for (let bay = 0; bay < grid.bays; bay++) {
        const [alongMin, alongMax] = clearBay(grid, bay);
        if (side === 'north' || side === 'south') {
          const fixedMin = side === 'north' ? minZ - 0.22 : maxZ - 0.05;
          const fixedMax = side === 'north' ? minZ + 0.05 : maxZ + 0.22;
          addChunk(plan, 'trim', alongMin, alongMax, roofBase - 0.20, roofBase + 0.65, fixedMin, fixedMax, trimMaterial(plan), plan.palette.trim, plan.floors - 1, false);
        } else {
          const fixedMin = side === 'west' ? minX - 0.22 : maxX - 0.05;
          const fixedMax = side === 'west' ? minX + 0.05 : maxX + 0.22;
          addChunk(plan, 'trim', fixedMin, fixedMax, roofBase - 0.20, roofBase + 0.65, alongMin, alongMax, trimMaterial(plan), plan.palette.trim, plan.floors - 1, false);
        }
      }
    }
    // Ramps alternate direction in the same stairwell. At each upper floor the
    // slab opening ends at the run, leaving a landing on both sides; the next
    // ramp starts from the opposite landing and rises through the next opening.
    for (let floor = 0; floor < plan.floors - 1; floor++) {
      walkSurfaces.push({
        id: nextWalkId++,
        buildingId: plan.id,
        minX: stairwell.minX,
        maxX: stairwell.maxX,
        minZ: stairwell.minZ,
        maxZ: stairwell.maxZ,
        y0: floorBase(plan, floor),
        y1: floorBase(plan, floor + 1),
        axis: 'x',
        dir: floor % 2 === 0 ? 1 : -1,
      });
    }

    buildingDefs.push({
      id: plan.id,
      name: plan.name,
      subtitle: plan.subtitle,
      kind: plan.kind,
      center: [cx, 0, cz],
      footprint: { ...plan.footprint },
      floors: plan.floors,
      floorHeight: plan.floorHeight,
      groundFloorHeight: plan.groundFloorHeight,
      totalChunks: chunkDefs.filter((chunk) => chunk.buildingId === plan.id).length,
      landmark: Boolean(plan.landmark || plan.id === 0),
    });
  }

  return { chunkDefs, buildingDefs, glassPanes, walkSurfaces };
}

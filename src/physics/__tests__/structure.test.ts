import { describe, expect, it } from 'vitest';
import { EventBus } from '../../game/events';
import { DESTRUCTION, SCORE } from '../../game/config';
import { generateBuildings } from '../../world/building/generate';
import { BUILDING_PLANS } from '../../world/plans';
import type {
  BuildingDef,
  StructuralChunkDef,
  StructuralKind,
  Vec3Tuple,
} from '../../game/types';
import { StructuralSystem } from '../Structure';

function makeChunk(
  id: number,
  kind: StructuralKind,
  center: Vec3Tuple,
  size: Vec3Tuple,
  options: Partial<StructuralChunkDef> = {},
): StructuralChunkDef {
  return {
    id,
    buildingId: 1,
    kind,
    center,
    size,
    material: 'concrete',
    hp: 100,
    mass: 100,
    color: 0xb54a36,
    groundAnchored: false,
    floor: 0,
    ...options,
  };
}

function makeBuilding(totalChunks: number, landmark = false): BuildingDef {
  return {
    id: 1,
    name: 'TEST BUILDING',
    subtitle: 'synthetic',
    kind: landmark ? 'landmark' : 'enterable',
    center: [0, 0, 0],
    footprint: { width: 20, depth: 20 },
    floors: 2,
    floorHeight: 3,
    groundFloorHeight: 3,
    totalChunks,
    landmark,
  };
}

function makeSystem(chunks: StructuralChunkDef[], landmark = false) {
  const events = new EventBus();
  const system = new StructuralSystem({
    chunks,
    buildings: [makeBuilding(chunks.length, landmark)],
    events,
  });
  return { events, system };
}

function makeFrame(): StructuralChunkDef[] {
  return [
    makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], {
      groundAnchored: true,
      floor: 0,
    }),
    makeChunk(2, 'slab', [0, 3.15, 0], [4, 0.3, 3], { floor: 0 }),
    makeChunk(3, 'column', [0, 4.8, 0], [0.6, 3, 0.6], { floor: 1 }),
    makeChunk(4, 'slab', [0, 6.45, 0], [4, 0.3, 3], { floor: 1 }),
  ];
}

function makeMultiBay(): StructuralChunkDef[] {
  const chunks: StructuralChunkDef[] = [];
  let id = 1;
  for (let floor = 0; floor < 2; floor += 1) {
    for (const x of [0, 4, 8]) {
      for (const z of [0, 4, 8]) {
        chunks.push(makeChunk(id++, 'column', [x, floor === 0 ? 1.5 : 4.5, z], [0.6, 3, 0.6], {
          floor,
          groundAnchored: floor === 0,
        }));
      }
    }
  }
  for (const y of [2.85, 5.85]) {
    for (const x of [2, 6]) {
      for (const z of [2, 6]) {
        chunks.push(makeChunk(id++, y < 3 ? 'slab' : 'roof', [x, y, z], [3.4, 0.3, 3.4], {
          floor: 1,
        }));
      }
    }
  }
  return chunks;
}

function advance(system: StructuralSystem, seconds: number, step = 1 / 60): void {
  let remaining = seconds;
  while (remaining > 0) {
    const dt = Math.min(step, remaining);
    system.update(dt);
    remaining -= dt;
  }
}

describe('StructuralSystem spatial queries and damage', () => {
  it('returns the nearest ray-AABB hit with a face normal and honors ignore', () => {
    const chunks = [
      makeChunk(1, 'column', [0, 1, 0], [2, 2, 2], { groundAnchored: true }),
      makeChunk(2, 'column', [5, 1, 0], [2, 2, 2], { groundAnchored: true }),
    ];
    const { system } = makeSystem(chunks);

    const hit = system.raycast({ x: -5, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 20);
    expect(hit?.chunkId).toBe(1);
    expect(hit?.distance).toBeCloseTo(4);
    expect(hit?.point.x).toBeCloseTo(-1);
    expect(hit?.normal).toEqual({ x: -1, y: 0, z: 0 });

    const ignored = system.raycast(
      { x: -5, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      20,
      new Set([1]),
    );
    expect(ignored?.chunkId).toBe(2);
    expect(ignored?.distance).toBeCloseTo(9);

    expect(system.queryAABB(-1.1, 0, -1.1, 1.1, 2.1, 1.1).map((c) => c.id)).toEqual([1]);
    system.applyDamage(1, 1_000);
    expect(system.isIntact(1)).toBe(false);
    expect(system.getChunkBox(1)).toBeNull();
    expect(system.queryAABB(-1.1, 0, -1.1, 1.1, 2.1, 1.1)).toEqual([]);
  });

  it('emits hit only while alive and destroyed at zero hp', () => {
    const { events, system } = makeSystem([
      makeChunk(1, 'wall', [0, 1, 0], [2, 2, 0.2], { groundAnchored: true }),
    ]);
    const hits: number[] = [];
    const destroyed: number[] = [];
    events.on('chunk:hit', (e) => hits.push(e.hp));
    events.on('chunk:destroyed', (e) => destroyed.push(e.chunkId));

    const first = system.applyDamage(1, 30, { x: 0, y: 1, z: 0.1 });
    expect(first.destroyedIds).toEqual([]);
    expect(hits).toEqual([70]);
    expect(system.getChunkDef(1)?.hp).toBe(70);

    const second = system.applyDamage(1, 100);
    expect(second.destroyedIds).toEqual([1]);
    expect(destroyed).toEqual([1]);
    expect(hits).toEqual([70]);
    expect(system.getStats().destroyedChunks).toBe(1);
  });
});

describe('StructuralSystem connectivity', () => {
  it('collapses a local Meridian bay after two adjacent south ground columns fail', () => {
    const plan = BUILDING_PLANS[0];
    const generated = generateBuildings([plan]);
    const southZ = plan.center[1] + plan.footprint.depth / 2 - 0.3;
    const southColumns = generated.chunkDefs
      .filter((chunk) => chunk.kind === 'column' && chunk.floor === 0
        && Math.abs(chunk.center[2] - southZ) < 0.01)
      .sort((a, b) => a.center[0] - b.center[0]);
    expect(southColumns.length).toBeGreaterThanOrEqual(4);
    const pairIndex = Math.floor(southColumns.length / 2) - 1;
    const pair = [southColumns[pairIndex], southColumns[pairIndex + 1]];
    const events = new EventBus();
    const system = new StructuralSystem({
      chunks: generated.chunkDefs,
      buildings: generated.buildingDefs,
      events,
    });
    let collapseStarts = 0;
    events.on('building:collapseStart', () => { collapseStarts += 1; });

    system.applyDamage(pair[0].id, 99_999);
    system.applyDamage(pair[1].id, 99_999);
    advance(system, 4);

    expect(system.getBuildingStatus(plan.id).detachedChunks).toBeGreaterThanOrEqual(20);
    expect(collapseStarts).toBe(1);
  });

  it('collapses a local multi-bay section after two adjacent ground columns fail', () => {
    const chunks = makeMultiBay();
    const { events, system } = makeSystem(chunks, true);
    const groundColumns = chunks
      .filter((chunk) => chunk.kind === 'column' && chunk.floor === 0)
      .sort((a, b) => a.center[0] - b.center[0] || a.center[2] - b.center[2]);
    let collapseStarts = 0;
    events.on('building:collapseStart', () => { collapseStarts += 1; });

    system.applyDamage(groundColumns[0].id, 99_999);
    system.applyDamage(groundColumns[1].id, 99_999);
    advance(system, 4);

    expect(system.getBuildingStatus(1).detachedChunks).toBeGreaterThanOrEqual(4);
    expect(collapseStarts).toBe(1);
  });

  it('levels a multi-bay building once after all ground columns fail', () => {
    const chunks = makeMultiBay();
    const { events, system } = makeSystem(chunks, true);
    const collapsed: boolean[] = [];
    let collapseStarts = 0;
    events.on('building:collapseStart', () => { collapseStarts += 1; });
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));

    for (const chunk of chunks.filter((candidate) => candidate.kind === 'column' && candidate.floor === 0)) {
      system.applyDamage(chunk.id, 99_999);
    }
    advance(system, 4);

    expect(collapseStarts).toBe(1);
    expect(collapsed).toEqual([true]);
    expect(system.getBuildingStatus(1).leveled).toBe(true);
  });

  it('drops an unsupported frame after its bottom column is removed', () => {
    const { events, system } = makeSystem(makeFrame(), true);
    let collapseStarts = 0;
    let detached = 0;
    const collapsed: boolean[] = [];
    events.on('building:collapseStart', (e) => {
      collapseStarts += 1;
      expect(e.chaosValue).toBe(SCORE.collapseBonus + SCORE.landmarkBonus);
    });
    events.on('chunk:detached', () => { detached += 1; });
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));

    const result = system.applyDamage(1, 1_000);
    expect(result.destroyedIds).toEqual([1]);
    advance(system, 0.1);
    advance(system, 3);

    expect(collapseStarts).toBe(1);
    expect(detached).toBe(3);
    expect(result.buildingIdsCollapsed).toContain(1);
    expect(system.getStats().destroyedChunks).toBe(1);
    expect(system.getStats().detachedChunks).toBe(3);
    expect(system.getBuildingStatus(1).remainingChunks).toBe(0);
    expect(system.getBuildingStatus(1).damage).toBe(1);
    expect(collapsed).toEqual([true]);
  });

  it('does not collapse the frame when only a ground facade is destroyed', () => {
    const chunks = [
      ...makeFrame(),
      makeChunk(5, 'facade', [0.4, 1.5, 0], [0.2, 3, 3], {
        groundAnchored: true,
        floor: 0,
      }),
    ];
    const { events, system } = makeSystem(chunks);
    let collapseStarts = 0;
    events.on('building:collapseStart', () => { collapseStarts += 1; });

    system.applyDamage(5, 1_000);
    advance(system, 3);

    expect(collapseStarts).toBe(0);
    expect(system.getStats().detachedChunks).toBe(0);
    expect(system.isIntact(1)).toBe(true);
    expect(system.isIntact(2)).toBe(true);
    expect(system.isIntact(3)).toBe(true);
    expect(system.isIntact(4)).toBe(true);
  });

  it.each(['facade', 'trim'] as const)('detaches one %s piece without a building collapse', (kind) => {
    const chunks = [
      makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], {
        groundAnchored: true,
      }),
      makeChunk(2, kind, [0.4, 1.5, 0], [0.2, 3, 3], { floor: 0 }),
      makeChunk(3, 'column', [10, 1.5, 0], [0.6, 3, 0.6], {
        groundAnchored: true,
      }),
      makeChunk(4, 'slab', [10, 3.15, 0], [2, 0.3, 2], { floor: 0 }),
      makeChunk(5, 'wall', [20, 1.5, 0], [2, 3, 0.2], {
        groundAnchored: true,
      }),
    ];
    const { events, system } = makeSystem(chunks);
    let collapseStarts = 0;
    const collapsed: boolean[] = [];
    events.on('building:collapseStart', () => { collapseStarts += 1; });
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));

    system.applyDamage(1, 1_000);
    advance(system, 8);

    expect(system.isIntact(2)).toBe(false);
    expect(system.getBuildingStatus(1).detachedChunks).toBe(1);
    expect(collapseStarts).toBe(0);
    expect(collapsed).toEqual([]);
    expect(system.getBuildingStatus(1).collapsed).toBe(false);
  });

  it('emits one significant collapse and one leveled result for ground columns', () => {
    const chunks = [
      makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], { groundAnchored: true }),
      makeChunk(2, 'column', [2, 1.5, 0], [0.6, 3, 0.6], { groundAnchored: true }),
      makeChunk(3, 'slab', [1, 3.15, 0], [4, 0.3, 2], { floor: 0 }),
      makeChunk(4, 'column', [0, 4.8, 0], [0.6, 3, 0.6], { floor: 1 }),
      makeChunk(5, 'column', [2, 4.8, 0], [0.6, 3, 0.6], { floor: 1 }),
      makeChunk(6, 'slab', [1, 6.45, 0], [4, 0.3, 2], { floor: 1 }),
    ];
    const { events, system } = makeSystem(chunks, true);
    let collapseStarts = 0;
    const collapsed: boolean[] = [];
    events.on('building:collapseStart', () => { collapseStarts += 1; });
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));

    system.applyDamage(1, 1_000);
    system.applyDamage(2, 1_000);
    advance(system, 3);

    expect(collapseStarts).toBe(1);
    expect(collapsed).toEqual([true]);
    expect(system.getStats().collapses).toBe(1);
    expect(system.getStats().buildingsLeveled).toBe(1);
    expect(system.getBuildingStatus(1).collapsed).toBe(true);
    expect(system.getBuildingStatus(1).leveled).toBe(true);
  });

  it('leaves untouched buildings unchanged when another building collapses', () => {
    const buildingA = makeFrame();
    const buildingB = [
      makeChunk(11, 'column', [100, 1.5, 0], [0.6, 3, 0.6], {
        buildingId: 2,
        groundAnchored: true,
      }),
      // Deliberately unanchored and disconnected: a global connectivity sweep
      // must not find and collapse this unrelated piece.
      makeChunk(12, 'roof', [100, 10, 0], [1, 1, 1], { buildingId: 2, floor: 1 }),
    ];
    const events = new EventBus();
    const system = new StructuralSystem({
      chunks: [...buildingA, ...buildingB],
      buildings: [makeBuilding(4), { ...makeBuilding(2), id: 2, name: 'OTHER BUILDING' }],
      events,
    });
    const collapseStarts: number[] = [];
    events.on('building:collapseStart', (e) => collapseStarts.push(e.buildingId));

    system.applyDamage(1, 1_000);
    advance(system, 3);

    expect(collapseStarts).toEqual([1]);
    expect(system.getBuildingStatus(2)).toMatchObject({
      destroyedChunks: 0,
      detachedChunks: 0,
      remainingChunks: 2,
      collapsing: false,
    });
  });

  it('does not use wall-slab vertical contact as a support', () => {
    const chunks = [
      makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], {
        groundAnchored: true,
        floor: 0,
      }),
      makeChunk(2, 'slab', [0, 3.15, 0], [6, 0.3, 2], { floor: 0 }),
      makeChunk(3, 'wall', [2, 1.5, 0], [0.2, 3, 2], {
        groundAnchored: true,
        floor: 0,
      }),
    ];
    const { system } = makeSystem(chunks);
    system.applyDamage(1, 1_000);
    advance(system, 1);
    expect(system.isIntact(2)).toBe(false);
    expect(system.isIntact(3)).toBe(true);
  });

  it('uses horizontal slab contact but respects the contact gap', () => {
    const touching = [
      makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], {
        groundAnchored: true,
      }),
      makeChunk(2, 'slab', [0, 3.15, 0], [2, 0.3, 2]),
      makeChunk(3, 'slab', [2, 3.15, 0], [2, 0.3, 2], {
        groundAnchored: true,
      }),
    ];
    const first = makeSystem(touching).system;
    first.applyDamage(1, 1_000);
    advance(first, 1);
    expect(first.isIntact(2)).toBe(true);

    const separated = touching.map((chunk) => chunk.id === 3
      ? { ...chunk, center: [2.1, 3.15, 0] as Vec3Tuple }
      : chunk);
    const second = makeSystem(separated).system;
    second.applyDamage(1, 1_000);
    advance(second, 1);
    expect(second.isIntact(2)).toBe(false);
  });

  it('treats roof like a wall for vertical slab contact', () => {
    const chunks = [
      makeChunk(1, 'column', [0, 1.5, 0], [0.6, 3, 0.6], {
        groundAnchored: true,
        floor: 0,
      }),
      makeChunk(2, 'slab', [0, 3.15, 0], [6, 0.3, 2], { floor: 0 }),
      makeChunk(3, 'roof', [2, 3.45, 0], [2, 0.3, 2], {
        groundAnchored: true,
        floor: 0,
      }),
    ];
    const { system } = makeSystem(chunks);
    system.applyDamage(1, 1_000);
    advance(system, 1);
    expect(system.isIntact(2)).toBe(false);
    expect(system.isIntact(3)).toBe(true);
  });
});

describe('StructuralSystem blast, debris, and status', () => {
  it('batches blast removals and detaches the unsupported remainder', () => {
    const { events, system } = makeSystem(makeFrame());
    let collapseStarts = 0;
    const collapsed: boolean[] = [];
    events.on('building:collapseStart', () => { collapseStarts += 1; });
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));
    const result = system.applyRadialDamage(
      { x: 0, y: 1.5, z: 0 },
      10.5,
      120,
      8,
      { type: 'explosion' },
    );
    expect(result.destroyedIds).toContain(1);
    expect(result.buildingIdsCollapsed).toContain(1);
    advance(system, 3);
    expect(result.detachedIds.length + system.getStats().detachedChunks).toBeGreaterThan(0);
    expect(system.getStats().detachedChunks).toBe(3);
    expect(system.getDebris().length).toBeGreaterThan(0);
    expect(collapseStarts).toBe(1);
    expect(collapsed).toEqual([true]);
  });

  it('does not re-emit stale hit events during a radial damage batch', () => {
    const { events, system } = makeSystem([
      makeChunk(1, 'wall', [0, 1, 0], [2, 2, 0.2], { groundAnchored: true }),
    ]);
    let hits = 0;
    events.on('chunk:hit', () => { hits += 1; });
    system.applyDamage(1, 10);
    expect(hits).toBe(1);
    system.applyRadialDamage({ x: 100, y: 100, z: 100 }, 1, 0);
    expect(hits).toBe(1);
  });

  it('keeps debris finite and lets it sleep', () => {
    const { system } = makeSystem([
      makeChunk(1, 'column', [0, 1, 0], [2, 2, 2], { groundAnchored: true }),
    ]);
    system.applyDamage(1, 1_000);
    advance(system, 8);
    const debris = system.getDebris();
    expect(debris.length).toBeGreaterThan(0);
    expect(debris.length).toBeLessThanOrEqual(DESTRUCTION.maxDebris);
    for (const body of debris) {
      expect(Number.isFinite(body.position.x)).toBe(true);
      expect(Number.isFinite(body.position.y)).toBe(true);
      expect(Number.isFinite(body.position.z)).toBe(true);
      expect(Number.isFinite(body.velocity.x)).toBe(true);
      expect(Number.isFinite(body.quaternion[0])).toBe(true);
    }
    expect(debris.some((body) => body.sleeping || body.dead)).toBe(true);
  });

  it('emits one leveled collapse event and keeps counters coherent', () => {
    const chunks = [1, 2, 3, 4].map((id) => makeChunk(
      id,
      'wall',
      [id * 3, 1, 0],
      [2, 2, 0.2],
      { groundAnchored: true },
    ));
    const { events, system } = makeSystem(chunks, true);
    const collapsed: boolean[] = [];
    events.on('building:collapsed', (e) => collapsed.push(e.leveled));

    system.applyDamage(1, 1_000);
    system.applyDamage(2, 1_000);
    system.applyDamage(3, 1_000);
    expect(collapsed).toEqual([true]);
    expect(system.getStats().buildingsLeveled).toBe(1);
    expect(system.getBuildingStatus(1).leveled).toBe(true);
    expect(system.getBuildingStatus(1).collapsed).toBe(true);

    system.applyDamage(4, 1_000);
    advance(system, 2);
    expect(collapsed).toEqual([true]);
    expect(system.getStats().buildingsLeveled).toBe(1);
  });
});

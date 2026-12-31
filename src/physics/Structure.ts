import { DESTRUCTION, SCORE } from '../game/config';
import type { EventBus } from '../game/events';
import type {
  AABB,
  BuildingDef,
  BuildingStatus,
  DamageResult,
  DamageSource,
  DebrisBody,
  QuatTuple,
  StructuralChunkDef,
  StructuralHit,
  StructuralStats,
  Vec3,
  Vec3Tuple,
} from '../game/types';

const CONTACT_GAP = 0.06;
const HASH_CELL_SIZE = 4;
const GRAVITY = 14;
const GROUND_RESTITUTION = 0.18;
const FIXED_STEP = 1 / 120;
const MAX_FRAME_DT = 0.1;
const MAX_SUBSTEPS = 12;
const MAX_RADIAL_TARGETS = 512;
const EPSILON = 1e-8;

type ChunkState = 'intact' | 'destroyed' | 'detached';
type Axis = 0 | 1 | 2;

interface ChunkRecord {
  def: StructuralChunkDef;
  box: AABB;
  hp: number;
  maxHp: number;
  state: ChunkState;
}

interface BuildingRecord {
  def: BuildingDef;
  total: number;
  destroyed: number;
  detached: number;
  pending: Set<number>;
  collapseStarted: boolean;
  collapsedEmitted: boolean;
  collapsed: boolean;
  leveled: boolean;
}

interface PendingDetachment {
  chunkId: number;
  due: number;
  point: Vec3;
  direction?: Vec3;
  impulse?: Vec3;
}

interface SupportIndex {
  columns: ChunkRecord[];
  stacks: Map<string, Map<number, ChunkRecord>>;
  xLines: number[];
  zLines: number[];
  maxFloor: number;
}

interface SupportGroup {
  buildingId: number;
  records: ChunkRecord[];
  originFloor: number;
  support: boolean;
}

interface SimDebris extends DebrisBody {
  mass: number;
  sleepTimer: number;
  sleepElapsed: number;
  grounded: boolean;
  spawnOrder: number;
}

interface DamageEvent {
  type: 'hit' | 'destroyed';
  record: ChunkRecord;
  point: Vec3;
  normal: Vec3;
  damage: number;
}

interface RayIntersection {
  distance: number;
  normal: Vec3;
}

const EMPTY_RESULT = (): DamageResult => ({
  destroyedIds: [],
  detachedIds: [],
  buildingIdsCollapsed: [],
  totalDamage: 0,
});

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function vec(x: number, y: number, z: number): Vec3 {
  return { x: finite(x), y: finite(y), z: finite(z) };
}

function copyVec(value: Vec3): Vec3 {
  return { x: finite(value.x), y: finite(value.y), z: finite(value.z) };
}

function copyTuple(value: Vec3Tuple): Vec3Tuple {
  return [finite(value[0]), finite(value[1]), finite(value[2])];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return vec(a.x + b.x, a.y + b.y, a.z + b.z);
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return vec(a.x - b.x, a.y - b.y, a.z - b.z);
}

function scale(value: Vec3, amount: number): Vec3 {
  return vec(value.x * amount, value.y * amount, value.z * amount);
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function length(value: Vec3): number {
  return Math.hypot(value.x, value.y, value.z);
}

function normalize(value: Vec3, fallback = vec(0, 1, 0)): Vec3 {
  const magnitude = length(value);
  if (!Number.isFinite(magnitude) || magnitude < EPSILON) return copyVec(fallback);
  return scale(value, 1 / magnitude);
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function centerOf(record: ChunkRecord): Vec3 {
  return vec(record.def.center[0], record.def.center[1], record.def.center[2]);
}

function boxFromChunk(def: StructuralChunkDef): AABB {
  const center = def.center;
  const size = def.size;
  const hx = Math.max(0.0001, Math.abs(finite(size[0], 0.0001)) * 0.5);
  const hy = Math.max(0.0001, Math.abs(finite(size[1], 0.0001)) * 0.5);
  const hz = Math.max(0.0001, Math.abs(finite(size[2], 0.0001)) * 0.5);
  const x = finite(center[0]);
  const y = finite(center[1]);
  const z = finite(center[2]);
  return { minX: x - hx, maxX: x + hx, minY: y - hy, maxY: y + hy, minZ: z - hz, maxZ: z + hz };
}

function expandBox(box: AABB, amount: number): AABB {
  return {
    minX: box.minX - amount,
    maxX: box.maxX + amount,
    minY: box.minY - amount,
    maxY: box.maxY + amount,
    minZ: box.minZ - amount,
    maxZ: box.maxZ + amount,
  };
}

function boxesIntersect(a: AABB, b: AABB): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX
    && a.minY <= b.maxY && a.maxY >= b.minY
    && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

function supportKey(x: number, z: number): string {
  return `${Math.round(x * 1000) / 1000},${Math.round(z * 1000) / 1000}`;
}

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    if (result.length === 0 || Math.abs(value - result[result.length - 1]) > CONTACT_GAP) result.push(value);
  }
  return result;
}

function bearingXZ(a: AABB, b: AABB): boolean {
  const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  if (overlapX < -CONTACT_GAP || overlapZ < -CONTACT_GAP) return false;
  return overlapX > CONTACT_GAP || overlapZ > CONTACT_GAP
    || (overlapX > EPSILON && overlapZ > EPSILON);
}

function overlapsXZ(a: AABB, minX: number, maxX: number, minZ: number, maxZ: number, margin = 0): boolean {
  return a.maxX >= minX - margin && a.minX <= maxX + margin
    && a.maxZ >= minZ - margin && a.minZ <= maxZ + margin;
}

function structurallySignificant(records: ChunkRecord[], buildingTotal?: number): boolean {
  if (records.length < 3) return false;
  const hasFrame = records.some((record) =>
    record.def.kind === 'column' || record.def.kind === 'slab' || record.def.kind === 'roof');
  // A lone facade brick, trim piece or single upper column is debris, not a
  // building collapse. Real buildings need a meaningful chunk count (or a
  // quarter of the structure) to count; tiny synthetic test structures count
  // once at least three frame pieces fail.
  if (!hasFrame) return records.length >= 6;
  if (records.length >= 8) return true;
  const total = Math.max(1, buildingTotal ?? records.length);
  if (total <= 40) return records.length >= 3;
  return records.length / total >= 0.25;
}

function nearestPoint(box: AABB, point: Vec3): Vec3 {
  return vec(
    clamp(point.x, box.minX, box.maxX),
    clamp(point.y, box.minY, box.maxY),
    clamp(point.z, box.minZ, box.maxZ),
  );
}

function pointDistanceToBox(box: AABB, point: Vec3): number {
  return distance(nearestPoint(box, point), point);
}

function axisValue(box: AABB, axis: Axis, min: boolean): number {
  if (axis === 0) return min ? box.minX : box.maxX;
  if (axis === 1) return min ? box.minY : box.maxY;
  return min ? box.minZ : box.maxZ;
}

function pointAxis(point: Vec3, axis: Axis): number {
  if (axis === 0) return point.x;
  if (axis === 1) return point.y;
  return point.z;
}

function axisVector(axis: Axis, sign: number): Vec3 {
  if (axis === 0) return vec(sign, 0, 0);
  if (axis === 1) return vec(0, sign, 0);
  return vec(0, 0, sign);
}

/**
 * Returns the single axis on which two boxes have a face-like relationship.
 * Deep overlap on two axes is not a face contact; edge/corner contact is also
 * deliberately rejected. Small intersections up to CONTACT_GAP are accepted
 * because building generators often overlap touching members slightly.
 */
function faceAxis(a: AABB, b: AABB): Axis | -1 {
  let result: Axis | -1 = -1;
  const axes: Axis[] = [0, 1, 2];
  for (const axis of axes) {
    const overlap = Math.min(axisValue(a, axis, false), axisValue(b, axis, false))
      - Math.max(axisValue(a, axis, true), axisValue(b, axis, true));
    if (overlap > CONTACT_GAP) continue;
    if (overlap < -CONTACT_GAP) return -1;
    if (result !== -1) return -1;
    result = axis;
  }
  return result;
}

function isSkin(kind: StructuralChunkDef['kind']): boolean {
  return kind === 'wall' || kind === 'facade' || kind === 'trim' || kind === 'roof';
}

function canConnect(a: ChunkRecord, b: ChunkRecord): boolean {
  if (a.def.buildingId !== b.def.buildingId) return false;
  const axis = faceAxis(a.box, b.box);
  if (axis === -1) return false;
  const ak = a.def.kind;
  const bk = b.def.kind;

  if (ak === 'column' && bk === 'column') return axis === 1;
  if ((ak === 'column' && bk === 'slab') || (ak === 'slab' && bk === 'column')) return true;
  if (ak === 'slab' && bk === 'slab') return axis === 0 || axis === 2;

  const aSkin = isSkin(ak);
  const bSkin = isSkin(bk);
  if (aSkin && bSkin) return a.def.floor === b.def.floor;
  if ((aSkin && bk === 'column') || (ak === 'column' && bSkin)) return true;
  // In particular, skins never connect to slabs vertically (or horizontally).
  return false;
}

function rayBox(origin: Vec3, direction: Vec3, box: AABB, maxDistance: number): RayIntersection | null {
  let enter = Number.NEGATIVE_INFINITY;
  let exit = Number.POSITIVE_INFINITY;
  let enterAxis: Axis = 0;
  let enterSign = 1;
  let exitAxis: Axis = 0;
  let exitSign = 1;
  const axes: Axis[] = [0, 1, 2];

  for (const axis of axes) {
    const o = pointAxis(origin, axis);
    const d = pointAxis(direction, axis);
    const min = axisValue(box, axis, true);
    const max = axisValue(box, axis, false);
    if (Math.abs(d) < EPSILON) {
      if (o < min || o > max) return null;
      continue;
    }

    const near = d > 0 ? (min - o) / d : (max - o) / d;
    const far = d > 0 ? (max - o) / d : (min - o) / d;
    if (near > enter) {
      enter = near;
      enterAxis = axis;
      enterSign = d > 0 ? -1 : 1;
    }
    if (far < exit) {
      exit = far;
      exitAxis = axis;
      exitSign = d > 0 ? 1 : -1;
    }
    if (enter > exit) return null;
  }

  if (exit < 0 || exit > maxDistance) return null;
  if (enter >= 0) {
    if (enter > maxDistance) return null;
    return { distance: enter, normal: axisVector(enterAxis, enterSign) };
  }
  // The origin is inside the box. Return the exit face rather than a zero
  // distance hit so camera/vehicle rays still have a useful surface normal.
  return { distance: exit, normal: axisVector(exitAxis, exitSign) };
}

function normalAtPoint(record: ChunkRecord, point: Vec3): Vec3 {
  const box = record.box;
  const candidates: { axis: Axis; sign: number; distance: number }[] = [
    { axis: 0, sign: -1, distance: Math.abs(point.x - box.minX) },
    { axis: 0, sign: 1, distance: Math.abs(point.x - box.maxX) },
    { axis: 1, sign: -1, distance: Math.abs(point.y - box.minY) },
    { axis: 1, sign: 1, distance: Math.abs(point.y - box.maxY) },
    { axis: 2, sign: -1, distance: Math.abs(point.z - box.minZ) },
    { axis: 2, sign: 1, distance: Math.abs(point.z - box.maxZ) },
  ];
  candidates.sort((a, b) => a.distance - b.distance);
  return axisVector(candidates[0].axis, candidates[0].sign);
}

function quaternionFromAngularVelocity(
  quaternion: QuatTuple,
  angularVelocity: Vec3,
  dt: number,
): QuatTuple {
  const [x, y, z, w] = quaternion;
  const half = dt * 0.5;
  const dx = half * (angularVelocity.x * w + angularVelocity.y * z - angularVelocity.z * y);
  const dy = half * (angularVelocity.y * w + angularVelocity.z * x - angularVelocity.x * z);
  const dz = half * (angularVelocity.z * w + angularVelocity.x * y - angularVelocity.y * x);
  const dw = half * (-angularVelocity.x * x - angularVelocity.y * y - angularVelocity.z * z);
  let nx = x + dx;
  let ny = y + dy;
  let nz = z + dz;
  let nw = w + dw;
  const magnitude = Math.hypot(nx, ny, nz, nw);
  if (!Number.isFinite(magnitude) || magnitude < EPSILON) return [0, 0, 0, 1];
  nx /= magnitude;
  ny /= magnitude;
  nz /= magnitude;
  nw /= magnitude;
  return [nx, ny, nz, nw];
}

function supportHeight(body: DebrisBody): number {
  const [x, y, z, w] = body.quaternion;
  // Absolute entries of the rotation matrix's world-Y row give the
  // support approximation for the lowest corner of an oriented box.
  const r10 = 2 * (x * y + w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r12 = 2 * (y * z - w * x);
  const [hx, hy, hz] = body.halfExtents;
  return Math.abs(r10) * hx + Math.abs(r11) * hy + Math.abs(r12) * hz;
}

function emptyStatus(buildingId: number): BuildingStatus {
  return {
    buildingId,
    name: `BUILDING ${buildingId}`,
    totalChunks: 0,
    destroyedChunks: 0,
    detachedChunks: 0,
    remainingChunks: 0,
    damage: 0,
    collapsing: false,
    collapsed: false,
    leveled: false,
  };
}

export interface StructuralSystemOptions {
  chunks: StructuralChunkDef[];
  buildings: BuildingDef[];
  events: EventBus;
}

export class StructuralSystem {
  private readonly events: EventBus;
  private readonly chunks = new Map<number, ChunkRecord>();
  private readonly buildings = new Map<number, BuildingRecord>();
  private readonly adjacency = new Map<number, Set<number>>();
  private readonly supportIndices = new Map<number, SupportIndex>();
  private spatialHash = new Map<string, Set<number>>();
  private pendingDetachments = new Map<number, PendingDetachment>();
  private debris: SimDebris[] = [];
  private time = 0;
  private nextDebrisId = 1;
  private spawnOrder = 0;
  private collapses = 0;
  private buildingsLeveled = 0;

  constructor(options: StructuralSystemOptions) {
    this.events = options.events;
    for (const building of options.buildings) {
      if (this.buildings.has(building.id)) continue;
      this.buildings.set(building.id, {
        def: building,
        total: Math.max(0, Math.floor(finite(building.totalChunks))),
        destroyed: 0,
        detached: 0,
        pending: new Set<number>(),
        collapseStarted: false,
        collapsedEmitted: false,
        collapsed: false,
        leveled: false,
      });
    }

    for (const input of options.chunks) {
      if (this.chunks.has(input.id)) continue;
      const def: StructuralChunkDef = {
        ...input,
        center: copyTuple(input.center),
        size: copyTuple(input.size).map((value) => Math.max(0.0001, Math.abs(value))) as Vec3Tuple,
      };
      const maxHp = Math.max(0.0001, finite(def.hp, 0.0001));
      def.hp = maxHp;
      const record: ChunkRecord = {
        def,
        box: boxFromChunk(def),
        hp: maxHp,
        maxHp,
        state: 'intact',
      };
      this.chunks.set(def.id, record);
      this.adjacency.set(def.id, new Set<number>());
      if (!this.buildings.has(def.buildingId)) {
        this.buildings.set(def.buildingId, {
          def: {
            id: def.buildingId,
            name: `BUILDING ${def.buildingId}`,
            subtitle: '',
            kind: 'enterable',
            center: [0, 0, 0],
            footprint: { width: 0, depth: 0 },
            floors: Math.max(1, def.floor + 1),
            floorHeight: 3,
            groundFloorHeight: 3,
            totalChunks: 0,
            landmark: false,
          },
          total: 0,
          destroyed: 0,
          detached: 0,
          pending: new Set<number>(),
          collapseStarted: false,
          collapsedEmitted: false,
          collapsed: false,
          leveled: false,
        });
      }
    }

    const counts = new Map<number, number>();
    for (const record of this.chunks.values()) {
      counts.set(record.def.buildingId, (counts.get(record.def.buildingId) ?? 0) + 1);
    }
    for (const [buildingId, count] of counts) {
      const building = this.buildings.get(buildingId);
      if (building) building.total = count;
    }

    this.buildSupportIndices();
    this.buildContactGraph();
    this.rebuildSpatialHash();
  }

  raycast(origin: Vec3, direction: Vec3, maxDistance: number, ignore?: Set<number>): StructuralHit | null {
    if (!Number.isFinite(maxDistance) || maxDistance <= 0) return null;
    const dir = normalize(direction, vec(0, 0, 0));
    if (length(dir) < EPSILON) return null;
    const start = copyVec(origin);
    const end = add(start, scale(dir, maxDistance));
    const query = expandBox({
      minX: Math.min(start.x, end.x),
      maxX: Math.max(start.x, end.x),
      minY: Math.min(start.y, end.y),
      maxY: Math.max(start.y, end.y),
      minZ: Math.min(start.z, end.z),
      maxZ: Math.max(start.z, end.z),
    }, 0.001);
    let nearest: { record: ChunkRecord; hit: RayIntersection } | null = null;
    for (const record of this.queryRecords(query)) {
      if (ignore?.has(record.def.id) || record.state !== 'intact') continue;
      const hit = rayBox(start, dir, record.box, maxDistance);
      if (!hit) continue;
      if (!nearest || hit.distance < nearest.hit.distance
        || (Math.abs(hit.distance - nearest.hit.distance) < EPSILON && record.def.id < nearest.record.def.id)) {
        nearest = { record, hit };
      }
    }
    if (!nearest) return null;
    const { record, hit } = nearest;
    return {
      chunkId: record.def.id,
      buildingId: record.def.buildingId,
      distance: hit.distance,
      point: add(start, scale(dir, hit.distance)),
      normal: hit.normal,
      kind: record.def.kind,
      material: record.def.material,
      hp: record.hp,
      maxHp: record.maxHp,
    };
  }

  queryAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
  ): StructuralChunkDef[] {
    const box: AABB = {
      minX: Math.min(finite(minX), finite(maxX)),
      maxX: Math.max(finite(minX), finite(maxX)),
      minY: Math.min(finite(minY), finite(maxY)),
      maxY: Math.max(finite(minY), finite(maxY)),
      minZ: Math.min(finite(minZ), finite(maxZ)),
      maxZ: Math.max(finite(minZ), finite(maxZ)),
    };
    return this.queryRecords(box)
      .filter((record) => boxesIntersect(record.box, box))
      .map((record) => record.def)
      .sort((a, b) => a.id - b.id);
  }

  getChunkDef(id: number): StructuralChunkDef | undefined {
    return this.chunks.get(id)?.def;
  }

  getChunkBox(id: number): AABB | null {
    const record = this.chunks.get(id);
    if (!record || record.state !== 'intact') return null;
    return { ...record.box };
  }

  isIntact(id: number): boolean {
    return this.chunks.get(id)?.state === 'intact';
  }

  applyDamage(
    chunkId: number,
    amount: number,
    hitPoint?: Vec3,
    source?: DamageSource,
  ): DamageResult {
    const result = EMPTY_RESULT();
    const record = this.chunks.get(chunkId);
    if (!record || record.state !== 'intact' || !Number.isFinite(amount) || amount <= 0) return result;
    const point = this.damagePoint(record, hitPoint, source);
    const normal = this.damageNormal(record, point, source);
    const events = this.damageRecords([{ record, amount, point, normal, source }], result);
    this.emitDamageEvents(events);
    const affected = new Set<number>([record.def.buildingId]);
    if (result.destroyedIds.length > 0) {
      const collapseBuildings = this.recomputeConnectivity(result.destroyedIds, point, source);
      for (const buildingId of collapseBuildings) {
        if (!result.buildingIdsCollapsed.includes(buildingId)) result.buildingIdsCollapsed.push(buildingId);
        affected.add(buildingId);
      }
      this.processDueDetachments(result);
    }
    for (const id of [...result.destroyedIds, ...result.detachedIds]) {
      const damaged = this.chunks.get(id);
      if (damaged) affected.add(damaged.def.buildingId);
    }
    this.finalizeBuildings(affected);
    return result;
  }

  applyRadialDamage(
    center: Vec3,
    radius: number,
    maxDamage: number,
    impulse = 0,
    source?: DamageSource,
  ): DamageResult {
    const result = EMPTY_RESULT();
    const blastCenter = copyVec(center);
    const safeRadius = Math.max(0, finite(radius));
    const safeDamage = Math.max(0, finite(maxDamage));
    const safeImpulse = Math.max(0, finite(impulse));
    const query = expandBox({
      minX: blastCenter.x - safeRadius,
      maxX: blastCenter.x + safeRadius,
      minY: blastCenter.y - safeRadius,
      maxY: blastCenter.y + safeRadius,
      minZ: blastCenter.z - safeRadius,
      maxZ: blastCenter.z + safeRadius,
    }, 0.001);
    const targets: { record: ChunkRecord; dist: number; point: Vec3 }[] = [];
    for (const record of this.queryRecords(query)) {
      if (record.state !== 'intact') continue;
      const point = nearestPoint(record.box, blastCenter);
      const dist = distance(point, blastCenter);
      if (dist <= safeRadius + EPSILON) targets.push({ record, dist, point });
    }
    targets.sort((a, b) => a.dist - b.dist || a.record.def.id - b.record.def.id);
    const capped = targets.slice(0, MAX_RADIAL_TARGETS);
    const damageTargets: { record: ChunkRecord; amount: number; point: Vec3; normal: Vec3; source?: DamageSource }[] = [];
    if (safeDamage > 0) {
      for (const target of capped) {
        const falloff = target.dist <= 0 ? 1 : Math.pow(Math.max(0, 1 - target.dist / safeRadius), 1.35);
        const amount = safeDamage * falloff;
        if (amount <= 0) continue;
        const outward = target.dist > EPSILON
          ? normalize(subtract(target.point, blastCenter), vec(0, 1, 0))
          : normalize(source?.direction ?? vec(0, 1, 0), vec(0, 1, 0));
        damageTargets.push({
          record: target.record,
          amount,
          point: target.point,
          normal: scale(outward, -1),
          source: { ...source, type: source?.type ?? 'explosion', point: blastCenter, direction: outward },
        });
      }
    }

    const events = this.damageRecords(damageTargets, result);
    this.emitDamageEvents(events);
    const affected = new Set<number>(damageTargets.map((target) => target.record.def.buildingId));
    if (result.destroyedIds.length > 0) {
      const collapseBuildings = this.recomputeConnectivity(result.destroyedIds, blastCenter, source);
      for (const buildingId of collapseBuildings) {
        if (!result.buildingIdsCollapsed.includes(buildingId)) result.buildingIdsCollapsed.push(buildingId);
        affected.add(buildingId);
      }
      this.processDueDetachments(result);
    }
    this.applyRadialImpulse(blastCenter, safeRadius, safeImpulse, source);
    for (const id of [...result.destroyedIds, ...result.detachedIds]) {
      const damaged = this.chunks.get(id);
      if (damaged) affected.add(damaged.def.buildingId);
    }
    this.finalizeBuildings(affected);
    return result;
  }

  update(dt: number): void {
    const clamped = Number.isFinite(dt) ? clamp(dt, 0, MAX_FRAME_DT) : 0;
    this.time += clamped;
    const affected = this.processDueDetachments(EMPTY_RESULT());
    if (affected.size > 0) this.finalizeBuildings(affected);
    this.simulateDebris(clamped);
    // Sleeping is what makes a non-leveled collapse eligible for its final
    // event. Check after integration as well as after detachment.
    const collapsing = new Set<number>();
    for (const building of this.buildings.values()) {
      if (building.collapseStarted && !building.collapsedEmitted) collapsing.add(building.def.id);
    }
    this.finalizeBuildings(collapsing);
  }

  getDebris(): DebrisBody[] {
    return this.debris;
  }

  getStats(): StructuralStats {
    const buildingDamage: Record<number, BuildingStatus> = {};
    let totalChunks = 0;
    let destroyedChunks = 0;
    let detachedChunks = 0;
    for (const building of this.buildings.values()) {
      const status = this.statusFor(building);
      buildingDamage[building.def.id] = status;
      totalChunks += status.totalChunks;
      destroyedChunks += status.destroyedChunks;
      detachedChunks += status.detachedChunks;
    }
    return {
      totalChunks,
      destroyedChunks,
      detachedChunks,
      activeDebris: this.debris.reduce((count, body) => count + (body.dead ? 0 : 1), 0),
      collapses: this.collapses,
      buildingsLeveled: this.buildingsLeveled,
      buildingDamage,
    };
  }

  getBuildingStatus(buildingId: number): BuildingStatus {
    const building = this.buildings.get(buildingId);
    return building ? this.statusFor(building) : emptyStatus(buildingId);
  }

  getAllBuildingStatuses(): BuildingStatus[] {
    return [...this.buildings.values()]
      .sort((a, b) => a.def.id - b.def.id)
      .map((building) => this.statusFor(building));
  }

  reset(): void {
    for (const record of this.chunks.values()) {
      record.state = 'intact';
      record.hp = record.maxHp;
      record.def.hp = record.maxHp;
    }
    for (const building of this.buildings.values()) {
      building.destroyed = 0;
      building.detached = 0;
      building.pending.clear();
      building.collapseStarted = false;
      building.collapsedEmitted = false;
      building.collapsed = false;
      building.leveled = false;
    }
    this.pendingDetachments.clear();
    this.debris = [];
    this.time = 0;
    this.nextDebrisId = 1;
    this.spawnOrder = 0;
    this.collapses = 0;
    this.buildingsLeveled = 0;
    this.rebuildSpatialHash();
  }

  private damagePoint(record: ChunkRecord, hitPoint: Vec3 | undefined, source: DamageSource | undefined): Vec3 {
    if (hitPoint && Number.isFinite(hitPoint.x + hitPoint.y + hitPoint.z)) return copyVec(hitPoint);
    if (source?.point && Number.isFinite(source.point.x + source.point.y + source.point.z)) return copyVec(source.point);
    return centerOf(record);
  }

  private damageNormal(record: ChunkRecord, point: Vec3, source: DamageSource | undefined): Vec3 {
    if (source?.direction && length(source.direction) > EPSILON) return scale(normalize(source.direction), -1);
    return normalAtPoint(record, point);
  }

  private damageRecords(
    targets: { record: ChunkRecord; amount: number; point: Vec3; normal: Vec3; source?: DamageSource }[],
    result: DamageResult,
  ): DamageEvent[] {
    const events: DamageEvent[] = [];
    for (const target of targets) {
      const { record } = target;
      if (record.state !== 'intact') continue;
      const oldHp = record.hp;
      const applied = Math.max(0, finite(target.amount));
      const nextHp = Math.max(0, oldHp - applied);
      record.hp = nextHp;
      record.def.hp = nextHp;
      result.totalDamage += applied;
      const point = copyVec(target.point);
      if (nextHp > 0) {
        events.push({ type: 'hit', record, point, normal: target.normal, damage: applied });
        continue;
      }

      record.state = 'destroyed';
      const building = this.buildings.get(record.def.buildingId);
      if (building) {
        building.destroyed += 1;
        building.pending.delete(record.def.id);
      }
      this.pendingDetachments.delete(record.def.id);
      result.destroyedIds.push(record.def.id);
      const source = target.source;
      const initialVelocity = source?.direction
        ? scale(normalize(source.direction), Math.min(8, (source.impulse ? length(source.impulse) : 0) * 0.15))
        : vec(0, 0.4, 0);
      if (source?.impulse) initialVelocity.x += source.impulse.x * 0.08;
      if (source?.impulse) initialVelocity.y += source.impulse.y * 0.08;
      if (source?.impulse) initialVelocity.z += source.impulse.z * 0.08;
      this.spawnDebris(record, initialVelocity);
      events.push({ type: 'destroyed', record, point, normal: target.normal, damage: applied });
    }
    if (events.length > 0) {
      this.rebuildSpatialHash();
    }
    return events;
  }

  private emitDamageEvents(events: DamageEvent[]): void {
    for (const event of events) {
      const { record } = event;
      if (event.type === 'hit') {
        this.events.emit('chunk:hit', {
          chunkId: record.def.id,
          buildingId: record.def.buildingId,
          point: event.point,
          normal: event.normal,
          damage: event.damage,
          hp: record.hp,
          maxHp: record.maxHp,
          material: record.def.material,
          kind: record.def.kind,
        });
      } else {
        this.events.emit('chunk:destroyed', {
          chunkId: record.def.id,
          buildingId: record.def.buildingId,
          point: event.point,
          kind: record.def.kind,
          material: record.def.material,
          color: record.def.color,
          size: copyTuple(record.def.size),
        });
      }
    }
  }

  private buildContactGraph(): void {
    const hash = new Map<string, Set<number>>();
    for (const record of this.chunks.values()) this.insertIntoHash(hash, record.box, record.def.id);
    const checked = new Set<string>();
    for (const record of this.chunks.values()) {
      const candidates = this.collectFromHash(hash, expandBox(record.box, CONTACT_GAP));
      for (const otherId of candidates) {
        if (otherId <= record.def.id) continue;
        const other = this.chunks.get(otherId);
        if (!other) continue;
        const key = `${record.def.id}:${otherId}`;
        if (checked.has(key)) continue;
        checked.add(key);
        if (!canConnect(record, other)) continue;
        this.adjacency.get(record.def.id)?.add(otherId);
        this.adjacency.get(otherId)?.add(record.def.id);
      }
    }
  }

  private rebuildSpatialHash(): void {
    this.spatialHash = new Map<string, Set<number>>();
    for (const record of this.chunks.values()) {
      if (record.state === 'intact') this.insertIntoHash(this.spatialHash, record.box, record.def.id);
    }
  }

  private insertIntoHash(hash: Map<string, Set<number>>, box: AABB, id: number): void {
    const minCellX = Math.floor(box.minX / HASH_CELL_SIZE);
    const maxCellX = Math.floor(box.maxX / HASH_CELL_SIZE);
    const minCellY = Math.floor(box.minY / HASH_CELL_SIZE);
    const maxCellY = Math.floor(box.maxY / HASH_CELL_SIZE);
    const minCellZ = Math.floor(box.minZ / HASH_CELL_SIZE);
    const maxCellZ = Math.floor(box.maxZ / HASH_CELL_SIZE);
    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let y = minCellY; y <= maxCellY; y += 1) {
        for (let z = minCellZ; z <= maxCellZ; z += 1) {
          const key = `${x},${y},${z}`;
          let bucket = hash.get(key);
          if (!bucket) {
            bucket = new Set<number>();
            hash.set(key, bucket);
          }
          bucket.add(id);
        }
      }
    }
  }

  private collectFromHash(hash: Map<string, Set<number>>, box: AABB): Set<number> {
    const result = new Set<number>();
    const minCellX = Math.floor(box.minX / HASH_CELL_SIZE);
    const maxCellX = Math.floor(box.maxX / HASH_CELL_SIZE);
    const minCellY = Math.floor(box.minY / HASH_CELL_SIZE);
    const maxCellY = Math.floor(box.maxY / HASH_CELL_SIZE);
    const minCellZ = Math.floor(box.minZ / HASH_CELL_SIZE);
    const maxCellZ = Math.floor(box.maxZ / HASH_CELL_SIZE);
    for (let x = minCellX; x <= maxCellX; x += 1) {
      for (let y = minCellY; y <= maxCellY; y += 1) {
        for (let z = minCellZ; z <= maxCellZ; z += 1) {
          const bucket = hash.get(`${x},${y},${z}`);
          if (bucket) for (const id of bucket) result.add(id);
        }
      }
    }
    return result;
  }

  private queryRecords(box: AABB): ChunkRecord[] {
    const result: ChunkRecord[] = [];
    const seen = new Set<number>();
    for (const id of this.collectFromHash(this.spatialHash, box)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const record = this.chunks.get(id);
      if (record?.state === 'intact') result.push(record);
    }
    return result;
  }

  private buildSupportIndices(): void {
    const columnsByBuilding = new Map<number, ChunkRecord[]>();
    for (const record of this.chunks.values()) {
      if (record.def.kind !== 'column') continue;
      const columns = columnsByBuilding.get(record.def.buildingId) ?? [];
      columns.push(record);
      columnsByBuilding.set(record.def.buildingId, columns);
    }
    for (const [buildingId, columns] of columnsByBuilding) {
      columns.sort((a, b) => a.def.floor - b.def.floor || a.def.id - b.def.id);
      const stacks = new Map<string, Map<number, ChunkRecord>>();
      const xs: number[] = [];
      const zs: number[] = [];
      let maxFloor = 0;
      for (const column of columns) {
        const x = column.def.center[0];
        const z = column.def.center[2];
        const key = supportKey(x, z);
        let stack = stacks.get(key);
        if (!stack) {
          stack = new Map<number, ChunkRecord>();
          stacks.set(key, stack);
        }
        stack.set(column.def.floor, column);
        xs.push(x);
        zs.push(z);
        maxFloor = Math.max(maxFloor, column.def.floor);
      }
      this.supportIndices.set(buildingId, {
        columns,
        stacks,
        xLines: uniqueSorted(xs),
        zLines: uniqueSorted(zs),
        maxFloor,
      });
    }
  }

  private computeSupportGroups(breachIds: number[]): SupportGroup[] {
    const groups: SupportGroup[] = [];
    const affectedBuildings = new Set<number>();
    for (const id of breachIds) {
      const record = this.chunks.get(id);
      if (record) affectedBuildings.add(record.def.buildingId);
    }

    for (const buildingId of affectedBuildings) {
      const index = this.supportIndices.get(buildingId);
      if (!index) continue;
      const buildingRecords = [...this.chunks.values()]
        .filter((record) => record.def.buildingId === buildingId);
      const anchored = new Set<number>();
      const anchorQueue: ChunkRecord[] = [];
      for (const record of buildingRecords) {
        if (record.state === 'intact' && record.def.groundAnchored) {
          anchored.add(record.def.id);
          anchorQueue.push(record);
        }
      }
      for (let cursor = 0; cursor < anchorQueue.length; cursor += 1) {
        const current = anchorQueue[cursor];
        for (const neighborId of this.adjacency.get(current.def.id) ?? []) {
          if (anchored.has(neighborId)) continue;
          const neighbor = this.chunks.get(neighborId);
          if (neighbor?.state !== 'intact' || neighbor.def.buildingId !== buildingId) continue;
          anchored.add(neighborId);
          anchorQueue.push(neighbor);
        }
      }

      const failedColumns = new Set<number>();
      const failureOrigins = new Map<number, number>();
      for (const column of index.columns) {
        if (column.state !== 'intact' || this.pendingDetachments.has(column.def.id)) {
          failedColumns.add(column.def.id);
          failureOrigins.set(column.def.id, column.def.floor);
        }
      }
      const columnUnsupported = (column: ChunkRecord): boolean =>
        failedColumns.has(column.def.id) || !anchored.has(column.def.id);
      for (const column of index.columns) {
        if (column.def.floor <= 0 || failedColumns.has(column.def.id)) continue;
        const below = index.stacks.get(supportKey(column.def.center[0], column.def.center[2]))
          ?.get(column.def.floor - 1);
        if (below && !columnUnsupported(below)) continue;
        failedColumns.add(column.def.id);
        failureOrigins.set(column.def.id, below
          ? failureOrigins.get(below.def.id) ?? below.def.floor
          : Math.max(0, column.def.floor - 1));
      }

      // A bay fails above the first floor where at least two of its corner
      // columns have failed. This is the local load-path rule that prevents a
      // continuous slab plate from rescuing an already failed bay.
      for (let xIndex = 0; xIndex < index.xLines.length - 1; xIndex += 1) {
        for (let zIndex = 0; zIndex < index.zLines.length - 1; zIndex += 1) {
          const minX = index.xLines[xIndex];
          const maxX = index.xLines[xIndex + 1];
          const minZ = index.zLines[zIndex];
          const maxZ = index.zLines[zIndex + 1];
          let failedLevel = -1;
          for (let level = 0; level < index.maxFloor; level += 1) {
            let failedCorners = 0;
            for (const x of [minX, maxX]) {
              for (const z of [minZ, maxZ]) {
                const column = index.stacks.get(supportKey(x, z))?.get(level);
                if (column && failedColumns.has(column.def.id)) failedCorners += 1;
              }
            }
            if (failedCorners >= 2) {
              failedLevel = level;
              break;
            }
          }
          if (failedLevel < 0) continue;
          const records = buildingRecords.filter((record) =>
            record.state === 'intact' && !record.def.groundAnchored
            && record.def.floor >= failedLevel + 1
            && overlapsXZ(record.box, minX, maxX, minZ, maxZ, 0.31));
          if (records.length > 0) {
            groups.push({ buildingId, records, originFloor: failedLevel, support: true });
          }
        }
      }

      // Column stacks are directional: an intact lateral connection cannot
      // rescue an upper segment whose supporting segment below has failed.
      for (const stack of index.stacks.values()) {
        const records = [...stack.values()]
          .filter((column) => column.state === 'intact' && failedColumns.has(column.def.id))
          .sort((a, b) => a.def.floor - b.def.floor);
        if (records.length === 0) continue;
        groups.push({
          buildingId,
          records,
          originFloor: Math.min(...records.map((record) => failureOrigins.get(record.def.id) ?? record.def.floor)),
          support: true,
        });
      }

      // Direct bearing is a fallback for unsupported slabs/roofs. If normal
      // graph connectivity still anchors the piece, leave it alone; bay
      // failures above deliberately override that lateral redundancy.
      for (const record of buildingRecords) {
        if (record.state !== 'intact' || record.def.groundAnchored || anchored.has(record.def.id)) continue;
        if (record.def.kind !== 'slab' && record.def.kind !== 'roof') continue;
        const bearers = index.columns.filter((column) =>
          (Math.abs(column.box.maxY - record.box.minY) <= CONTACT_GAP
            || Math.abs(column.box.maxY - record.box.maxY) <= CONTACT_GAP)
          && bearingXZ(column.box, record.box));
        if (bearers.length === 0 || !bearers.every(columnUnsupported)) continue;
        groups.push({
          buildingId,
          records: [record],
          originFloor: Math.min(...bearers.map((column) => failureOrigins.get(column.def.id) ?? column.def.floor)),
          support: true,
        });
      }

      for (const record of buildingRecords) {
        if (record.state !== 'intact' || record.def.groundAnchored || anchored.has(record.def.id)) continue;
        if (!isSkin(record.def.kind) || record.def.kind === 'roof') continue;
        const bearers = index.columns.filter((column) =>
          column.def.floor === record.def.floor && bearingXZ(column.box, record.box));
        if (bearers.length === 0 || !bearers.every(columnUnsupported)) continue;
        groups.push({
          buildingId,
          records: [record],
          originFloor: Math.min(...bearers.map((column) => failureOrigins.get(column.def.id) ?? column.def.floor)),
          support: true,
        });
      }
    }
    return groups;
  }

  private recomputeConnectivity(
    breachIds: number[],
    breachPoint: Vec3,
    source?: DamageSource,
  ): Set<number> {
    const distances = this.graphDistances(breachIds);
    const visited = new Set<number>();
    const resultBuildings = new Set<number>();
    const collapseCandidates = new Map<number, Set<number>>();
    const starts: ChunkRecord[] = [];
    const startIds = new Set<number>();

    const scheduleGroup = (group: SupportGroup): void => {
      const building = this.buildings.get(group.buildingId);
      for (const record of group.records) {
        if (record.state !== 'intact') continue;
        const graphDistance = distances.get(record.def.id) ?? Number.POSITIVE_INFINITY;
        const delay = group.support
          ? Math.min(
            DESTRUCTION.maxCollapseDelay,
            Math.max(0, record.def.floor - group.originFloor) * DESTRUCTION.collapseHopDelay,
          )
          : Math.min(
            DESTRUCTION.maxCollapseDelay,
            Number.isFinite(graphDistance) ? graphDistance * DESTRUCTION.collapseHopDelay : 0,
          );
        const existing = this.pendingDetachments.get(record.def.id);
        const due = this.time + delay;
        if (!existing || due < existing.due) {
          this.pendingDetachments.set(record.def.id, {
            chunkId: record.def.id,
            due,
            point: copyVec(breachPoint),
            direction: source?.direction,
            impulse: source?.impulse,
          });
        }
        building?.pending.add(record.def.id);
      }
      if (!structurallySignificant(group.records, building?.total)) return;
      let candidates = collapseCandidates.get(group.buildingId);
      if (!candidates) {
        candidates = new Set<number>();
        collapseCandidates.set(group.buildingId, candidates);
      }
      for (const record of group.records) candidates.add(record.def.id);
    };

    // Support failures are local to buildings containing the breach. Small
    // facade/trim groups still detach, but only significant groups become
    // building-collapse candidates.
    for (const group of this.computeSupportGroups(breachIds)) scheduleGroup(group);

    // Only components touching a removed chunk can have lost support. In
    // particular, do not sweep unrelated pre-existing unanchored pieces in
    // other buildings (roofs/trim may be deliberately disconnected).
    for (const breachId of breachIds) {
      for (const neighborId of this.adjacency.get(breachId) ?? []) {
        if (startIds.has(neighborId)) continue;
        const neighbor = this.chunks.get(neighborId);
        if (neighbor?.state !== 'intact') continue;
        startIds.add(neighborId);
        starts.push(neighbor);
      }
    }

    for (const start of starts) {
      if (start.state !== 'intact' || visited.has(start.def.id)) continue;
      const component: ChunkRecord[] = [];
      const queue: ChunkRecord[] = [start];
      visited.add(start.def.id);
      let anchored = false;
      for (let index = 0; index < queue.length; index += 1) {
        const record = queue[index];
        component.push(record);
        if (record.def.groundAnchored) anchored = true;
        for (const neighborId of this.adjacency.get(record.def.id) ?? []) {
          if (visited.has(neighborId)) continue;
          const neighbor = this.chunks.get(neighborId);
          if (neighbor?.state !== 'intact') continue;
          visited.add(neighborId);
          queue.push(neighbor);
        }
      }
      if (anchored) continue;
      scheduleGroup({
        buildingId: start.def.buildingId,
        records: component,
        originFloor: 0,
        support: false,
      });
    }

    for (const [buildingId, candidates] of collapseCandidates) {
      const building = this.buildings.get(buildingId);
      if (!building) continue;
      resultBuildings.add(buildingId);
      if (building.collapseStarted) continue;
      building.collapseStarted = true;
      this.collapses += 1;
      this.events.emit('building:collapseStart', {
        buildingId,
        name: building.def.name,
        chunkCount: candidates.size,
        chaosValue: SCORE.collapseBonus + (building.def.landmark ? SCORE.landmarkBonus : 0),
      });
    }
    return resultBuildings;
  }

  private graphDistances(breachIds: number[]): Map<number, number> {
    const distances = new Map<number, number>();
    const queue: number[] = [];
    for (const id of breachIds) {
      if (!this.chunks.has(id) || distances.has(id)) continue;
      distances.set(id, 0);
      queue.push(id);
    }
    for (let index = 0; index < queue.length; index += 1) {
      const id = queue[index];
      const nextDistance = (distances.get(id) ?? 0) + 1;
      for (const neighbor of this.adjacency.get(id) ?? []) {
        if (distances.has(neighbor)) continue;
        distances.set(neighbor, nextDistance);
        queue.push(neighbor);
      }
    }
    return distances;
  }

  private processDueDetachments(result: DamageResult): Set<number> {
    const affected = new Set<number>();
    const due: PendingDetachment[] = [];
    for (const pending of this.pendingDetachments.values()) {
      if (pending.due <= this.time + EPSILON) due.push(pending);
    }
    due.sort((a, b) => a.due - b.due || a.chunkId - b.chunkId);
    let count = 0;
    for (const pending of due) {
      if (count >= DESTRUCTION.maxDetachPerEvent) break;
      const record = this.chunks.get(pending.chunkId);
      if (!record || record.state !== 'intact') {
        this.pendingDetachments.delete(pending.chunkId);
        continue;
      }
      const building = this.buildings.get(record.def.buildingId);
      record.state = 'detached';
      this.pendingDetachments.delete(record.def.id);
      building?.pending.delete(record.def.id);
      if (building) building.detached += 1;
      result.detachedIds.push(record.def.id);
      affected.add(record.def.buildingId);
      const outward = normalize(subtract(centerOf(record), pending.point), vec(0, 1, 0));
      const spinSeed = record.def.id * 0.37;
      const velocity = vec(
        outward.x * 2.2 + Math.sin(spinSeed) * 0.35,
        -1.4 + Math.cos(spinSeed) * 0.2,
        outward.z * 2.2 + Math.cos(spinSeed * 1.7) * 0.35,
      );
      if (pending.direction) {
        velocity.x += pending.direction.x * 0.5;
        velocity.y += pending.direction.y * 0.5;
        velocity.z += pending.direction.z * 0.5;
      }
      if (pending.impulse) {
        velocity.x += pending.impulse.x * 0.08;
        velocity.y += pending.impulse.y * 0.08;
        velocity.z += pending.impulse.z * 0.08;
      }
      this.spawnDebris(record, velocity, vec(
        Math.sin(spinSeed) * 2.5,
        Math.cos(spinSeed * 1.3) * 2.5,
        Math.sin(spinSeed * 0.7) * 2.5,
      ));
      this.events.emit('chunk:detached', {
        chunkId: record.def.id,
        buildingId: record.def.buildingId,
        kind: record.def.kind,
      });
      count += 1;
    }
    if (count > 0) this.rebuildSpatialHash();
    return affected;
  }

  private finalizeBuildings(buildingIds: Set<number>): void {
    for (const buildingId of buildingIds) {
      const building = this.buildings.get(buildingId);
      if (!building || building.collapsedEmitted) continue;
      const status = this.statusFor(building);
      if (status.damage >= DESTRUCTION.leveledThreshold) {
        building.leveled = true;
        building.collapsed = true;
        building.collapsedEmitted = true;
        this.buildingsLeveled += 1;
        this.emitCollapsed(building, true);
        continue;
      }
      if (!building.collapseStarted || building.pending.size > 0) continue;
      if (this.hasUnsettledDebris(buildingId)) continue;
      building.collapsed = true;
      building.collapsedEmitted = true;
      this.emitCollapsed(building, false);
    }
  }

  private emitCollapsed(building: BuildingRecord, leveled: boolean): void {
    this.events.emit('building:collapsed', {
      buildingId: building.def.id,
      name: building.def.name,
      chunkCount: building.destroyed + building.detached,
      chaosValue: SCORE.collapseBonus + (building.def.landmark ? SCORE.landmarkBonus : 0),
      leveled,
    });
  }

  private hasUnsettledDebris(buildingId: number): boolean {
    return this.debris.some((body) => body.buildingId === buildingId && !body.dead && !body.sleeping);
  }

  private statusFor(building: BuildingRecord): BuildingStatus {
    const total = Math.max(0, building.total);
    const destroyed = Math.min(total, building.destroyed);
    const detached = Math.min(Math.max(0, total - destroyed), building.detached);
    const remaining = Math.max(0, total - destroyed - detached);
    const damage = total > 0 ? clamp((destroyed + detached) / total, 0, 1) : 0;
    return {
      buildingId: building.def.id,
      name: building.def.name,
      totalChunks: total,
      destroyedChunks: destroyed,
      detachedChunks: detached,
      remainingChunks: remaining,
      damage,
      collapsing: building.collapseStarted && !building.collapsed,
      collapsed: building.collapsed,
      leveled: building.leveled || damage >= DESTRUCTION.leveledThreshold,
    };
  }

  private spawnDebris(record: ChunkRecord, velocity: Vec3, angularVelocity = vec(0, 0, 0)): void {
    const maxDebris = Math.max(0, Math.floor(DESTRUCTION.maxDebris));
    if (maxDebris === 0) return;
    if (this.debris.length >= maxDebris) this.recycleDebris();
    const [sx, sy, sz] = record.def.size;
    const body: SimDebris = {
      id: this.nextDebrisId++,
      chunkId: record.def.id,
      buildingId: record.def.buildingId,
      position: centerOf(record),
      quaternion: [0, 0, 0, 1],
      velocity: copyVec(velocity),
      angularVelocity: copyVec(angularVelocity),
      halfExtents: [Math.abs(sx) * 0.5, Math.abs(sy) * 0.5, Math.abs(sz) * 0.5],
      color: record.def.color,
      material: record.def.material,
      kind: record.def.kind,
      age: 0,
      sleeping: false,
      dead: false,
      mass: Math.max(1, finite(record.def.mass, 1)),
      sleepTimer: 0,
      sleepElapsed: 0,
      grounded: false,
      spawnOrder: this.spawnOrder++,
    };
    this.sanitizeBody(body);
    this.debris.push(body);
  }

  private recycleDebris(): void {
    if (this.debris.length === 0) return;
    let index = -1;
    let oldest = Number.POSITIVE_INFINITY;
    for (let candidate = 0; candidate < this.debris.length; candidate += 1) {
      const body = this.debris[candidate];
      if ((!body.dead && !body.sleeping) || body.spawnOrder >= oldest) continue;
      index = candidate;
      oldest = body.spawnOrder;
    }
    if (index < 0) index = 0;
    this.debris[index].dead = true;
    this.debris.splice(index, 1);
  }

  private applyRadialImpulse(center: Vec3, radius: number, impulse: number, source?: DamageSource): void {
    if (impulse <= 0 || radius <= 0) return;
    for (const body of this.debris) {
      if (body.dead || body.sleeping) continue;
      const dist = distance(body.position, center);
      if (dist > radius) continue;
      const falloff = dist <= 0 ? 1 : Math.pow(Math.max(0, 1 - dist / radius), 1.35);
      const direction = dist > EPSILON
        ? normalize(subtract(body.position, center), vec(0, 1, 0))
        : normalize(source?.direction ?? vec(0, 1, 0), vec(0, 1, 0));
      const massScale = Math.sqrt(Math.max(1, body.mass) / 100);
      body.velocity = add(body.velocity, scale(direction, impulse * falloff * 0.35 / massScale));
      body.sleeping = false;
      body.sleepTimer = 0;
      this.sanitizeBody(body);
    }
  }

  private simulateDebris(dt: number): void {
    if (dt <= 0 || this.debris.length === 0) {
      return;
    }
    const steps = Math.max(1, Math.min(MAX_SUBSTEPS, Math.ceil(dt / FIXED_STEP)));
    const step = dt / steps;
    for (let index = 0; index < steps; index += 1) {
      for (const body of this.debris) {
        if (body.dead) continue;
        body.age += step;
        if (body.sleeping) {
          body.sleepElapsed += step;
          if (body.sleepElapsed >= DESTRUCTION.debrisLifetime) this.killBody(body);
          continue;
        }
        this.integrateBody(body, step);
      }
    }
  }

  private integrateBody(body: SimDebris, dt: number): void {
    body.velocity.y -= GRAVITY * dt;
    const maxSpeed = 60;
    const speed = length(body.velocity);
    if (speed > maxSpeed) body.velocity = scale(body.velocity, maxSpeed / speed);
    body.position = add(body.position, scale(body.velocity, dt));
    body.quaternion = quaternionFromAngularVelocity(body.quaternion, body.angularVelocity, dt);
    body.grounded = false;

    this.collideWithIntact(body);
    this.collideWithGround(body, dt);

    const linearSpeed = length(body.velocity);
    const angularSpeed = length(body.angularVelocity);
    if (body.grounded && linearSpeed < DESTRUCTION.sleepSpeed && angularSpeed < 0.65) {
      body.sleepTimer += dt;
      if (body.sleepTimer >= DESTRUCTION.sleepDelay) {
        body.sleeping = true;
        body.velocity = vec(0, 0, 0);
        body.angularVelocity = vec(0, 0, 0);
        body.sleepElapsed = 0;
      }
    } else {
      body.sleepTimer = 0;
    }
    this.sanitizeBody(body);
  }

  private collideWithGround(body: SimDebris, dt: number): void {
    const support = supportHeight(body);
    const lowest = body.position.y - support;
    if (lowest <= 0.025) {
      if (lowest < 0) body.position.y -= lowest;
      body.grounded = true;
      if (body.velocity.y < 0) {
        body.velocity.y = Math.abs(body.velocity.y) < 0.65 ? 0 : -body.velocity.y * GROUND_RESTITUTION;
      }
      const friction = Math.exp(-8 * dt);
      body.velocity.x *= friction;
      body.velocity.z *= friction;
      body.angularVelocity.x *= Math.exp(-5 * dt);
      body.angularVelocity.y *= Math.exp(-5 * dt);
      body.angularVelocity.z *= Math.exp(-5 * dt);
    }
  }

  private collideWithIntact(body: SimDebris): void {
    const [hx, hy, hz] = body.halfExtents;
    const radius = Math.max(0.05, Math.min(hx, hy, hz));
    let candidates = this.queryRecords(expandBox({
      minX: body.position.x - radius,
      maxX: body.position.x + radius,
      minY: body.position.y - radius,
      maxY: body.position.y + radius,
      minZ: body.position.z - radius,
      maxZ: body.position.z + radius,
    }, 0.02));
    for (const record of candidates) {
      if (record.state !== 'intact') continue;
      const box = record.box;
      const p = body.position;
      const nearest = nearestPoint(box, p);
      const delta = subtract(p, nearest);
      const dist = length(delta);
      let normal: Vec3;
      let penetration: number;
      if (dist > EPSILON) {
        if (dist >= radius) continue;
        normal = scale(delta, 1 / dist);
        penetration = radius - dist;
      } else {
        // Center is inside the AABB: choose its closest face and push out.
        const faces: { axis: Axis; sign: number; d: number }[] = [
          { axis: 0, sign: -1, d: p.x - box.minX },
          { axis: 0, sign: 1, d: box.maxX - p.x },
          { axis: 1, sign: -1, d: p.y - box.minY },
          { axis: 1, sign: 1, d: box.maxY - p.y },
          { axis: 2, sign: -1, d: p.z - box.minZ },
          { axis: 2, sign: 1, d: box.maxZ - p.z },
        ];
        faces.sort((a, b) => a.d - b.d);
        const face = faces[0];
        normal = axisVector(face.axis, face.sign);
        penetration = radius + Math.max(0, face.d) + 0.001;
      }
      body.position = add(body.position, scale(normal, penetration));
      const normalVelocity = dot(body.velocity, normal);
      if (normalVelocity < 0) {
        body.velocity = add(body.velocity, scale(normal, -normalVelocity * (1 + GROUND_RESTITUTION)));
        const tangent = subtract(body.velocity, scale(normal, dot(body.velocity, normal)));
        body.velocity = add(scale(normal, dot(body.velocity, normal)), scale(tangent, 0.82));
      }
      if (normal.y > 0.5) body.grounded = true;
    }
  }

  private sanitizeBody(body: SimDebris): void {
    if (!Number.isFinite(body.position.x + body.position.y + body.position.z)
      || !Number.isFinite(body.velocity.x + body.velocity.y + body.velocity.z)
      || !Number.isFinite(body.angularVelocity.x + body.angularVelocity.y + body.angularVelocity.z)
      || body.quaternion.some((value) => !Number.isFinite(value))) {
      this.killBody(body);
      return;
    }
    body.position = copyVec(body.position);
    body.velocity = copyVec(body.velocity);
    body.angularVelocity = copyVec(body.angularVelocity);
    body.halfExtents = body.halfExtents.map((value) => Math.max(0.0001, Math.abs(finite(value, 0.0001)))) as Vec3Tuple;
    const qLength = Math.hypot(...body.quaternion);
    if (qLength < EPSILON) body.quaternion = [0, 0, 0, 1];
    else body.quaternion = body.quaternion.map((value) => value / qLength) as QuatTuple;
  }

  private killBody(body: SimDebris): void {
    body.dead = true;
    body.sleeping = true;
    body.velocity = vec(0, 0, 0);
    body.angularVelocity = vec(0, 0, 0);
  }
}

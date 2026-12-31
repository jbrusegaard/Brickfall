/**
 * BRICKFALL — shared type contracts.
 * Lead-owned. Do not edit in feature workstreams; request additions via the lead.
 */

export type Vec3 = { x: number; y: number; z: number };
export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export interface AABB {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export type MaterialKind = 'concrete' | 'brick' | 'steel' | 'glass' | 'wood' | 'stone' | 'plastic';
export type StructuralKind = 'column' | 'slab' | 'wall' | 'facade' | 'roof' | 'trim';
export type BuildingKind = 'landmark' | 'tower' | 'enterable' | 'shop' | 'garage';
export type BuildingStyleId =
  | 'meridian'
  | 'brick'
  | 'industrial'
  | 'arcade'
  | 'tower'
  | 'glass'
  | 'diner'
  | 'bank'
  | 'apartment'
  | 'laundromat'
  | 'garage'
  | 'market'
  | 'radio';
export type EntranceSide = 'north' | 'south' | 'east' | 'west';
export type QualityLevel = 'low' | 'high';

/* ------------------------------------------------------------------ */
/* City + buildings                                                    */
/* ------------------------------------------------------------------ */

export interface BuildingPalette {
  /** Main masonry / cladding color. */
  facade: number;
  /** Brand / structural accent color. */
  accent: number;
  /** Light trim, cornices, window frames. */
  trim: number;
  /** Ground floor / plinth color. */
  base: number;
  /** Awnings, shutters, signs. */
  awning: number;
  /** Lit window glass color. */
  window: number;
  /** Neon sign glow color. */
  neon: number;
}

export interface BuildingPlan {
  id: number;
  name: string;
  subtitle: string;
  kind: BuildingKind;
  /** World-space [x, z] of the footprint center. Ground is y = 0. */
  center: [number, number];
  footprint: { width: number; depth: number };
  floors: number;
  groundFloorHeight: number;
  floorHeight: number;
  style: BuildingStyleId;
  palette: BuildingPalette;
  entranceSide: EntranceSide;
  seed: number;
  landmark?: boolean;
  roofSign?: string;
}

export interface StructuralChunkDef {
  /** Globally unique id assigned by the buildings module. */
  id: number;
  buildingId: number;
  kind: StructuralKind;
  /** World-space center. Axis-aligned. */
  center: Vec3Tuple;
  /** Full extents along x, y, z. */
  size: Vec3Tuple;
  material: MaterialKind;
  hp: number;
  /** Kilograms-ish; used for collapse debris and load feel. */
  mass: number;
  /** Base tint (hex). Per-instance variation is applied by the renderer. */
  color: number;
  /** True for structural members that anchor to the ground (e.g. ground-floor columns/foundations). */
  groundAnchored: boolean;
  /** 0 = ground floor, 1 = first upper floor, ... */
  floor: number;
}

export interface BuildingDef {
  id: number;
  name: string;
  subtitle: string;
  kind: BuildingKind;
  /** World-space center at ground level. */
  center: Vec3Tuple;
  footprint: { width: number; depth: number };
  floors: number;
  floorHeight: number;
  groundFloorHeight: number;
  totalChunks: number;
  landmark: boolean;
}

export interface GlassPaneDef {
  id: number;
  buildingId: number;
  /** Chunk whose destruction also removes this pane. */
  hostChunkId: number;
  center: Vec3Tuple;
  /** Full width/height in meters. */
  width: number;
  height: number;
  facing: 'north' | 'south' | 'east' | 'west';
  color: number;
  shattered?: boolean;
}

/**
 * A ramp that lets the on-foot player climb between floors.
 * Height at a point is interpolated from y0 to y1 along `axis`.
 * If dir = 1, y0 is at the min edge and y1 at the max edge; dir = -1 reverses that.
 */
export interface WalkSurface {
  id: number;
  buildingId: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  y0: number;
  y1: number;
  axis: 'x' | 'z';
  dir: 1 | -1;
}

export interface GlassHit {
  paneId: number;
  distance: number;
  point: Vec3;
  normal: Vec3;
}

export type CarKind = 'sedan' | 'muscle' | 'taxi' | 'van' | 'hatch';

export interface SpawnPoint {
  position: Vec3Tuple;
  /** Radians. 0 faces -Z (north). */
  yaw: number;
}

export interface ParkedCarSpot {
  position: Vec3Tuple;
  /** Radians. Forward = (sin(heading), 0, cos(heading)). */
  heading: number;
  kind?: CarKind;
  color?: number;
}

export interface CityData {
  playerSpawn: SpawnPoint;
  parkedCarSpots: ParkedCarSpot[];
  /** Closed loops of waypoints (x, z, y=0) along traffic lanes. */
  trafficRoutes: Vec3[][];
  /** Closed loops of waypoints (x, z, y=0) along sidewalks for pedestrians. */
  sidewalkPaths: Vec3[][];
  mapBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  landmarkBuildingId: number;
}

/* ------------------------------------------------------------------ */
/* Weapons + player                                                    */
/* ------------------------------------------------------------------ */

export type WeaponId = 'sidearm' | 'rifle' | 'rocket';
export type WeaponProjectile = 'hitscan' | 'rocket';

export interface WeaponDef {
  id: WeaponId;
  slot: 1 | 2 | 3;
  name: string;
  shortName: string;
  tagline: string;
  /** Damage against NPCs / soft targets. */
  damage: number;
  /** Damage against structural chunks on a direct hit. */
  structureDamage: number;
  /** Direct damage against vehicles on a bullet hit. */
  vehicleDamage: number;
  /** Shots per second. */
  fireRate: number;
  auto: boolean;
  magazine: number;
  reserveMax: number;
  reloadTime: number;
  /** Hip-fire cone half-angle in radians. */
  spread: number;
  /** Aimed cone half-angle in radians. */
  aimSpread: number;
  range: number;
  projectile: WeaponProjectile;
  rocketSpeed?: number;
  rocketGravity?: number;
  explosionRadius?: number;
  explosionDamage?: number;
  explosionImpulse?: number;
  recoil: number;
  shake: number;
  tracerColor: number;
}

export interface WeaponHudState {
  id: WeaponId;
  name: string;
  shortName: string;
  slot: number;
  ammo: number;
  reserve: number;
  magazine: number;
  reloading: boolean;
  reloadProgress: number;
}

export interface PlayerPrompt {
  key: string;
  text: string;
}

export interface PlayerSnapshot {
  position: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  dead: boolean;
  mode: 'foot' | 'vehicle';
  vehicleId: number | null;
  weapons: WeaponHudState[];
  activeWeapon: WeaponId;
  reloading: boolean;
  reloadProgress: number;
  aiming: boolean;
  spread: number;
  insideBuildingId: number | null;
  insideBuildingName: string | null;
  prompt: PlayerPrompt | null;
  pointerLocked: boolean;
  sprinting: boolean;
  canFire: boolean;
}

/* ------------------------------------------------------------------ */
/* Vehicles                                                            */
/* ------------------------------------------------------------------ */

export interface VehicleInput {
  /** -1 (brake/reverse) .. 1 (full throttle). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  handbrake: boolean;
}

export interface VehiclePose {
  position: Vec3;
  quaternion: QuatTuple;
  /** Yaw around +Y in radians. Forward = (sin(heading), 0, cos(heading)). */
  heading: number;
  velocity: Vec3;
  speed: number;
  forwardSpeed: number;
}

export interface VehicleHudState {
  vehicleId: number;
  name: string;
  speedKmh: number;
  gear: number;
  rpm: number;
  hp: number;
  maxHp: number;
  skidding: boolean;
}

export interface VehicleRayHit {
  vehicleId: number;
  distance: number;
  point: Vec3;
  normal: Vec3;
}

export interface VehicleAudioState {
  active: boolean;
  rpm: number;
  load: number;
  speed: number;
  skid: number;
  /** 'muscle' | 'sedan' | 'taxi' | 'van' | 'hatch' */
  kind: CarKind;
}

export interface VehiclePoseInfo {
  id: number;
  position: Vec3;
  velocity: Vec3;
  speed: number;
  halfLength: number;
  halfWidth: number;
  height: number;
}

export interface NpcRayHit {
  npcId: number;
  distance: number;
  point: Vec3;
  kind: 'pedestrian' | 'driver';
}

/* ------------------------------------------------------------------ */
/* Structural physics                                                  */
/* ------------------------------------------------------------------ */

export interface DebrisBody {
  id: number;
  chunkId: number;
  buildingId: number;
  position: Vec3;
  quaternion: QuatTuple;
  velocity: Vec3;
  angularVelocity: Vec3;
  halfExtents: Vec3Tuple;
  color: number;
  material: MaterialKind;
  kind: StructuralKind;
  age: number;
  sleeping: boolean;
  dead: boolean;
}

export interface StructuralHit {
  chunkId: number;
  buildingId: number;
  distance: number;
  point: Vec3;
  normal: Vec3;
  kind: StructuralKind;
  material: MaterialKind;
  hp: number;
  maxHp: number;
}

export interface DamageSource {
  type: 'bullet' | 'rocket' | 'vehicle' | 'explosion' | 'debris' | 'debug';
  id?: number;
  point?: Vec3;
  direction?: Vec3;
  impulse?: Vec3;
}

export interface DamageResult {
  destroyedIds: number[];
  detachedIds: number[];
  buildingIdsCollapsed: number[];
  totalDamage: number;
}

export interface BuildingStatus {
  buildingId: number;
  name: string;
  totalChunks: number;
  destroyedChunks: number;
  detachedChunks: number;
  remainingChunks: number;
  /** 0..1 — fraction of structure destroyed or collapsed. */
  damage: number;
  collapsing: boolean;
  collapsed: boolean;
  leveled: boolean;
}

export interface StructuralStats {
  totalChunks: number;
  destroyedChunks: number;
  detachedChunks: number;
  activeDebris: number;
  collapses: number;
  buildingsLeveled: number;
  buildingDamage: Record<number, BuildingStatus>;
}

/* ------------------------------------------------------------------ */
/* HUD / UI contract                                                   */
/* ------------------------------------------------------------------ */

export type GameScreen = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

export interface MinimapEntity {
  id: number;
  kind: 'player' | 'vehicle' | 'traffic' | 'npc' | 'objective';
  x: number;
  z: number;
  heading?: number;
  color?: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  detail?: string;
  tone: 'info' | 'danger' | 'success' | 'chaos';
  /** Seconds remaining. */
  ttl: number;
  /** Seconds since spawn. */
  age?: number;
}

export interface ObjectiveState {
  id: string;
  title: string;
  description: string;
  progress: number;
  target: number;
  completed: boolean;
  hint?: string;
  reward?: number;
}

export interface HudSnapshot {
  screen: GameScreen;
  paused: boolean;
  pointerLocked: boolean;
  hp: number;
  maxHp: number;
  weapon: WeaponHudState;
  weapons: WeaponHudState[];
  vehicle: VehicleHudState | null;
  inVehicle: boolean;
  insideBuildingId: number | null;
  insideBuildingName: string | null;
  chaos: number;
  combo: number;
  comboMultiplier: number;
  heat: number;
  collapseCount: number;
  chunksDestroyed: number;
  chunksTotal: number;
  objective: ObjectiveState | null;
  objectives: ObjectiveState[];
  prompt: PlayerPrompt | null;
  notifications: NotificationItem[];
  minimap: {
    entities: MinimapEntity[];
    playerX: number;
    playerZ: number;
    playerYaw: number;
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  };
  crosshair: {
    spread: number;
    aiming: boolean;
    hitMarker: boolean;
    hitMarkerTone: 'body' | 'armor' | 'kill' | 'glass' | 'vehicle';
  };
  fps: number;
  quality: QualityLevel;
  audioEnabled: boolean;
  musicEnabled: boolean;
  time: number;
  loadingProgress: number;
  loadingLabel: string;
}

export interface UICallbacks {
  onStart: () => void;
  onResume: () => void;
  onPause: () => void;
  onRestart: () => void;
  onRespawn: () => void;
  onToggleAudio: () => void;
  onToggleMusic: () => void;
  onQualityChange: (quality: QualityLevel) => void;
  onSensitivityChange: (sensitivity: number) => void;
  onRequestPointerLock: () => void;
}

export interface UIApi {
  update(snapshot: HudSnapshot): void;
  setScreen(screen: GameScreen): void;
  showLoading(progress: number, label?: string): void;
  hideLoading(): void;
  /** The full-screen WebGL canvas rendered by RenderSystem. */
  getCanvas(): HTMLCanvasElement;
  dispose(): void;
}

/* ------------------------------------------------------------------ */
/* Misc shared result shapes                                           */
/* ------------------------------------------------------------------ */

export interface ExplosionEvent {
  position: Vec3;
  radius: number;
  damage: number;
  impulse: number;
  source: 'rocket' | 'vehicle' | 'barrel' | 'debug';
  sourceId?: number;
}

export interface CollisionEvent {
  vehicleId: number;
  impact: number;
  point: Vec3;
  other: 'world' | 'vehicle' | 'chunk' | 'npc';
}

export interface StatsSummary {
  chaos: number;
  combo: number;
  collapseCount: number;
  buildingsLeveled: number;
  vehiclesDestroyed: number;
  chunksDestroyed: number;
  npcsDowned: number;
}

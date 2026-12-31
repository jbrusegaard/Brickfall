# BRICKFALL — Architecture & Team Contracts

This document is the integration contract for every workstream. Read it fully before
writing code. Shared contracts live in:

- `src/game/types.ts` — data shapes, UI/Player/Vehicle/HUD types
- `src/game/events.ts` — typed `EventBus` and event payloads
- `src/game/config.ts` — tuning constants, palette, weapons, scoring
- `src/world/plans.ts` — the 14 canonical building plans
- `src/render/materials.ts` — toon material / sign texture helpers

**Rules for every agent**

1. Work only in your owned files. Do not edit shared contracts, other agents' directories,
   `package.json`, `tsconfig.json`, `vite.config.ts`, or `index.html` (unless you own it).
   If a contract change is truly needed, note it in your report; the lead will integrate.
2. Do not run `npm install`, change dependencies, start a dev server on port 5173, or run
   git commands that modify history. Dependencies are installed. Use `npm run typecheck`,
   `npm run build`, and `npx vitest run <file>` for checks.
3. No external runtime assets or network calls. Procedural geometry, canvas textures,
   and WebAudio only. Use fonts from the installed `@fontsource/*` packages (UI owns
   imports) or fallback stacks.
4. Keep TypeScript strict-clean. Prefer clear, tested logic over cleverness. No `any`
   unless unavoidable at a boundary. No dead placeholder code in delivered modules.
5. Match the BRICKFALL art direction: golden hour, ink navy, cream, hazard orange, teal,
   brick; pseudo-realistic proportions; toon shading; graphic readable silhouettes.
6. Do not emit events with payloads outside `GameEventMap`. Do not import another
   subsystem's concrete class unless listed in your dependencies below; use the EventBus
   and the declared interfaces. Type-only imports are fine.
7. When you finish: run your checks, fix errors, and return a concise report with files,
   exports, behavior, tests run, and any integration notes/risks. The lead reviews and
   integrates.

---

## Ownership Map

| Workstream | Owns | Key exports |
|---|---|---|
| **lead** | `src/game/**`, `src/main.ts`, `src/world/plans.ts`, `docs/**`, root configs, `tests/e2e.mjs` | `Game`, `EventBus`, shared types/config |
| **buildings** | `src/world/Buildings.ts`, `src/world/building/**` | `createBuildings`, `BuildingsInstance` |
| **environment** | `src/world/City.ts`, `src/world/city/**` | `createCity`, `CityInstance` |
| **render-vfx** | `src/render/**` (incl. `materials.ts` after handoff), `src/vfx/**` | `RenderSystem`, `VFXSystem`, material helpers |
| **physics** | `src/physics/**` | `StructuralSystem` |
| **vehicles** | `src/vehicles/**` | `VehicleSystem` |
| **player** | `src/player/**`, `src/weapons/**` | `PlayerController` |
| **ui** | `index.html`, `src/ui/**`, `src/styles/**`, `public/**` | `UI` (implements `UIApi`) |
| **audio** | `src/audio/**` | `AudioSystem` |
| **npc** (wave 2) | `src/npc/**` | `NPCSystem` |
| **qa** (wave 2) | `tests/**` (except `tests/e2e.mjs` initially), `docs/QA_REPORT.md` | Playwright + Vitest coverage |

Wave 1 runs: buildings, environment, render-vfx, physics, vehicles, player, ui, audio.
Wave 2 runs: npc, qa, plus targeted fix/polish agents as needed. The lead writes
`src/main.ts` and `src/game/Game.ts` during Wave 1 and integrates everything.

---

## Module Contracts

### 1. Render + VFX — `src/render/RenderSystem.ts`, `src/vfx/VFX.ts`

```ts
export interface RenderSystemOptions { canvas: HTMLCanvasElement; quality?: QualityLevel; }
export class RenderSystem {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  constructor(options: RenderSystemOptions);
  setQuality(q: QualityLevel): void;
  resize(width: number, height: number): void;
  render(dt: number, elapsed: number): void;
  dispose(): void;
}
```

- Create renderer (antialias, sRGB, ACES tone mapping, shadows), scene, camera
  (`CAMERA.fov/near/far`), add camera to scene. Own the post-processing pipeline:
  ink outlines from depth + color discontinuities, subtle posterize/halftone/paper grain,
  vignette, warm highlights/cool shadows. Keep the image bright and readable; do not
  crush shadows. UI is DOM above the canvas and is unaffected.
- Handle `window` resize? The lead calls `resize()` on window resize; expose it. Avoid
  duplicate resize listeners that fight the lead's.
- `render()` updates post uniforms and draws. `setQuality` adjusts pixel ratio, shadow
  map, and post passes. Low quality must still look good and run fast.
- Keep `src/render/materials.ts` exports and signatures stable for environment/buildings:
  `getToonGradient`, `createToonMaterial`, `createGlowMaterial`, `createSignTexture`,
  `createSoftDotTexture`. You may improve internals and add helpers.
- `VFXSystem`:
  ```ts
  export class VFXSystem {
    constructor(scene: THREE.Scene, events: EventBus, camera: THREE.Camera);
    update(dt: number, elapsed: number): void;
    dispose(): void;
  }
  ```
  Subscribe to events and spawn pooled effects: muzzle flash + tracer (`weapon:fire`,
  `weapon:hit`), impact sparks + bullet-hole decal (`weapon:hit`), explosions (fireball,
  shockwave ring, smoke plume, sparks, lingering smoke), glass shards (`glass:shatter`),
  dust bursts (`chunk:hit`, `chunk:destroyed`, `building:collapseStart`), tire smoke
  (`vehicle:collision`, engine skid if exposed), debris bursts, landing dust. Emit
  `camera:shake` on explosions and heavy impacts. Pool everything; cap active particles
  (~1200) and draw calls. Do not create per-frame garbage-heavy geometries.

### 2. Buildings — `src/world/Buildings.ts`

```ts
export interface StructuralSystemLike { getDebris(): DebrisBody[]; }
export interface BuildingsInstance {
  group: THREE.Group;
  chunkDefs: StructuralChunkDef[];
  buildingDefs: BuildingDef[];
  glassPanes: GlassPaneDef[];
  walkSurfaces: WalkSurface[];
  raycastGlass(origin: Vec3, dir: Vec3, maxDist: number): GlassHit | null;
  shatterGlass(paneId: number, point?: Vec3, direction?: Vec3): boolean;
  update(dt: number, structural: StructuralSystemLike): void;
  dispose(): void;
}
export function createBuildings(scene: THREE.Scene, events: EventBus, plans: BuildingPlan[]): BuildingsInstance;
```

- `plans` is `BUILDING_PLANS` from `src/world/plans.ts`. Generate all 14 buildings in world
  coordinates, axis-aligned.
- **Structural chunks** (`chunkDefs`) must be real load-bearing pieces:
  - columns at bay corners, one or more per floor, touching vertically and touching slabs;
  - floor slabs at each floor (0.3–0.4 m thick), tile per bay, touching adjacent slabs and
    columns;
  - facade panels/bricks on the perimeter, with window and doorway openings (no chunks in
    openings), touching each other and columns on the same floor;
  - interior partition walls with door openings, touching columns and/or each other on the
    same floor;
  - roof/parapet/trim chunks.
  - Chunks that should be structurally connected must physically touch (gap ≤ 0.02 m)
    because physics derives adjacency from AABB contact. Keep walls from touching slabs
    vertically (wall bottom/top should meet column edges, not slab bodies) so columns and
    slabs carry the floors. Columns and slabs should overlap/touch by face.
  - `groundAnchored = true` for all ground-floor columns and ground-floor facade/wall
    chunks; false for upper floors and slabs.
  - `hp = CHUNK_BASE_HP[kind] * MATERIAL_HP_MULT[material]` from `config.ts`; masses
    plausible per volume/material (use `MATERIAL_MASS_MULT`). `color` from the plan
    palette with subtle per-chunk variation. Assign unique global ids.
  - Building `kind: 'garage'` should have wide drive-in openings on the ground floor.
- **Enterability:** every building has a clear entrance doorway on `plan.entranceSide`
  (≥ 2.0 m wide, ≥ 2.7 m high) leading into an open, furnished lobby; no structural chunk
  blocks the doorway. Interior partition walls with door gaps create rooms. For multi-floor
  buildings, provide walkable stairs: omit slab chunks in a stairwell strip and add a
  `WalkSurface` ramp per floor (width ≥ 1.6 m, rise = floor height, run ≈ 5–6 m, located
  inside the footprint, with headroom and a landing onto the next slab). Ensure the player
  can walk from the street through the door, across the lobby, up the stairs, and onto
  each floor. Keep it simple and robust; document the stair location in comments.
- **Glass panes:** separate `glassPanes` for windows/storefronts/doors, ids ≥ 500000,
  hosted by a nearby structural chunk. Render them as tinted glossy panes; on
  `chunk:destroyed`/`chunk:detached` of host, hide them. `raycastGlass` tests panes in
  front of walls; `shatterGlass` hides the pane and emits `glass:shatter`. Also shatter
  panes within `explosion.radius` when `explosion` fires (don't double-emit).
- **Visuals:** cel-shaded, detailed, readable silhouettes. Use instanced meshes for
  structural chunks (per-instance color, shadows) and debris (one instanced unit box sized
  from `DebrisBody.halfExtents`, pose from position/quaternion; hide dead bodies; max
  `DESTRUCTION.maxDebris`). Hide intact instances on `chunk:destroyed` / `chunk:detached`;
  on `chunk:hit`, tint/darken slightly to show damage. Listen to those events and to
  `building:collapseStart` for minor visual reactions (e.g., sign flicker).
  - Facade detail: window frames, sills, cornices, awnings, entrance canopies, hanging
    signs, rooftop neon signs (use `createSignTexture`, plan.roofSign/name, neon colors),
    balconies, rooftop AC units/water tanks, antennas for radio/tower, garage deck rails.
  - Interiors: warm ceiling light strips (unlit/emissive), desks, tables, counters,
    shelves, sofas, rugs, lamps, plants, wall art. Tie decorations to host chunks so they
    hide when that chunk is destroyed. Use instancing/merged simple meshes where possible;
    target < 1200 total decoration meshes.
  - Debris update: each frame read `structural.getDebris()` and update the debris
    instanced mesh. Do not simulate debris in this module.
- **Events:** listen to `chunk:hit`, `chunk:destroyed`, `chunk:detached`, `explosion`.
  Emit only `glass:shatter` (via `shatterGlass`).
- Keep `chunkDefs` generation testable (e.g. `src/world/building/generate.ts` with unit
  tests for counts, doorway clearance, adjacency/ground anchors, walk surface coverage).

### 3. Environment — `src/world/City.ts`

```ts
export interface CityInstance {
  group: THREE.Group;
  data: CityData;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}
export function createCity(scene: THREE.Scene, events: EventBus): CityInstance;
```

- Build everything that is not a building: ground, four road strips per axis (at
  `CITY.roadLines`: -120, -40, 40, 120), intersections, lane markings, crosswalks,
  curbs, sidewalk rings, block pads, central plaza (in front of The Meridian at z 9..28),
  pocket parks/forecourts, trees, street lamps, traffic signals (animate), benches,
  hydrants, bins, bollards, bus stop, kiosks, billboards, utility poles/wires, road
  patches/manholes, boundary guardrails at `mapBounds` (visual only), distant skyline
  ring beyond ±150 (silhouettes/haze, 25+ towers, non-colliding).
- Sky, lighting, fog: golden-hour gradient sky dome (shader), sun disc, stylized cloud
  bands; directional sun with shadows covering the city, warm color; cool teal hemisphere
  fill; ambient. Add to scene. Use `PALETTE`/`CITY`. Fog should blend to the horizon.
- **CityData** (exact):
  - `playerSpawn`: position `[2.5, 0, 31.0]`, yaw `0` (facing north / -Z toward The
    Meridian's south entrance across the plaza).
  - `parkedCarSpots`: include a guaranteed starting spot at `[8.2, 0, 34.6]`, heading
    `-Math.PI / 2`, kind `'muscle'`, color `0xff5b35`. Add 9–13 more curb-side spots along
    roads outside intersections and clear of building footprints; all inside map bounds.
  - `trafficRoutes`: at least 4 closed loops of lane-center waypoints (y=0), right-hand
    traffic, clear of parked spots, loops ≥ 80 m long. Waypoints spaced 12–25 m. Avoid
    routes crossing building footprints.
  - `sidewalkPaths`: 9 closed loops around each block's sidewalk ring (at block center
    ±30), for pedestrians. Keep clear of parked car spots.
  - `mapBounds`: `{ minX: -127, maxX: 127, minZ: -127, maxZ: 127 }`.
  - `landmarkBuildingId`: 0.
- All props must stay clear of building footprints and doorways/forecourts (use
  `BUILDING_PLANS`). No collision system is required from this module; keep sidewalks
  walkable and roads clear.
- Use `createToonMaterial`, `createGlowMaterial`, `createSignTexture` from
  `src/render/materials.ts`. Instance repeated props. Target < 150 draw calls for the
  environment; static geometry merged where practical. Animate traffic lights, a subtle
  fountain, swaying flags, cloud drift, and blinking signs in `update`.
- Add unit tests for `CityData` integrity in `src/world/city/__tests__/`.

### 4. Structural Physics — `src/physics/Structure.ts`

```ts
export interface StructuralSystemOptions {
  chunks: StructuralChunkDef[];
  buildings: BuildingDef[];
  events: EventBus;
}
export class StructuralSystem {
  constructor(options: StructuralSystemOptions);
  raycast(origin: Vec3, direction: Vec3, maxDistance: number, ignore?: Set<number>): StructuralHit | null;
  queryAABB(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): StructuralChunkDef[];
  getChunkDef(id: number): StructuralChunkDef | undefined;
  getChunkBox(id: number): AABB | null;       // null once destroyed/detached
  isIntact(id: number): boolean;
  applyDamage(chunkId: number, amount: number, hitPoint?: Vec3, source?: DamageSource): DamageResult;
  applyRadialDamage(center: Vec3, radius: number, maxDamage: number, impulse?: number, source?: DamageSource): DamageResult;
  update(dt: number): void;
  getDebris(): DebrisBody[];
  getStats(): StructuralStats;
  getBuildingStatus(buildingId: number): BuildingStatus;
  getAllBuildingStatuses(): BuildingStatus[];
  reset?(): void; // optional; lead may construct a fresh system on restart
}
```

- Pure TypeScript, no Three.js. Spatial hash for intact chunks; ray-AABB slab test.
- **Graph:** build adjacency by AABB contact (gap ≤ 0.06 m) with rules:
  - column ↔ column (vertical contact), column ↔ slab (face contact), slab ↔ slab
    (horizontal contact);
  - wall/facade/trim ↔ wall/facade/trim (contact within the same floor), wall/facade ↔
    column (contact), **not** wall ↔ slab (so floors hang from columns, not wall skins);
  - roof behaves like wall/trim for adjacency (connects to roof/trim/wall on same floor and
    to columns; not slabs); trim follows the wall rules.
  - Anchor set = chunks with `groundAnchored === true`. On any chunk removal, recompute
    connected components; every component with no anchor is detached and scheduled to
    collapse. Use graph distance from the destroyed breach (or nearest removed chunk) to
    stagger detachment (`DESTRUCTION.collapseHopDelay`, capped by `maxCollapseDelay`).
  - Removing facade bricks while the frame is intact must not collapse the building;
    destroying all ground columns under a section must drop the supported floors.
  - Emit `building:collapseStart` when a building first begins collapsing (chunkCount,
    chaosValue = `SCORE.collapseBonus + (landmark ? SCORE.landmarkBonus : 0)`); emit
    `building:collapsed` when the building becomes `leveled` (damage ≥
    `DESTRUCTION.leveledThreshold`, once) with `leveled: true`, and when debris settles
    for a building that is not leveled with `leveled: false` (once). Keep status coherent.
- **Damage:** `applyDamage` reduces hp by amount × material toughness (optional slight
  material modifier; chunk hp already includes material). Emit `chunk:hit` if alive,
  `chunk:destroyed` at ≤ 0 with point/normal (use source.point/direction or chunk center).
  Detach immediately or schedule? Destroyed chunks are removed immediately; detached
  components are scheduled. Emit `chunk:detached` when a chunk leaves the intact world.
  Apply impulses to newly detached chunks and nearby active debris.
  - `applyRadialDamage`: falloff `(1 - dist/radius)^1.35` using distance from blast center
    to chunk AABB nearest point; apply to all chunks intersecting the blast sphere; batch
    removals, then run connectivity once. Cap work sensibly. Include direct center damage
    for chunks near the center. Give detached chunks outward/downward velocity and angular
    velocity; impulse also pushes existing debris.
- **Debris:** rigid-ish boxes with position, quaternion, linear & angular velocity, gravity
  (≈ 13–16 m/s²), ground plane at y = 0 with restitution ~0.18 and friction; collide with
  intact chunk AABBs when practical (sphere approx) so debris does not sink through
  floors; sleep when slow and grounded for `sleepDelay`; remove after
  `debrisLifetime` post-sleep or when over `maxDebris` (recycle oldest sleeping/dead).
  Never let `getDebris()` contain NaN; mark dead bodies `dead: true` and keep the array
  bounded. Debris halfExtents from chunk size/2; color/material/kind copied. Assign
  unique debris ids. For performance, cap dynamic debris and update via simple fixed
  substeps; target < 2 ms/frame with hundreds of bodies.
- **Stats:** `getStats()` returns totals, destroyed/detached counts, active debris,
  collapses, buildingsLeveled, and per-building `BuildingStatus` with damage = (destroyed
  + detached) / total. `getChunkBox` returns the AABB while the chunk is intact (in world
  collision); detached/destroyed → null.
- **Tests (Vitest):** synthetic column/slab building collapses when bottom column is
  removed; facade-only damage does not collapse frame; blast destroys & detaches; raycast
  nearest/normal; debris settles and stays finite; stats/leveled thresholds; contact graph
  rules. Put in `src/physics/__tests__/`.

### 5. Vehicles — `src/vehicles/VehicleSystem.ts`

```ts
export class VehicleSystem {
  constructor(scene: THREE.Scene, events: EventBus, structural: StructuralSystem, city: CityData);
  update(dt: number, elapsed: number): void;
  setPlayerVehicle(id: number | null): void;
  getPlayerVehicleId(): number | null;
  setInput(input: VehicleInput): void;
  getNearestVehicle(position: Vec3, maxDist?: number): { id: number; name: string; distance: number; position: Vec3 } | null;
  getActivePose(): VehiclePose | null;
  getActiveHud(): VehicleHudState | null;
  getVehicleHud(id: number): VehicleHudState | null;
  getMinimapEntities(): MinimapEntity[];
  raycast(origin: Vec3, direction: Vec3, maxDist: number): VehicleRayHit | null;
  applyBlast(center: Vec3, radius: number, damage: number, impulse: number): void;
  damageVehicle(id: number, amount: number, source?: string): void;
  resolvePlayerCollision(position: Vec3, radius: number): Vec3;
  getVehiclePoses(): VehiclePoseInfo[];
  getDebugState(): Record<string, unknown>;
  dispose(): void;
}
```

- **Cars:** create parked cars from `city.parkedCarSpots` and 10–12 traffic cars from
  `city.trafficRoutes` (all cars stealable; traffic cars follow waypoints via AI inputs
  until the player takes them). Five procedural cel-shaded kinds: sedan, muscle, taxi,
  van, hatch. Realistic proportions (~4.3–5.2 m long, 1.8–2.1 m wide, 1.4–2.1 m tall),
  wheels, glass, lights, bumpers, roof signs for taxi, distinct colors. Shadows on.
- **Physics:** custom rigid-body vehicle with fixed substeps (1/120 s recommended).
  Four wheel raycasts against ground (y = 0), spring + damper suspension, tire slip-angle
  lateral force with friction limit, engine force curve, braking, rolling resistance,
  drag, speed-sensitive steering, handbrake locking rear wheels for drift, yaw inertia,
  and body roll/pitch from suspension load. Forward = `(sin(heading), 0, cos(heading))`;
  heading 0 faces +Z. Player input: throttle +1 forward / -1 brake+reverse, steer +1
  right, handbrake. Make it fun: responsive turn-in, visible inertia, drift on handbrake,
  top speed roughly 140–175 km/h for muscle/sedan, ~110–130 for van/taxi.
  - Collisions: car vs intact structural chunks (query `structural.queryAABB`; resolve
    against OBB/spheres; apply impulse; call `structural.applyDamage(chunkId, impactDamage,
    point, { type: 'vehicle', id, direction, impulse })`; emit `vehicle:collision`), car vs
    car (impulse), car vs map bounds (clamp + slide), ground plane. Damage car from impacts
    (and from structure impact). Emit `vehicle:collision` with impact magnitude and point.
  - Tune so a ~25+ km/h hit visibly damages a brick facade; a fast hit can smash through a
    wall; the car slows/bounces realistically rather than teleporting or exploding
    constantly. No tunneling through walls at high speed (substeps / swept checks).
  - Destroyed vehicles: mark destroyed, stop/disable, show a charred shell (or hide body
    with wreck props), not enterable, emit `vehicle:destroyed` and `vehicle:explode`
    (payload includes vehicleId + ExplosionEvent fields). Do NOT apply radial damage to
    other things yourself; the Game's explosion queue handles chain reactions.
- **Blast:** `applyBlast` damages vehicles within radius (falloff) and pushes them; when a
  vehicle's hp reaches 0, destroy it and emit `vehicle:explode`/`vehicle:destroyed`.
- **Bullets:** `raycast` returns nearest non-destroyed vehicle hit; `damageVehicle`
  subtracts hp and triggers destruction/explosion if ≤ 0.
- **Player interactions:** `setPlayerVehicle(id | null)` transfers control; non-player
  traffic resumes AI. `resolvePlayerCollision(pos, radius)` pushes a point out of car
  bodies (simple XZ circle/OBB resolution). `getActivePose()` returns position, quaternion,
  heading, velocity, speed (m/s), forwardSpeed. `getActiveHud()` returns speedKmh, gear
  (-1/0..5), rpm (800..7000), hp/maxHp, skidding. `getVehiclePoses()` is polled by NPCs for
  knockdowns. `getMinimapEntities()` returns vehicle entries (player-driven one as kind
  'vehicle', others 'traffic') with x, z, heading.
- Emit `vehicle:engine` every update with active engine state for audio (inactive when
  no player vehicle). Audio listens; no direct audio import.
- All world/camera/scene objects under one `Group` added to `scene`; dispose cleanly.
  Include a lightweight unit test for pure tuning/physics helpers if you factor them out.

### 6. Player + Weapons — `src/player/PlayerController.ts`

```ts
export interface NpcQuery {
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): NpcRayHit | null;
  damage(npcId: number, amount: number, point?: Vec3, direction?: Vec3): void;
}
export interface PlayerDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  events: EventBus;
  canvas: HTMLElement;
  structural: StructuralSystem;
  buildings: BuildingsInstance;
  vehicles: VehicleSystem;
  npcs?: NpcQuery | null;
  city: CityData;
}
export class PlayerController {
  constructor(deps: PlayerDeps);
  update(dt: number, elapsed: number): void;
  setEnabled(enabled: boolean): void;
  requestPointerLock(): void;
  exitPointerLock(): void;
  getSnapshot(): PlayerSnapshot;
  damage(amount: number, source?: string): void;
  heal(amount: number): void;
  refillAmmo(): void;
  respawn(): void;
  dispose(): void;
  getDebugState(): Record<string, unknown>;
}
```

- **Character + camera:** stylized low-poly third-person protagonist (orange bomber
  jacket, ink trousers, cream boots, dark hair, weapon in hand), with procedural walk /
  sprint / idle / jump / aim poses. Over-the-shoulder camera with mouse yaw/pitch (pointer
  lock; clamp pitch), camera collision against structural chunks (shorten boom), aim zoom
  on RMB, camera shake on `camera:shake` events. WASD relative to camera yaw; Shift
  sprint; Space jump. Character mesh faces movement/aim direction and hides while driving.
- **Movement + collisions:** capsule/AABB character vs structural chunks
  (`structural.queryAABB`), map bounds, vehicles (`vehicles.resolvePlayerCollision`).
  Walk through doorways, up stairs/ramps from `buildings.walkSurfaces`, and onto floor
  slabs; step-up small ledges; gravity; ceiling collisions; fall out of world safety
  respawn. Set `insideBuildingId/Name` when within a building footprint and below roof
  height. Must comfortably enter The Meridian and climb to upper floors.
- **Weapons:** three weapons from `WEAPONS`; keys 1/2/3 + wheel + Q cycle; LMB fire, RMB
  aim, R reload. Semi-auto sidearm, full-auto rifle, rocket launcher. Unlimited reserve
  (report `reserve: 999`; UI shows ∞). Reload timing and progress. Weapon switching,
  recoil/spread, muzzle position. Emit `weapon:fire`, `weapon:reloadStart`,
  `weapon:reloadEnd`, `weapon:switch`, `weapon:empty`.
  - Hitscan: ray from chest toward camera aim target with spread; nearest of structural
    raycast, glass raycast, vehicle raycast, NPC raycast, ground plane; apply direct
    damage/events: structural.applyDamage (bullet source), glass shatter, vehicle damage,
    NPC damage. Emit `weapon:hit` with surface/damage/killed. VFX draws tracers from
    `weapon:fire` origin/muzzle to hit; include muzzle in payload.
  - Rocket: spawn visible rocket projectile, fly with gravity, collide via ray/sphere
    against structural/glass/vehicles/NPCs/ground/bounds; on impact apply direct
    structure/vehicle/NPC damage then emit `explosion` (radius, damage, impulse, source
    'rocket') — **do not apply radial damage yourself**; Game does. Remove projectile and
    emit `weapon:hit` (surface 'ground' etc.).
  - Crosshair hit feedback: emit `weapon:hit`; Game derives hit-marker. Player snapshot
    includes spread, aiming, reload progress.
- **Vehicles:** nearest vehicle within `PLAYER.enterVehicleRange` → prompt "E — STEAL
  <name>". On E: `vehicles.setPlayerVehicle(id)`, mode vehicle, emit `vehicle:enter`, hide
  character. In vehicle: W/S/A/D + Space mapped to `VehicleInput`, emit E prompt "E — EXIT
  VEHICLE"; chase camera behind car (spring smoothing, speed-based FOV, slight mouse orbit,
  collision avoid optional); update vehicle HUD via Game using VehicleSystem. On E: set
  player vehicle null, mode foot, emit `vehicle:exit`, place character beside car with
  collision safety. Handle vehicle destroyed while driving: eject player safely, set
  health damage if close; Game handles explosion damage separately. 
- **Health:** `damage()` reduces hp, emits `player:damaged`; at 0 emits `player:died`, sets
  dead, disables control. `respawn()` resets hp/position/camera and emits `player:respawn`.
  Game handles death screen/restart; do not manage UI.
- **Pointer lock:** click canvas when enabled and not locked → requestPointerLock; emit
  `pointer:lock` / `pointer:unlock` on changes. Do not pause the game yourself. Keep
  controls working with keyboard even if pointer lock is denied; mouse look only when
  locked (no movement if unlocked). `requestPointerLock()` / `exitPointerLock()` public.
- **Debug:** `getDebugState()` includes position, yaw, hp, mode, weapon, ammo, inside
  building id, onGround, vehicleId, pointerLocked. Expose methods needed for E2E? The lead
  will add debug helpers in Game via key simulation or direct methods; make
  `getSnapshot()` accurate every frame.

### 7. UI — `index.html`, `src/ui/UI.ts`, `src/styles/main.css`

```ts
export class UI implements UIApi {
  constructor(root: HTMLElement, callbacks: UICallbacks);
  update(snapshot: HudSnapshot): void;
  setScreen(screen: GameScreen): void;
  showLoading(progress: number, label?: string): void;
  hideLoading(): void;
  getCanvas(): HTMLCanvasElement;
  dispose(): void;
}
```

- Owns `index.html` and the entire DOM overlay inside `#app`. Build DOM in the
  constructor (or from markup you put in index.html) and create the full-screen
  `<canvas id="game-canvas">` plus overlay layers. Import font CSS from installed
  `@fontsource/*` packages in `src/ui/UI.ts` (Bebas Neue, Barlow Condensed 400/600/700,
  IBM Plex Mono 400/600) and your stylesheet.
- **Screens:** title, loading, playing, paused, dead. `setScreen` toggles; `update`
  drives HUD and loading overlay.
- **Title:** cinematic poster layout over the live 3D city. Giant BRICKFALL wordmark,
  tagline, "START DEMOLITION" primary button, how-to-play/controls panel, small
  settings row (audio/music/quality). Must look intentional and distinctive — halftone
  paper panel, hazard stripes, ink rules, stencil accents, a "DISTRICT 09 / GOLDEN HOUR"
  stamp. No stock UI gradients, no generic glassmorphism. Use SVG/CSS textures.
- **HUD (playing):**
  - top-left: brand mark / district + chaos score with animated counter, combo badge;
  - top-center: objective card (title, description, progress, hint), mission stamps;
  - top-right: heat stars (0–5), minimap (canvas, 170–190 px) drawn from
    `snapshot.minimap` + `BUILDING_PLANS` + `CITY` roads, player arrow, cars, objectives;
    pause + audio/music buttons;
  - bottom-left: health bar with hp number, status chip ("ON FOOT", "DRIVING", building
    interior name);
  - bottom-right: weapon card (name, ammo big, reserve, reload progress, weapon slots
    1/2/3 with active state), speedometer card when driving (km/h, gear, rpm bar, car hp);
  - center: crosshair (spread-reactive, hit marker flash with tone via `snapshot.crosshair`),
    interaction prompt pill (`prompt.key` + text), "CLICK TO FOCUS" hint when playing and
    pointerLocked is false;
  - notifications stack (tone-styled, slide in/out, max 4) + building interior banner;
    low health vignette/pulse; objective complete flash.
  - Avoid re-creating DOM every frame: cache nodes and update only when values change.
    Minimap redraw at ≤ 20 Hz.
- **Pause:** resume, restart, controls reference, settings (audio/music toggles, quality
  toggle high/low, sensitivity slider), credits line. **Dead:** "YOU ATE THE PAVEMENT"
  style headline, respawn button, restart. Loading: branded progress bar + rotating tip.
- **Callbacks wiring:** start → onStart; resume → onResume; pause button → onPause;
  restart → onRestart; respawn → onRespawn; audio/music → callbacks; quality cycle →
  onQualityChange; sensitivity → onSensitivityChange; clicking canvas / focus hint →
  onRequestPointerLock. Keyboard: Escape/P should call onPause when playing and onResume
  when paused (UI may listen; the lead's Game also handles keyboard — coordinate so pause
  isn't double-toggled: let UI own pause button clicks and Escape/P key handling; Game
  listens to `pointer:unlock` for pause as well, with guard). Simpler: UI handles clicks
  only; Game handles Escape/P keyboard and pointer unlock. Document in report.
- Add stable ids/classes for QA: `#screen-title`, `#screen-loading`, `#screen-pause`,
  `#screen-dead`, `#hud`, `#minimap`, `#btn-start`, `#btn-resume`, `#btn-restart`,
  `#btn-respawn`, `#btn-pause`, `#btn-audio`, `#btn-music`, `#btn-quality`,
  `#btn-restart-pause`, `#btn-restart-dead`, `#btn-restart-title`? Keep obvious.
- Accessibility: semantic buttons, aria-labels, focus styles, `prefers-reduced-motion`
  respected for large animations. No external network requests. Responsive for 1280×800
  through 1920×1080; no horizontal scroll; canvas fixed full viewport.

### 8. Audio — `src/audio/AudioSystem.ts`

```ts
export class AudioSystem {
  constructor(events: EventBus);
  start(): Promise<void>;
  setPaused(paused: boolean): void;
  setAudioEnabled(enabled: boolean): void;
  setMusicEnabled(enabled: boolean): void;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}
```

- Pure procedural WebAudio (no assets, no network). `start()` called on user gesture;
  create/resume AudioContext, master bus + compressor. Robust when WebAudio is
  unavailable (no throw).
- Subscribe to: `weapon:fire` (distinct sidearm/rifle/rocket shots), `weapon:reloadStart`,
  `weapon:reloadEnd`, `weapon:empty`, `weapon:hit` (impact ticks), `explosion` (big layered
  boom + debris tail), `building:collapseStart` / `chunk:destroyed` (rumble/impact
  cracks), `glass:shatter`, `vehicle:enter`/`exit` (door thunk/start), `vehicle:collision`
  (crunch, intensity-scaled), `vehicle:destroyed`, `vehicle:engine` (engine loop: rpm,
  load, speed, skid; kind flavor), `player:jump`/`land`/`footstep`, `player:damaged`,
  `npc:down`/`npc:panic` (scream-ish synthetic blips, keep subtle), `notification`/UI
  clicks if desired, `game:pause/resume`.
- Ambience: low city hum, distant traffic, wind, occasional siren/pigeons synthesized.
  Music: a moody 90–100 BPM procedural groove (bass, kick/snare/hat, pad, sparse riff)
  that loops seamlessly; mute via `setMusicEnabled`. Keep volumes balanced; engine and
  explosions prominent but not clipping. Pause lowers/filters; resume restores. Respect
  page hidden state.
- Update each frame for engine smoothing, music scheduling, and one-shot cooldowns. Cap
  simultaneous voices. Dispose nodes/timers.

### 9. NPCs (Wave 2) — `src/npc/NPCSystem.ts`

```ts
export interface NpcRayHit { npcId: number; distance: number; point: Vec3; kind: 'pedestrian' | 'driver'; }
export class NPCSystem {
  constructor(scene: THREE.Scene, events: EventBus, city: CityData, vehicles: VehicleSystem, structural: StructuralSystem);
  update(dt: number, elapsed: number, playerPosition: Vec3): void;
  raycast(origin: Vec3, direction: Vec3, maxDist: number): NpcRayHit | null;
  damage(npcId: number, amount: number, point?: Vec3, direction?: Vec3): void;
  applyBlast(center: Vec3, radius: number, damage: number): void;
  getMinimapEntities(): MinimapEntity[];
  getSnapshot(): { id: number; x: number; z: number; down: boolean }[];
  dispose(): void;
}
```

- 30–45 stylized low-poly pedestrians on `city.sidewalkPaths` (walking loops, varied
  speeds/outfits/colors, simple limb animation, idle pauses), panic/flee behavior on
  nearby gunfire/explosions/collapses (listen to `weapon:fire`, `explosion`,
  `building:collapseStart`; emit `npc:panic`), knockdown when shot, hit by blasts, or
  struck by moving cars (poll `vehicles.getVehiclePoses()`), with a short tumble animation
  and then remain down / despawn; emit `npc:down` once per NPC. No gore. Bullets use
  raycast against capsule-ish bodies; `damage()` triggers down at hp ≤ 0. Performance:
  instanced or low-poly groups, < 1.5 ms/frame. Visual style matches pedestrians in a
  golden-hour city (jackets, hats, bags, varied silhouettes).

### 10. Lead Integration — `src/game/Game.ts`, `src/main.ts`

- Constructs RenderSystem, UI, AudioSystem, City, Buildings, StructuralSystem,
  VehicleSystem, NPCSystem (when available), PlayerController, VFXSystem, EventBus.
- Owns loop, pause/resume/restart, input for pause, explosion queue (radial damage to
  structure, vehicles, NPCs, player), scoring/combos/heat, objectives, notifications,
  HUD snapshot, debug API (`window.__BRICKFALL__`), quality/audio settings.
- Attract mode while on title: camera orbits the city, VFX/audio idle; Start button
  initializes audio, resets/positions player, requests pointer lock.

---

## Shared Conventions

- **Units:** meters, seconds, radians. Ground y = 0. North = -Z.
- **Player yaw:** 0 faces -Z (north); positive yaw rotates left (standard Three.js Y).
- **Vehicle heading:** forward = `(sin(heading), 0, cos(heading))`; heading 0 = +Z.
- **Chunk ids:** globally unique positive ints (buildings). **Glass pane ids:** ≥ 500000.
  **Debris ids:** assigned by StructuralSystem. **Vehicle ids:** 1..N. **NPC ids:** 1..N.
- **Event order:** state changes first (hide mesh / apply damage), then emit events. Never
  mutate another module's data directly; use APIs/events.
- **No NaN:** guard divisions, normalize zero vectors, clamp dt.
- **AABB helper:** `minX/minY/minZ/maxX/maxY/maxZ`.
- **Performance budgets:** 60 fps at 1440×900 high quality; structural updates < 3 ms/frame
  typical; environment + buildings + vehicles + NPC draw calls ideally < 700 total.
- **Testing:** Vitest for pure modules; Playwright (lead + QA) for the live game. Run
  `npm run typecheck` before reporting.

## Current Phase / Workstream Prompts

Wave 1 agents receive a task brief with their ownership, requirements, dependencies, and
deliverables. They must read this file, `docs/DESIGN.md`, and the shared contracts before
starting. Agents report:

1. status (`DONE`, `DONE_WITH_CONCERNS`, `BLOCKED`),
2. files created/changed,
3. public exports and any deviations from this contract,
4. checks run + results,
5. integration notes / risks for the lead.

The lead reviews every report, runs the build and tests, integrates, and dispatches QA and
follow-up fixes.

# BRICKFALL

> **OWN THE STREETS. LEVEL THE SKYLINE.**
> A cel-shaded structural-demolition sandbox set in a golden-hour harbor district.

BRICKFALL is a playable 3D browser game about causing beautifully rendered chaos in a
populated nine-block city. Walk into any of 14 buildings, climb the stairs, steal any car,
shoot through windows and walls, and sever the load-bearing columns that hold the skyline
up. The buildings come down as load-bearing failures — not health-bar animations.

![BRICKFALL title screen](screenshots/01-title.png)

| Driving in District 09 | Bringing down The Meridian |
|---|---|
| ![Driving](screenshots/07-driving.png) | ![Collapse](screenshots/04-explosion.png) |
| **Inside The Meridian** | **Pause menu** |
| ![Interior](screenshots/03-interior.png) | ![Paused](screenshots/08-paused.png) |

## Play

Requires Node 20+ (built and tested on Node 26) and a desktop browser with WebGL 2
(Chrome/Chromium/Edge/Firefox; best with keyboard + mouse).

```bash
cd brickfall
npm install
npm run dev          # http://127.0.0.1:5173
```

Production build:

```bash
npm run build        # typecheck + Vite production bundle in dist/
npm run preview      # http://127.0.0.1:4173
```

The game is fully self-contained: no external art, audio, fonts, APIs, or runtime network
requests. Geometry, textures, signs, VFX, music, and sound effects are all procedural and
bundled.

## Controls

| Action | Input |
|---|---|
| Move | `W` `A` `S` `D` |
| Sprint | `Shift` |
| Jump | `Space` |
| Look / aim | Mouse (click **START DEMOLITION** to capture the pointer) |
| Fire | Left mouse |
| Aim | Right mouse |
| Reload | `R` |
| Switch weapon | `1` Rook .45 · `2` Marauder AR · `3` Wrecker RPG · mouse wheel · `Q` |
| Enter / exit vehicle | `E` |
| Drive | `W` / `S` throttle & brake-reverse · `A` / `D` steer · `Space` handbrake |
| Pause | `Esc` or `P` |

The HUD settings (audio / music) are clickable when the pointer is unlocked, and all
settings are available in the pause menu. Clicking the canvas or **CLICK TO FOCUS**
recaptures the mouse.

## The Vertical Slice

- **The city:** 3×3 blocks, four perimeter roads, a central plaza with fountain, pocket
  parks, street furniture, animated traffic signals, golden-hour sky, layered skyline
  silhouettes, and 23 stealable cars (13 parked + 10 traffic) across five body types.
- **14 enterable buildings:** The Meridian (5-floor landmark hotel), Halcyon Tower (7
  floors), Kestrel Bank (4 floors), Brick & Mortar Apartments (4 floors), Apex Garage
  (3 decks with drive-in bays), and nine shops/lofts/studios. Each has a real doorway,
  furnished interior, and walkable stair ramps to the upper floors.
- **Structural destruction:** 5,970 load-bearing chunks. Columns, slabs, facades, interior
  walls, roofs, and parapets are all breakable. Severing ground-floor columns triggers
  local column-stack and bay failures, cascading into rigid debris with gravity, bounce,
  sleep, dust, and camera shake. Glass panes shatter. Vehicle explosions chain-react.
- **Weapons:** Rook .45 sidearm, Marauder AR rifle, Wrecker RPG rocket launcher. Hitscan
  bullets, visible rocket projectiles with gravity, reloads, spread, recoil, aim zoom,
  hit markers, and glass/vehicle/NPC impact feedback.
- **Driving physics:** custom rigid-body cars with raycast suspension, spring/damper
  damping, slip-angle tire forces, engine/brake/handbrake torque, weight transfer, drag,
  and impulse collisions against walls, chunks, other cars, and the city boundary.
  High-speed facade impacts damage both the car and the building; cars leave charred
  wrecks when destroyed.
- **Crowd:** 39 procedural pedestrians with varied outfits, walking/idle/panic/down
  states, shootable hitboxes, blast falloff, and vehicle knockdowns. No gore.
- **Procedural audio:** engine synthesis tied to rpm/load/skid, tire screech, three
  distinct gunshots, reloads, layered explosions, collapse rumble, glass, impacts,
  ambience, and a moody ~95 BPM loop.
- **UI:** print-poster title screen, live minimap, chaos score + combo chain, heat stars,
  objective checklist, health, weapon/ammo, speedometer, crosshair hit markers,
  notifications, pause/settings (audio, music, quality, sensitivity), death screen and
  respawn, loading overlay, and a 1280×800–1920×1080 responsive layout.

### Three objectives

1. **CLOCK IN** — walk through the south doorway into The Meridian lobby.
2. **BRING IT DOWN** — sever at least two adjacent ground columns (or otherwise trigger a
   significant structural collapse). A single facade brick or lone upper column is debris,
   not a collapse.
3. **CHECK OUT** — level The Meridian. Aim the Wrecker at different ground-floor columns
   around its base: four well-placed rockets took it to 73% damage and `leveled = true`
   in live testing.

## How the destruction engine works

The destruction model is custom TypeScript in
[`src/physics/Structure.ts`](src/physics/Structure.ts), driven by chunk data generated in
[`src/world/building/generate.ts`](src/world/building/generate.ts).

1. **Assemblies, not voxels.** Each building is built from columns, floor slabs, facade
   bricks with window/door cutouts, interior walls, roof panels, and trim. Geometry is
   axis-aligned and contact-ready.
2. **Contact graph.** `StructuralSystem` derives an adjacency graph from touching AABBs:
   columns carry vertically and bear on slabs; slabs carry laterally; walls/facades hang
   from columns on the same floor and deliberately do **not** support slabs. Ground-floor
   columns and ground-floor skins are anchors.
3. **Local load paths.** Destroying a ground column fails its upper column stack and, once
   at least two corner columns of a bay fail, the bay above is forced to fail even though a
   continuous slab plate might still offer a lateral graph path. This is what lets a few
   well-placed rockets bring a building down instead of requiring every column to be
   removed.
4. **Connected components + progressive collapse.** Unanchored components and support
   groups are scheduled with per-hop delays, then detach as intact debris chunks. Small
   debris-only failures (a lone facade brick/trim piece or single upper column) still
   produce debris but do not count as a building collapse.
5. **Rigid debris.** Detached pieces integrate gravity, linear/angular velocity, an
   oriented-box support approximation against the ground, and sphere-vs-intact-AABB
   collision against standing structure. Bodies sleep, are recycled, and are capped at
   1,500 (700 on low quality).
6. **Blasts and damage.** Radial damage falls off with `(1 - d/r)^1.35`, batches removals,
   pushes detached debris, and caps per-event work. Every hit emits events consumed by the
   instanced renderer, VFX, audio, glass, scoring, and HUD.

## How the driving works

[`src/vehicles/VehicleSystem.ts`](src/vehicles/VehicleSystem.ts) and
[`src/vehicles/dynamics.ts`](src/vehicles/dynamics.ts) implement a 120 Hz fixed-step
vehicle model:

- rigid chassis with mass, yaw inertia, body roll/pitch;
- four raycast wheels with spring/damper suspension;
- slip-angle lateral tire forces with a friction limit, engine curve, braking, rolling
  resistance, aerodynamic drag, speed-sensitive steering, and rear-locking handbrake;
- impulse collisions against structural chunks (with structural damage to the hit
  chunks), other vehicles, and map bounds;
- AI traffic on four right-hand loops; any traffic car can be stolen and its AI pauses
  until you leave;
- bullets and blasts damage cars, triggering charred wrecks and chain-reaction
  explosions.

## Art direction

Golden hour in a fictional harbor city: deep teal sky melting into amber and peach,
warm sandstone/brick/teal facades, cream trim, hazard-orange accents, and long shadows.
Rendering is deliberately **pseudo-realistic cel shading**: stepped toon lighting, a
screen-space ink pass (depth + luminance Sobel edges), light posterization, halftone
shading, paper grain, and a warm/cool color grade. The UI is a municipal-demolition
print poster: Bebas Neue display type, Barlow Condensed copy, IBM Plex Mono numerals,
halftone and paper textures, thick ink rules, offset shadows, stamps, and hazard stripes.

## Under the hood

| Area | Files |
|---|---|
| Loop, scoring, objectives, pause/death, explosion queue, debug bridge | [`src/game/Game.ts`](src/game/Game.ts), [`src/main.ts`](src/main.ts) |
| Shared contracts, event bus, tuning, building plans | [`src/game/types.ts`](src/game/types.ts), [`src/game/events.ts`](src/game/events.ts), [`src/game/config.ts`](src/game/config.ts), [`src/world/plans.ts`](src/world/plans.ts) |
| Structural physics, collapse graph, support groups, debris | [`src/physics/Structure.ts`](src/physics/Structure.ts) |
| Building generator, interiors, glass, decorations, instanced chunk/debris rendering | [`src/world/Buildings.ts`](src/world/Buildings.ts), [`src/world/building/`](src/world/building/) |
| City environment, roads, props, sky, lighting, skyline | [`src/world/City.ts`](src/world/City.ts), [`src/world/city/`](src/world/city/) |
| Renderer, ink post-process, toon materials, pooled VFX | [`src/render/`](src/render/), [`src/vfx/`](src/vfx/) |
| Vehicles, traffic AI, procedural car models | [`src/vehicles/`](src/vehicles/) |
| Player controller, character animation, camera, weapons, rockets | [`src/player/`](src/player/), [`src/weapons/`](src/weapons/) |
| Pedestrian crowd | [`src/npc/`](src/npc/) |
| Procedural audio | [`src/audio/AudioSystem.ts`](src/audio/AudioSystem.ts) |
| UI, title, HUD, minimap, pause/death | [`index.html`](index.html), [`src/ui/`](src/ui/), [`src/styles/main.css`](src/styles/main.css) |

The full design rationale is in [`docs/DESIGN.md`](docs/DESIGN.md); module contracts and
ownership are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); team decisions and
progress are logged in [`docs/TEAM_LOG.md`](docs/TEAM_LOG.md).

## Tests and QA

```bash
npm test             # Vitest: 90 unit/integration tests across physics, city, buildings, vehicles, player, NPCs, audio, UI, VFX, render
npm run test:e2e     # Playwright E2E smoke/gameplay harness (starts Vite if needed; 29 checks)
npm run test:qa      # Independent QA audit script (writes screenshots/qa/ and tests/qa results)
```

The E2E harness covers title/start, movement, entering The Meridian through its south
door, weapon fire, explosions, clean collapse attribution (no collateral damage to other
buildings), objectives, car theft/driving/exit, pause/settings, death/respawn, 1280×800
layout, console errors, and FPS. The independent QA script additionally checks stairs,
upper floors, a second building, real rocket impacts, wall collisions, minimap updates,
settings, and layout at multiple resolutions. See [`docs/QA_REPORT.md`](docs/QA_REPORT.md).

### Debug bridge

`window.__BRICKFALL__` exposes QA helpers: `getState()`, `getSnapshot()`, `teleport()`,
`explode()`, `collapseBuilding(id)`, `damageChunk()`, `damageVehicle()`, `advance()`,
`getChunks()`, `getBuildings()`, `getBuildingStatuses()`, `getVehicles()`, `getNpcs()`,
and `getPerformance()`. Useful for reproducing physics scenarios without mouse aim.

## Known limitations

- Desktop keyboard + mouse only; no touch controls.
- No save system or campaign beyond the three objectives; **Restart** reloads the page
  for a clean reset.
- Buildings are axis-aligned assemblies (no arbitrary-angle collapse or soft-body
  deformation). Debris collides with the ground and intact structure, not with other
  debris.
- NPCs are stylized low-poly figures with procedural poses, not rigged/ragdoll skeletons;
  there is no gore.
- Real-rocket collapse depends on placement: hitting the same spot repeatedly destroys
  local masonry but does not take down more of the frame. Aim at multiple ground-floor
  columns around the base.
- Procedural audio starts after a user gesture (browser autoplay policy).

## Team & credits

BRICKFALL was built in one session by a lead agent managing eight parallel
**Basalt / Mistral** agents at **max** reasoning (buildings, environment, render/VFX,
structural physics, vehicles, player/weapons, UI, audio), followed by dedicated
NPC/crowd, lighting/art-direction, and independent QA workstreams. All decisions,
integration, physics tuning, testing, and final delivery were led and verified by the
lead agent.

No third-party art, audio, or game assets were used. Fonts are bundled from
`@fontsource` (Bebas Neue, Barlow Condensed, IBM Plex Mono); 3D rendering uses Three.js.

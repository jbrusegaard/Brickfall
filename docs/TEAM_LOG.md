# BRICKFALL — Team Ledger

Lead: `lead`. All workstream agents run on `basalt/mistral` at `reasoning_effort: max`.
Shared board: `team_task_*`; each agent claims its task, implements, and reports.

## Rulings

- **Platform:** browser game, Vite + TypeScript + Three.js, fully procedural assets/audio;
  no external physics engine. Chosen for instant playability, deterministic testing, and
  tight integration with structural destruction.
- **Scope:** playable vertical slice — 9 blocks, 14 enterable buildings (incl. The
  Meridian landmark), 3 weapons, ~22 vehicles, 30–45 pedestrians, full collapse engine,
  procedural audio, title/HUD/pause/death UI. No campaign/save/multiplayer/gore.
- **Restart:** pause/death "Restart" reloads the page (clean reset of all systems and
  audio); death "Respawn" is in-place.
- **Explosion event path:** Player rockets emit `explosion` directly. VehicleSystem emits
  only `vehicle:explode` + `vehicle:destroyed`; Game queues the blast and rebroadcasts a
  single `explosion` so VFX/audio/glass/chain run once. VFX/audio ignore `vehicle:explode`.
  `Game` is the only place that applies radial damage (structure, vehicles, NPCs, player).
- **Buildings/Physics contact contract:** chunks touch within 0.02 m; physics adjacency
  tolerance 0.06 m. Wall/facade/trim never connect to slabs; columns/slabs carry floors.
  Ground-floor columns + ground-floor facade/wall chunks are ground anchors.
- **Ammo:** unlimited reserve, reported as `reserve: 999` (UI renders ∞). Reload still
  plays out; no ammo starvation in the slice.
- **UI:** DOM overlay over a full-viewport WebGL canvas; all 3D and UI are local, no
  network runtime requests. UI owns `index.html`; lead's `main.ts` wires callbacks.
- **QA debug bridge:** `window.__BRICKFALL__` exposes getState/getSnapshot, teleport,
  explode, collapseBuilding, damageChunk, damageVehicle, advance, getPerformance, etc.
- **Player settings/QA hooks:** `setSensitivity(v)` and `debugTeleport(x,y,z,yaw?)` added
  to PlayerController per lead request.

## Final status

| Task | Agent | Scope | Status |
|---|---|---|---|
| task-1 | buildings | Buildings.ts + building/** | DONE (12/12 tests) |
| task-2 | environment | City.ts + city/** | DONE (9/9 tests) |
| task-3 | render-vfx | render/** + vfx/** | DONE (9/9 render/VFX tests) |
| task-4 | physics | physics/** | DONE (18/18 tests) |
| task-5 | vehicles | vehicles/** | DONE (12/12 tests) |
| task-6 | player | player/** + weapons/** | DONE (9/9 player tests) |
| task-7 | ui | index.html + ui/** + styles/** + public/** | DONE (5/5 UI util tests) |
| task-8 | audio | audio/** | DONE (4/4 tests) |
| task-9 | npc | npc/** | DONE (12/12 tests) |
| task-10 | qa | tests/qa/**, docs/QA_REPORT.md | DONE (73/73 checks) |
| task-11 | lighting-art | city/sky.ts, city/environment.ts | DONE (9/9 city tests) |

Lead has written: contracts/types/events/config/plans/materials scaffold, `Game.ts`,
`main.ts`, `tests/e2e.mjs`, docs, and E2E harness.

## Wave 2 (completed)

- **npc** (task-9): 39 stylized pedestrians on sidewalk loops, panic/flee, shootable,
  blast/vehicle knockdowns, minimap entities.
- **qa** (task-10): 73/73 checks passed, 0 console/page errors; real rocket collapse
  (4 rockets at different south ground columns → 73% damage, leveled), stairs, second
  building, traffic/pedestrians, driving/collision, settings, death/restart, 1280×800 and
  1920×1080 layouts verified. Findings M1 (thin debris members), M2 (debug close-range
  camera occlusion), L1 (render metrics, since fixed by lead), L2 (skyline/asphalt, since
  improved by lighting pass).
- **lighting-art** (task-11): sun moved south-west, stronger warm/cool fill, round soft
  fountain droplets, improved skyline silhouettes and haze.
- **Lead follow-ups:** removed invalid `vertexColors` from instanced building materials
  (root cause of black facades/debris), wired/verified local load-bearing collapse with
  physics, tuned collapse significance (no false collapse from one brick or one upper
  column), fixed Escape-after-P-resume pause bug, integrated NPCs, added scene render
  metrics, wrote README/QA/E2E, final build + commit.

## Final verification

- `npm run typecheck`: PASS
- `npx vitest run`: 90/90 tests, 18 files
- `npm run build`: PASS (Vite production bundle)
- `npm run test:e2e`: 29/29 checks, 0 console/page errors, 59.9 fps, 2,143 scene draw
  calls / 307,468 triangles after a full collapse with 771 debris bodies
- `node tests/qa/qa.mjs`: 73/73 checks, 0 console/page errors (final clean run)
- Real rocket playtest: 4 WRECKER rockets at different south ground columns of The
  Meridian → 191 chunks destroyed, 415 detached, 73% damage, `leveled=true`, both collapse
  objectives completed.

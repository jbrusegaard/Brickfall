# BRICKFALL QA Report

> Document type: reference for engineering triage. Reproduction sections are how-to guides.

## Summary

Final result: 73/73 boolean checks passed. No Critical or High functional defect was reproduced in the final clean run. Remaining findings are visual or observability issues.

The final run covered the current physics, instance-color, lighting, Escape, and stair fixes. Four real rockets damaged four different south ground columns of The Meridian. The building reached 73.13% damage and reported `collapsed: true` and `leveled: true`.

## Environment and evidence

| Item | Value |
|---|---|
| URL | http://127.0.0.1:5173 |
| Final run | 2026-12-31T18:00:41.554Z |
| Browser | Headless Google Chrome with Metal |
| Primary viewport | 1440x900 |
| Additional viewports | 1280x800 and 1920x1080 |
| Harness | [tests/qa/qa.mjs](/Users/jbrusegaard/Documents/github/brickfall/tests/qa/qa.mjs) |
| Machine-readable results | [qa-results.json](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/qa-results.json) |
| Captures | [screenshots/qa](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa) |
| Visual evidence receipt | [visual-evidence.json](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/visual-evidence.json) |

The harness uses the existing dev server. It does not start Vite or modify production files.

## Pass/fail matrix

| Area | Result | Evidence |
|---|---|---|
| Boot, title, loading, start, HUD | PASS | Title, canvas, pointer lock, three weapons, and HUD rendered. No console or page errors. |
| WASD, sprint, jump, wall collision | PASS | W moved 4.47 m. Sprint, jump, landing, and facade blocking passed. |
| The Meridian entrance and stairs | PASS | South door entered building 0. Stair walk reached y=4.6. Upper slab supported the player. |
| Second building entrance | PASS | Cinder Cafe entered as building 2. |
| Weapons, ammo, reload, hit marker | PASS | Slots 1/2/3, sidearm, rifle, reload, and armor hit marker passed. |
| Real rocket impacts and collapse | PASS | Four column impacts produced four explosions. Final Meridian damage was 0.731325 with `collapsed` and `leveled` true. |
| Debug explosion and collapse | PASS | Damage, collapse events, debris, objectives, notifications, chaos, combo, heat, and stats updated. |
| Collateral isolation | PASS | No other building had damage or collapse after the Meridian debug collapse. |
| Traffic and pedestrians | PASS | Traffic cars 14-23 moved. Twenty NPC entities were present. Pedestrians 1-20 moved. |
| Vehicle enter, drive, steer, brake, exit | PASS | Starting car accelerated to 54.37 km/h. Steering, skid, braking, and exit passed. Traffic car stealing passed. |
| Vehicle facade impact | PASS | Structure damage increased from 0 to 0.00120482. Car HP fell from 240 to 189.94. The car stayed intact. |
| Pause, resume, settings, death, restart | PASS | P, Escape, resume, pause button, audio, music, quality, sensitivity, respawn, and clean restart passed. |
| HUD hit targets and minimap | PASS | `#btn-audio` was the pointer hit target. HUD clicks worked when unlocked. Minimap coordinates updated. |
| 1280x800 and 1920x1080 layout | PASS | No page overflow or clipped measured HUD panels. |
| Frame production and finite memory | PASS with metric limit | FPS stayed near 60. `renderer.info` exposes only the final post-process pass. |

## Ranked findings

### Critical and High

No Critical or High functional bug was confirmed in the final run.

### Medium

| ID | Finding | Observed vs expected | Evidence |
|---|---|---|---|
| M1 | Collapse members can read as extreme spikes | Observed thin members extending far above the rubble. Expected plausible debris or clearly intended standing columns. | [12-rubble.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/12-rubble.png) |
| M2 | Close-range rocket camera can be occluded | Observed a foreground column filling much of the viewport. Expected a clear third-person aim view or a shorter camera boom. | [08-rocket-impact.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/08-rocket-impact.png) |

#### M1 reproduction

1. Start a clean game.
2. Teleport to `(0, 0, 36)` with yaw `0`.
3. Call `window.__BRICKFALL__.collapseBuilding(0)`.
4. Call `window.__BRICKFALL__.advance(6)`.
5. Capture the view.

Observed state: Meridian damage `0.931325`, `chunksDetached: 701`, and `activeDebris: 773`. Several thin members visually extend into the sky. The debug API does not expose per-body dimensions, so this is a visual finding rather than proof of a scaling error.

Expected: a readable rubble pile or intentional standing structure with plausible member dimensions.

#### M2 reproduction

1. Start a clean game and select weapon 3.
2. Teleport to `(-10.62, 0, 15.7)` with yaw `0`.
3. Set pitch to `0.075` with pointer lock active.
4. Fire one rocket and capture immediately.

Observed: the foreground teal column fills much of the frame. This reproduction uses debug positioning. Normal-play frequency is unverified.

Expected: camera collision keeps the player and aim target readable.

### Low

| ID | Finding | Observed vs expected | Evidence |
|---|---|---|---|
| L1 | Debug render metrics omit scene complexity | Observed `calls: 1` and `triangles: 2` in every sample. Expected total scene draw calls and triangles for budget checks. | [qa-results.json](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/qa-results.json) |
| L2 | Skyline and asphalt need visual polish | Observed flat rectangular distant towers and very dark asphalt. Expected more atmospheric silhouettes and readable road detail. | [01-title.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/01-title.png) and [02-playing-start.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/02-playing-start.png) |

L1 is source-confirmed. [Game.ts:963-972](/Users/jbrusegaard/Documents/github/brickfall/src/game/Game.ts#L963-L972) reads `renderer.info` after [RenderSystem.ts:199-201](/Users/jbrusegaard/Documents/github/brickfall/src/render/RenderSystem.ts#L199-L201) renders the final post-process quad. This does not indicate low frame rate.

## Visual critique

| Priority | Assessment | Evidence and action |
|---|---|---|
| Positive | The instance-color and lighting fixes are visible. Facades and debris retain color and remain legible. | Compare [02-playing-start.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/02-playing-start.png) with the earlier dark captures. |
| Medium | Collapse silhouettes need review for extreme thin members and camera occlusion. | Review M1 and M2 before art sign-off. |
| Low | Distant towers remain flat slabs with limited atmospheric separation. | Add subtle haze or silhouette variation while preserving the poster style. |
| Low | Asphalt and shadow areas remain dark, although the scene is usable. | Lift road detail slightly without losing golden-hour contrast. |
| Positive | The large Meridian sign was not visible over the final rubble pile. Small background signs remain visible. | Review [12-rubble.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/12-rubble.png) manually for any remaining decoration. |
| Positive | Title, pause, death, and HUD layouts preserve the print-poster aesthetic at all tested sizes. | Review [15-paused.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/15-paused.png), [16-dead.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/16-dead.png), [17-hud-1280.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/17-hud-1280.png), and [18-hud-1920.png](/Users/jbrusegaard/Documents/github/brickfall/screenshots/qa/18-hud-1920.png). |

## Performance

Five samples were taken in headless Chrome with Metal at 1920x1080.

| Metric | Observed |
|---|---|
| FPS range | 59.98 to 60.03 |
| `renderer.info.render.calls` | 1 in every sample |
| `renderer.info.render.triangles` | 2 in every sample |
| Geometries | 64 |
| Textures | 34 |
| Pixel ratio | 1 |
| Structural chunks | 5970 |
| JS heap range | 112,929,456 to 129,131,252 bytes |

These numbers do not establish total scene draw calls or hardware laptop performance. They show finite memory and stable headless frame production.

## What could not be verified

- Total scene draw calls and triangles. The current debug bridge exposes only the final post-process pass.
- Audible audio and music quality. The browser was muted. State toggles passed.
- NPC panic, shooting, knockdown, and vehicle-impact behavior. Presence and movement passed.
- Glass shatter, vehicle explosion chains, and every building staircase. These paths were not exercised.
- Entry to every building and upper floors of every building. The Meridian and Cinder Cafe were tested.
- Real rocket collapse on buildings other than The Meridian.
- Normal-play frequency of the close-range camera occlusion. The reproduction uses debug positioning.
- Hardware GPU performance on a physical laptop. Results are headless Metal only.
- Per-body debris dimensions. The debug API exposes debris counts but not body geometry.

## Re-run

```bash
cd /Users/jbrusegaard/Documents/github/brickfall
node tests/qa/qa.mjs
```

Use `BASE_URL` to select another reachable server. Use `CHROME_PATH` to select another Chrome binary. The script exits nonzero when a boolean check fails.

## Verification checklist

- [x] Full harness completed with 73/73 boolean checks passing.
- [x] Final screenshots were inspected at 1440x900, 1280x800, and 1920x1080.
- [x] Real rocket collapse and collateral isolation were checked independently of debug collapse.
- [x] Console and page error lists were empty.
- [ ] Total scene render complexity requires a separate renderer metric or profiler.
- [ ] Audible audio and extended NPC behavior require manual or additional tests.

## Post-QA addendum (lead)

- **L1 resolved after QA's final run.** `RenderSystem` now captures main-scene draw
  statistics before the fullscreen post quad resets `renderer.info`, exposed via
  `getPerformance()` as `sceneCalls` / `sceneTriangles` / `scenePoints` (plus `postCalls`
  / `postTriangles`). Final E2E measurement at 1440×900, headless Chrome/Metal, after a
  full Meridian collapse with 771 active debris bodies: **59.9 fps, 2,143 scene draw
  calls, 307,468 scene triangles, 1,272 points, 69 geometries, 42 textures**. The high
  call count comes mostly from individual decoration/sign/glass meshes; the low-quality
  preset reduces pixel ratio, shadow cost, debris cap, and post passes.
- **Final lead E2E:** 29/29 checks passed against the delivered build with 0 console/page
  errors, 90/90 unit tests passing, clean TypeScript, and a successful Vite production
  build. Screenshots 01–10 in `screenshots/` were refreshed after the final render pass.
- **M1 / M2** remain documented visual limitations (long slender members in the stylized
  debris pile; close-range debug teleport camera occlusion). No functional blockers.

# BRICKFALL — Design Document

> **Own the streets. Level the skyline.**
> A cel-shaded structural demolition sandbox set in a sun-baked harbor district at golden hour.

## Intent

BRICKFALL is a playable vertical slice of an open-city destruction game. The player is a
nameless trouble-shooter turned loose in a dense, populated nine-block district. They can
walk into any building, steal any car, shoot through windows and walls, and bring
load-bearing structures crashing to the ground. The city reacts through its people,
traffic, audio, and a chaos score that escalates with every collapse.

The experience should feel **weighty, legible, and stylish**: pseudo-realistic proportions
and physics filtered through graphic, hand-inked cel shading and a print-poster art
direction.

## Pillars

1. **Structural destruction you can read.** Buildings are load-bearing assemblies, not
   health bars. Columns carry floors; facades hang off the frame. Break the supports and
   the disconnected mass collapses progressively into tumbling rigid debris.
2. **Driving with inertia.** Cars have mass, suspension, tire grip, weight transfer, brake
   and handbrake behavior, and real collisions. Hitting a wall damages both the car and the
   wall; hitting a person or a building has consequences.
3. **Enter every building.** Ground-floor doorways open into furnished interiors. Stairs
   connect the floors, so a player can fight through a lobby, climb to the second floor, and
   plant a rocket in a load-bearing corner before jumping clear.
4. **A city that feels lived in.** Pedestrians, traffic, street lamps, traffic signals,
   neon signs, rooftop lettering, trees, awnings, hydrants, billboards, and distant
   skyline silhouettes make the district feel inhabited before the first shot.
5. **Pseudo-realistic cel shading.** Low-poly geometry with realistic proportions, a
   three-band toon light ramp, warm sun against cool teal shadows, ink outlines from a
   depth/color edge pass, subtle halftone grain, and a print-poster UI.

## Art Direction

- **Time of day:** golden hour. Deep teal sky overhead fading to burnt orange and pale gold
  at the horizon; long warm shadows; cool teal ambient fill.
- **Palette:** ink navy `#0d1620`, paper cream `#f4ecd9`, hazard orange `#ff5b35`, amber
  `#ffc24b`, cyan `#54d6cc`, brick red `#b54a36`, slate teal `#3c5a66`, ochre `#d99a45`.
- **Rendering:** stepped toon lighting, flat saturated materials with per-instance color
  variation, bold screen-space ink outlines, gentle posterization and paper grain, soft
  vignette. Explosions are saturated orange/amber with graphic smoke plumes and dust.
- **UI:** a hybrid of municipal demolition notice, vintage newspaper, and hazard tape.
  Heavy condensed display type (Bebas Neue), condensed UI text (Barlow Condensed), mono
  numerals (IBM Plex Mono), halftone textures, thick ink rules, offset paper shadows,
  diagonal hazard stripes. The 3D city remains visible behind the title screen.
- **Tone:** chaotic and stylish, not grim or gory. Civilians scatter and tumble; no blood.

## Core Loop

1. Start on the sidewalk facing **The Meridian**, a five-story landmark hotel.
2. Enter the lobby (objective 1), explore the interior, or climb the stairs.
3. Pick up weapons; use the WRECKER RPG on ground-floor columns. A building cut off from
   its ground anchors collapses floor by floor into debris and dust.
4. Steal the orange muscle car parked on the curb, drive through the district, ram street
   furniture and facades, or run traffic down.
5. Collapse any building (objective 2), then level The Meridian (objective 3).
6. Keep going: every chunk, collapse, car, glass pane, and pedestrian feeds the chaos
   score and combo multiplier; heat stars rise and decay over time.

## Controls

| Action | Input |
|---|---|
| Move | W A S D |
| Sprint | Shift |
| Jump | Space |
| Look / aim | Mouse (pointer lock) |
| Fire | Left mouse |
| Aim | Right mouse |
| Reload | R |
| Switch weapon | 1 / 2 / 3 or mouse wheel |
| Enter / exit vehicle | E |
| Drive | W / S throttle & brake, A / D steer, Space handbrake |
| Pause | Esc or P |

## Content Scope (Vertical Slice)

- **City:** 3×3 blocks, 14 enterable buildings (2–7 floors), central plaza with fountain,
  pocket parks, four perimeter roads, distant skyline ring, harbor haze.
- **Landmark:** The Meridian hotel (5 floors, 36×30 m footprint, lobby + interior rooms).
- **Other buildings:** Halcyon Tower (7 floors), Kestrel Bank (4 floors), Brick & Mortar
  Apartments (4 floors), Apex Garage (3 decks), and nine more shops/lofts/studios.
- **Weapons:** ROOK .45 sidearm, MARAUDER AR rifle, WRECKER RPG rocket launcher.
- **Vehicles:** 5 procedural car types, ~10–14 parked cars plus ~10–12 traffic cars; all
  stealable. Traffic AI follows lane loops.
- **People:** 30–45 pedestrians on sidewalk loops with idle, walk, panic, and down states.
- **Destruction:** all structural chunks destructible; connectivity-based progressive
  collapse; rigid debris; shatterable glass; vehicle explosions with chain reactions.
- **Audio:** fully procedural WebAudio — engine, tires, guns, reload, explosions, collapse
  rumble, glass, impacts, ambience, and a low-key adaptive music loop.
- **UI:** title screen, loading, HUD, minimap, objectives, chaos/combo, heat, notifications,
  pause/settings, death/respawn.

## Non-Goals

- No multiplayer, save system, story campaign, or mission scripting beyond the three
  objectives.
- No gore, ragdoll skeleton physics, or realistic human anatomy.
- No mobile touch controls (desktop keyboard + mouse is the target).
- No external art, audio, or font downloads at runtime; everything is bundled locally.

## Technical Approach

- **Stack:** Vite + TypeScript + Three.js, custom DOM/CSS UI, procedural WebAudio.
- **No external physics engine.** The structural collapse and vehicle dynamics are custom
  deterministic systems, tuned for game feel and testability:
  - *Structural physics:* contact-derived load graph (columns → slabs → walls), ground
    anchors, connected-component failure, progressive scheduled detachment, rigid-body
    debris with ground collisions and sleeping. Blast falloff and material multipliers.
  - *Vehicle physics:* rigid-body chassis with four raycast suspension springs, slip-angle
    tire forces, engine/brake torque, handbrake, weight transfer, and impulse-based
    collisions against chunks, cars, and the city boundary.
- **Rendering:** instanced structural chunks and debris, shared toon materials, custom
  fullscreen ink/grain post-process, pooled particle VFX. Target 60 fps at 1440×900 on a
  modern laptop GPU; a low-quality toggle reduces pixel ratio, shadows, and debris cap.
- **Fixed-step simulation** (1/60 s, clamped) decoupled from rendering; player, vehicles,
  debris, NPCs, and VFX update each frame with clamped delta.

## Definition of Done

- `npm run build` passes (TypeScript + Vite).
- Unit tests cover structural connectivity/collapse/raycast/blast and city data integrity.
- Browser E2E verifies: title → start, walking, entering a building, shooting, collapsing
  a building, entering a car, driving, hitting a wall, exiting, respawn/restart.
- Screenshots reviewed for art direction, legibility, and HUD polish at 1440×900 and
  1280×800.
- No console errors during normal play; no obvious physics explosions/NaNs; solid frame
  rate on the high preset.

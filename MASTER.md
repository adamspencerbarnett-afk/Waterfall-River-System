# Waterfall Lab — MASTER

Goal: a real-time waterfall and river water system that can be moved into other programs, plus a browser test bench for it: upper river → cliff with rocks → plunge pool → lower, gentler river between rocks.

Long-term goal (owner): use this water system to replace or modify the water in Atoms World (`World Engine`) once it works correctly here.

Authors: Adam Barnett and Claude (Anthropic), co-developers. MIT license (`LICENSE`, copyright Adam Barnett).

## Status (2026-12-02)
- Static site, ready for GitHub Pages: no build step, no install; three.js is copied into `vendor/three/`.
- Interface: top bar with drop-down menus (Water, Wind, Scene, View, Run, Help), glass style, own code in `lab/ui.js` + `lab/ui.css` (lil-gui removed).
- Consolidated: 21 source files → 6 (now 7 with the interface), 39 water settings → 15, 104 panel controls → 36. The simulation was carried over without changing its behaviour (old and new give identical results to the last bit with the same random numbers, see LOG).
- Working and checked by headless runs: river + falls, landing rules (water / rock / soil), wet look, cliff test features, solid terrain block, rock foam and spray that follow the current, wind with terrain shelter and random gusts up to 70 m/s, Atoms World camera, Atoms World river flow, wave and wind defaults.
- All checks are still frames and numbers; motion has only been reviewed by the owner in the live lab.
- Next: plan the port into Atoms World (see Known limits / next steps).

Run: `start.bat` (or `npm start`) → http://localhost:5173; nothing to install. Must be served over http (ES modules). On GitHub: Settings → Pages → deploy from branch `main`, root. `npm install` is only for `tools/shot.mjs` (puppeteer-core).
Checks: `npm run simtest [-- seconds]` (water system in Node, no browser: volume balance and timing in five conditions) · `npm run shot -- --t=70 --cams=overview,falls,river [--set=water.wind.speed=45,view.water=speed]` (headless Edge screenshots into `shots/`, console errors, stats; needs the server running; run from PowerShell, not Git Bash).

## Files (dependencies point downward only)
- `lab/app.js` — the app: renderer, world build, fixed-step loop (1/120 s, at most 4 steps per frame), rock editing. Every 250 ms it feeds the readout and redraws the controls from the settings.
- `lab/ui.js` + `lab/ui.css` — the interface, plain DOM: `buildUi(app, cameras)` makes the top bar, one drop-down panel per menu (one open at a time; it stays open while the scene is used), the play / pause button, the readout card (bottom right) and the hint line. Control kinds: slider with a typed value, switch, choice (joined buttons or pills), one-shot buttons. After a mouse press a control gives the keyboard back, so Space and W / E / R keep working. Style: translucent dark glass with blur, cyan accent, 15.5–16 px text. `window.lab` for the console and the tools (`lab.params`, `lab.water`, `lab.advance(s)`, `lab.setCamera(name)`).
- `lab/camera.js` — mouse camera ported from Atoms World (`World Engine/src/app.js`): right-drag orbit, middle-drag grab-pan, wheel zoom toward the pointer. Added here: a left-button or one-finger drag also orbits unless the pointer is on the rock gizmo; a left click without a drag selects a rock.
- `lab/scene.js` — three.js objects of the test scene: `TerrainMesh` (ground closed into a block) and `RockSet` (built-in noise rocks, optional scanned models, baking rocks into the grid).
- `lab/terrain.js` — pure data, runs in Node: `Terrain` (generates the grid: cliff, pool, ledge, shelf; source cells), `rockLayout`, seeded noise.
- `water/WaterView.js` — three.js drawing of a `WaterSim`: `WaterView` (surface, edge curtain, droplets, mist) and `WetMap` (wet look for any MeshStandardMaterial). Also exports `gridGeometry`, `perimeterCells`.
- `water/WaterSim.js` — the simulation, no dependencies: `Grid`, `WaterSim`, `WATER_DEFAULTS`; inside it `ShallowWater`, `Droplets`, `Mist`, `Wind`.
- `tools/simtest.mjs`, `tools/shot.mjs` — the two checks. `index.html` (page shell + import map to `vendor/three/`), `serve.mjs` (static server, no dependencies), `start.bat` (Windows launcher), `.nojekyll` (GitHub Pages serves the files as they are), `media/waterfall-lab.png` (the picture at the top of README).
- `vendor/three/` — the three.js 0.187.0 files in use, copied unchanged with their licence. The FBX loader is fetched only when the optional rock scans exist.

The `water/` folder is the part meant to be copied elsewhere; nothing in it refers to `lab/`. README shows how to use it.

## Settings
- `WATER_DEFAULTS` (in `WaterSim.js`) are the only water settings: `flow`, `friction`, `freeFall`, `foam`, `spray`, `mist`, `waves`, `wind.{speed, dir, gusts, gust}`, `gravity`, `dropletVolume`, `maxDroplets`, `maxMist`. The object given to `WaterSim` is read every step.
- `foam` scales all three foam sources (rapids, rocks, landings); `spray` scales rock spray, wind-torn spray and (up to 1) the chance that a landing on rock bounces.
- Everything else that used to be a setting is a named constant at the top of `WaterSim.js` (values unchanged): `SWIRL` 0.3, `MAX_SPEED` 14, `DETACH_DROP` 0.15, `MIN_FALL` 0.6, `POOL` 0.12, `WEIR` 0.3, `FOAM_RATE` 0.6, `FOAM_FROUDE` 1.7, `FOAM_DECAY` 0.6, `FOAM_IMPACT` 0.02, `SPRAY_SPEED` 1.8, `WET_DRY` 25, `SEEP` 0.02, `DRAG` 0.12, `TURBULENCE` 2.5, `WIND_GRIP` 0.02, `WIND_BULK` 12. Velocity advection is always on. `FOAM_SLOPE` 0.3 is in the surface shader.
- Lab scene settings: `TERRAIN_DEFAULTS`, `ROCK_DEFAULTS` in `lab/terrain.js` (the panel shows a few of them; the rest are edited in code).

## Method (decisions)
Hybrid, the standard real-time approach (Chentanez & Müller 2010 style):
- Rivers and pool: shallow-water heightfield, virtual-pipes model, depth-proportional pipe area, semi-implicit bed friction.
- Free fall: where the water surface drops more than `DETACH_DROP` per cell, the face discharges at critical flow and the volume leaves as droplets; they deposit volume and foam where they land. Volume is conserved end to end (readout "balance error"). 0.15 makes slopes over about 31° leave as droplets, so the 38° ledge is droplets, not a sheet.
- Momentum (`ShallowWater._momentum`): semi-Lagrangian self-advection of face velocities + vorticity confinement, written back as flux corrections so volume stays exact. What was needed for stability: staggered (face) velocities, sampled velocity capped at Froude 3, no advection in films under 5–15 cm, dry faces ignored (free-slip), no flux up a wall. `SWIRL` above ~1 makes the water boil. Not used: pressure projection (depth already plays that role in shallow water).
- Rocks: meshes are rasterised top-down into `grid.height` (`Grid.stampTriangles`), so the water flows around them.
- Look of the water (`WaterView` surface shader): follows surface slope and depth. Level = clear stream; steeper = white streaks (from `FOAM_SLOPE`, fully white 1.0 above); a thin film on a near-vertical face and the mesh that only bridges a free-fall drop are not drawn as sheets.
- Crest of a fall: at a true lip (cell with at least 12 cm of water and a detached out-face, not itself fed by a fall above) the sheet bends over the edge down onto the rock of the next cell (at most 0.75 m below the lip's bed), drawn white and thinning out where the droplets take over. `WEIR` sets how deep the water stands at the lip (0.3 = about twice as deep as 1.0).
- Wet rock: `river.wet` per cell (1 under water, raised by droplets passing over, landings and mist, dries over `WET_DRY` s). `WetMap` turns it plus the nearby water level into a texture read through a noise warp (ragged outlines, not grid-shaped); rock darkens and goes glossy, soil goes damp and dull.
- Landings (`Droplets.step`): classed by what is hit. Water (≥ 12 cm) soaks in. Rock bounces a hard hit (> 3.5 m/s) as spray, and a spent drop becomes runoff that slides downhill in low skips and comes to rest on flat rock. Soil gets at most one small dull splash, then soaks in. Volume kept throughout; soaks in after 24 hops. Mist per landing: water > rock >> soil. A droplet flying sideways into a wall or boulder face splatters, wets it and falls down it.
- Rocks in the river (`ShallowWater.step`, part 5): droplets and foam follow the current, not the rock. A drop into standing water less than `MIN_FALL` below is a pour-over and makes no droplets: deep water keeps flowing in the heightfield, a film has its volume put straight into the water below as foam. Foam is made where the current strikes or streams past a rock or races over a shallow one, growing with speed, and is carried downstream as a wake. Above `SPRAY_SPEED` approach speed part of the water is thrown up as spray: droplets a third of a fall droplet, drawn smaller, launched with the water's own speed and heading (over a low rock, back and up off a tall one).
- Wind (`Wind`): Atoms World's weather terms. `speed` m/s; `dir` degrees as the heading it blows toward with (cos, sin) in x/z (in the lab 90 = downstream, 270 = up into the falls, 0/180 across). Defaults are Atoms World's default weather: 4 m/s toward 35°, gusts off, gust 0.35. Terrain shapes it through two per-cell heights rebuilt when direction or terrain changes: `lee` (wind shadow behind higher ground: a quarter speed, churning) and `wall` (wind running into ground ahead slows and turns upward); it is slower near the ground. Gusts are a random field, not a repeating wave: two drifting layers of tiling smooth noise, a field-wide surge using Atoms World's three-sine mix, and per-droplet kicks; the swing grows with wind speed (at 0.35: about ±17 % and ±5° in a breeze, ±50 % and ±20° from 45 m/s). Airborne droplets are dragged toward the local air velocity at `WIND_GRIP` × wind speed per second, divided by 1 + (droplets in the column) / `WIND_BULK`, so the body of a heavy fall keeps falling while fringes and spray are carried off. Mist rides the air. Above ~9 m/s just over the water, spray is torn off open water (volume kept) with mist and whitecap foam, and falling water sheds mist.
- River flow and waves use Atoms World's values (read from World Engine `src/liquid.js`, `sim.js`, `render.js`, `index.html`). Flow: its "Flow of every spring" defaults to 0.5×, and a spring there feeds 0.96 m³/s per metre of river width at 1×, so the default `flow` is 2.88 m³/s for the 6 m wide upper river. Waves: `waves` is its "Surface wave amount" (0.35 there; the lab default is 1 by the owner's choice, 2026-12-02); the shader uses its ripple model unchanged (its tile generator; three drifting samples 11.8 / 5.9 / 2.4 m across; the field rides the current at its real speed up to 3.5 m/s plus 1.8 % of the wind, cross-faded over a 2.4 s cycle; strength 0.30 + 0.40 × speed (to 3 m/s) + wind term, faded in shallow water).
- Soil soaks up spray: on soil cells water of 8 cm or less that touches no deeper water drains at `SEEP` m/s (counted in the outflow and the balance). River margins are untouched.
- Not hollow: terrain is closed into a block (`TerrainMesh`); the water has a filled side sheet where the grid edge cuts it (curtain in `WaterView`); under water the scene gets fog and the surface is shaded from below; the camera cannot go under the ground.
- Test features on the cliff (`TERRAIN_DEFAULTS`): `ledgeSide/ledgeOut/ledgeAngle` = chute sticking out at the top of one side; `bench/benchLevel/benchOut` = shelf part-way down the other side; middle third is a plain free fall. `cliffCount` boulders are stuck on the face.

## World conventions
Metres, y up. In the lab the river flows along +Z, X is across. Grid cell (i, k), index `k*nx+i`, default 96×256 @ 0.25 m. `grid.ground` = bare ground, `grid.height` = ground + rocks (what the water collides with), `grid.soil` = 0 rock … 1 soil. Water leaves the grid over the +z edge; the other edges are walls.

## Repository
- Published: https://github.com/adamspencerbarnett-afk/Waterfall-River-System, branch `main`; live demo on GitHub Pages at https://adamspencerbarnett-afk.github.io/Waterfall-River-System/. `README.md` is the public front page (use, settings, credits); this file is the design record; `LOG.md` the dated work log.
- Tracked: `index.html`, `serve.mjs`, `start.bat`, `package.json`, `package-lock.json`, `LICENSE`, `water/`, `lab/`, `tools/`, `vendor/`, `media/`, the three docs, `.gitignore`, `.gitattributes`, `.nojekyll`.
- Not tracked (`.gitignore`): `node_modules/`; `shots/` (tool output); `assets/rocks/` (licensed Megascans scans from the owner's local model library: do not publish unless the licence and the repository's visibility allow it; the lab falls back to built-in rocks without them); `archive/`.
- `archive/` (local only): `v1/` = the code before the consolidation (the 21 source files, old tools, old docs, the unused cliff model) with a note on what was removed; `shots/`, `session-tests/`, `review-screenshots/` = past test images and scripts.
- Credit rule: copied or ported code and the methods used are credited in the file header where they are used and in README "Credits".

## Removed in the consolidation (all in `archive/v1/`)
- Particle reference solver (Clavet double-density relaxation; `ParticleFluid`, `PBFSolver`) and the solver registry / solver contract: it was only a cross-check and ignored wind.
- Water display modes froude and vorticity; collision-heightfield wireframe; terrain wireframe; settings export / import; save-screenshot button; cliff shoulder rocks (`cliffFlanks`, placement looked wrong) and the cliff model; cameras `side` and `section`.
- Panel controls for constants (see Settings) and for most terrain and rock numbers.

## Known limits / next steps
- Runs on the CPU: about 7.5 ms/step in calm air at 96×256 with ~18k droplets, about 10 ms with the default 4 m/s wind (wind sampling per droplet and mist puff costs 3–4 ms), 12–16 ms in hurricanes. A GPU ping-pong-texture layout is the path to finer grids; the droplet coupling (detach / deposit) is what makes that port non-trivial.
- One open edge only (+z); other programs may need outflow on any edge or none.
- With advection on, the lower river runs ~20 % slower and deeper than the plain pipes model (rockless test: 1.55 vs 1.96 m/s); cause not pinned down (numerical dissipation over the bumpy bed is the likely one). Compensate with `friction`.
- Heightfield cannot represent overhangs; rocks act as their top surface.
- Water mesh shows a thin skirt on steep rock sides (surface interpolated between wet and dry cells); white saw-teeth where the surface meets some rocks and the pool shoreline, and a blade-shaped sliver beside one bank rock (cause not found; fall crests ruled out).
- Short white stubs (~0.5 m) beside the two lip boulders where a lip drops straight onto deeper water; streaks on the angled ledge are coarse.
- Wind: at 58 m/s blowing upstream the droplet count nears the 60k pool; wind does not push the heightfield water, there is no rain, mist does not collide with terrain; lee slope, updraft and spray-onset constants are hand-picked. The lip makes a dense white patch of mist before gusts break it up.
- Hand-picked constants inside the step functions (not named at the top): runoff on rock (gain, keep, rest speed), rock foam and spray shape factors, mist chances per landing kind.
- Wetness is a top-down map: a vertical wall is wet per column, not per height, and an overhang cannot be dry underneath.
- Underwater view is fog + a shaded underside only (no refraction, caustics or light shafts).
- Droplets are drawn as soft points → upgrade: screen-space fluid rendering.
- Not exercised by the automated checks: dragging a rock with the gizmo; touch input; browsers other than Edge (the glass blur and slider styling have Firefox rules but were not seen there).
- Phones: one finger orbits, but there is no pinch zoom or two-finger pan, and the CPU cost is high for a phone.
- The page asks once for the optional rock scans; where they are absent (GitHub Pages) the browser logs one 404 line for that request.
- Port to Atoms World: not started. Read so far in `World Engine/src` (read only): camera (`app.js`), weather and wind (`sim.js` `windAt`, `gustAt`, `defaultWeather`), liquid settings (`liquid.js`), the river surface shader and ripple tile (`render.js`), and the outline of its water model (`sim.js` `Water`: inlet rate, spills handed to `falls.js`). Not read: `falls.js` (its existing waterfall particles, which already take weather wind), how `Water` stores and meshes its surface. The grid and scale differences between the two water models still have to be measured before a port is planned.
- Not ported from Atoms World's liquid settings: optics (tint, clarity, roughness 0.7, reflection, refraction 1.5) and foam response (0 there by default).

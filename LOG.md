# LOG

## 2026-12-02 — environment setup
- Task: build the waterfall research/test page.
- Created: index.html, serve.mjs, start.bat, package.json (three 0.187, puppeteer-core), src/{sim,view,solvers,core}, tools/{simtest,shot}.mjs, assets/rocks (5 Megascans rocks from the local model library).
- Decisions: hybrid heightfield + ballistic fall particles as primary method; CPU particle fluid as reference; rocks baked into collision heightfield; pools prefilled on reset; foam threshold Froude 1.7 (uniform flow ~1.4).
- Verified: simtest PASS (balance error ~1e-4 m3 of 120); headless Edge on RTX 3090: hybrid 60 fps, ~4 ms/step, no console errors; particle solver ~19 fps at 16k.
- Not verified: rock gizmo editing, GUI import/export/screenshot buttons.
- Next: momentum-advecting SWE; screen-space fluid rendering; WebGPU particle solver.

## 2026-12-02 — launcher + momentum terms from fluid tutorial
- start.bat: starts server if port 5173 is free, waits, opens Edge app window (fallback default browser). Fresh-start path not tested (server was already up).
- ShallowWater: added `_momentum` (semi-Lagrangian face-velocity advection + vorticity confinement), params `swe.advection` (1), `swe.vorticity` (0.3), water display mode `vorticity`. Files: sim/ShallowWater.js, core/params.js, core/Gui.js, view/WaterSurfaceView.js.
- Decisions: cell-centred version and vorticity 1.5 were unstable (grid noise, depth spikes to 7 m) → staggered faces, Froude-3 cap, thin-film fade, free-slip sampling, flux correction instead of overwrite.
- Verified: simtest PASS (balance ~3e-4 m3, max depth 1.56 m); browser 80 s run stable, wakes behind rocks visible in vorticity view, no console errors, ~6.4 ms/step.
- Open: river ~20% slower with advection on (cause unconfirmed). shot.mjs fails to launch Edge from Git Bash; run it from PowerShell.
- Next: GPU port of the heightfield solver; hi-res foam field; screen-space fluid rendering.

## 2026-12-02 — Atoms World mouse camera
- Task: adapt the World Engine "Atoms World" mouse controls to the lab.
- Files: src/core/CameraRig.js (new), src/core/App.js (OrbitControls removed; `surfaceAt`, `pickSurface`).
- Decisions: mouse only; keyboard movement and fly mode not ported (key clash with gizmo W/E/R). Zoom limits rescaled for the 64 m world (0.3–220 m, floor 1 m).
- Verified (headless Edge, real mouse events): zoom keeps the cursor point within 0.1 px; grab-pan lands the grabbed point exactly on the cursor; right-drag orbits without moving the pivot; left click still selects rocks; no console errors.
- Not verified: trackpad pinch/gestures; gizmo drag together with the new camera.
- Next: optional WASD/fly camera on non-clashing keys.

## 2026-12-02 — fall-to-river connection, wet look, cliff features, solid water/ground
- Task (user review of screenshots): remove the flat sheet on the cliff face, wet look on the back wall and splash areas, foam by slope and depth, rocks + ledge on the cliff, water/ground not hollow.
- Files: sim/{ShallowWater,FallParticles,Heightfield,rockLayout}.js, view/{WaterSurfaceView,TerrainView,RockSet}.js, view/WetMap.js (new), solvers/HybridSolver.js, core/{App,CameraRig,params,Gui}.js. New cameras: cliff, lip, section.
- Decisions: wetness as a top-down per-cell field shared by terrain and rock materials; free-fall edge taken from the solver's detach flags; films under 3 cm are wet rock, not a water surface; splash = particle bounce (volume kept); terrain closed into a block and water given a side sheet rather than a volumetric water body.
- Bugs hit: detail noise smeared into contour bands on fast water (cause: streak pattern rotated with the local slope direction; fixed with two fixed-axis patterns); a backtick inside a shader comment broke the module.
- Verified (headless Edge, 60-95 s runs): simtest PASS; balance error ~-5e-4 m3; no console errors; hybrid ~7 ms/step, 45-60 fps; particle solver still runs; views checked by screenshot: lip, front, shelf, pool, cross-section, from below, under water, detach off.
- Open: small saw-teeth on the pool shoreline (cause not found); streaks on the chute are coarse; step cost reads ~0.5 ms higher than before in the browser (not seen in simtest).
- Next: read Atoms World's water code and plan the port; screen-space rendering for the fall particles.

## 2026-12-02 — default tweaks from user review
- Defaults: `fall.mist` 1, `fall.splash` 1, `swe.weirCoef` 0.3 (slider minimum lowered to 0.1). `view.particleSize` was already 0.2.
- Foam at the foot of the falls: shader now saturates heavy foam softly and breaks it with a slow churn noise (WaterSurfaceView), so the patch shifts instead of staying solid white.
- Verified: simtest PASS; two pool screenshots 3 s apart show the foam outline changing; the centre is still solid white (mist pool sits at its 6000 cap).
- Next: unchanged (read Atoms World water code, plan the port).

## 2026-12-02 — no flat water on the shelf and ledge
- Task (user screenshot): flat water on the shelf and on the angled ledge; wanted particles bouncing with thick mist instead.
- Cause: shelf = landed particles soaked into the heightfield and pooled (deeper than the 12 cm bounce limit, made worse by `weirCoef` 0.3); ledge = 38 deg is below the old free-fall threshold (`detachDrop` 0.45 m/cell ~ 61 deg), so it ran as a heightfield sheet.
- Files: sim/FallParticles.js (hops, downhill skipping, mist replace-when-full), solvers/HybridSolver.js (rock mist, mist wetting every 4th step), core/params.js (`detachDrop` 0.15, `maxMist` 14000).
- Verified (headless Edge, 60 s): shelf max depth 0.035 m, ledge 0 m (both showed sheets before); balance error -4.5e-4 m3; no console errors; simtest PASS.
- Cost: ~20k fall particles (was ~16k), ~9k mist (was 6k), ~7-8 ms/step, 50-57 fps headless. Side effect: a few droplets now spray off rocks in the lower river (~200 particles).
- Next: unchanged.

## 2026-12-02 — crest of the falls no longer hollow
- Task (user screenshots): at the top of the falls the water slab ended in mid-air with a gap under it.
- Cause: the overfall sheet was carried straight out past the lip (15 cm droop) and faded; with `weirCoef` 0.3 the lip water is ~0.5 m deep, so its edge floated above the rock.
- Fix (view/WaterSurfaceView.js only): sheet now bends over a true lip down onto the next cell's rock (max 0.75 m below lip bed), solid white, thinning toward the bottom; `lip` flag in aux.b; crest exemption from the steep-sheet fade limited to the lip-to-next-cell strip.
- Verified by screenshot (level with the lip, from below, front; with and without particles): no gap under the lip. simtest PASS, no console errors, ~7 ms/step, ~50 fps headless (one run read 25-30 fps with other Edge processes busy; a repeat was back at 54).
- Open: short white stubs (~0.5 m) remain beside the two lip boulders where a lip drops straight onto deeper water.
- Next: unchanged.

## 2026-12-02 — square wet patches and puddles on land
- Task (user screenshot): dark square patches with small puddles on the grass beside the falls.
- Cause: stray droplets soaked in and pooled in hollows; each puddle cell then spread a "waterline" over a 5x5 block of cells (square max-dilation in WetMap), drawn as dark glossy rock.
- Files: view/WetMap.js (rewritten: rounded depth-scaled spread, noise-warped lookup, soil look, bank channel), sim/ShallowWater.js (`seep`, `volSeep`), solvers/HybridSolver.js + tools/simtest.mjs (balance), core/{params,Gui,App}.js.
- Verified (headless Edge, 120 s): 0 puddle cells on land, wet patches irregular; seep 0.42 m3 of 361 in; outflow ~3 m3/s as before; balance error -9e-4 m3; simtest PASS; no console errors.
- Next: unchanged.

## 2026-12-02 — droplets no longer dance on flat ground
- Task (user screenshot): spent droplets lingered and bounced around on the grass like little balls; bounce on rocks, shelves and boulders and the wet marks had to stay.
- Cause: every spent droplet on a film or dry ground was re-launched at >= 2 m/s for up to 24 hops, whatever the surface or slope.
- Files: sim/FallParticles.js (landing kinds water / rock / soil, slope-driven runoff, one dull splash on soil), solvers/HybridSolver.js (`_land` takes `kind`; mist chance 0.26 / 0.2 / 0.04).
- Verified (headless Edge, 90 s): 34 bounced particles over soil vs 10,078 over rock; shelf max depth 0.013 m, ledge 0 m; 380 wet cells on land, 0 puddle cells; balance error -6.8e-4 m3; ~19.6k fall particles, ~8.9k mist, 7.2-7.8 ms/step, 42-48 fps; no console errors; simtest PASS. Screenshots: bank, shelf, front, ledge.
- Open: runoff constants (gain 4, keep 0.75, rest speed 0.35 m/s) are hand-picked, not exposed in the GUI; a few droplets still fly wide of the falls after bouncing off the cliff rocks.
- Next: unchanged (read Atoms World water code, plan the port).

## 2026-12-02 — river rocks: spray and foam follow the current
- Task (user screenshot): droplets popping off rocks in the lower river did not match the river's flow; wanted particles, speed and foam around rocks to follow the water.
- Cause (measured): 49 cells of ~3 cm film on rock shoulders counted as free falls and launched ~120 droplets sideways at >= sqrt(g d), whatever the current was doing; foam beside rocks was near zero (mean 0.024).
- Files: sim/ShallowWater.js (pour-over rule, rock foam, rock spray), view/WaterSurfaceView.js (crest only at lips >= 12 cm), view/PointsView.js + solvers/HybridSolver.js (droplet size from volume), core/{params,Gui}.js (`swe.minFall`, `swe.rockFoam`, `fall.rockSpray`, `fall.spraySpeed`).
- Decisions: films pouring < 0.6 m into water transfer their volume directly (running them in the heightfield drew spikes and read 14 m/s); deep overflow stays heightfield (as a weir it backed the river up at high flow); approach speed read up to two cells upstream because the cell against a rock is stalled.
- Verified (headless Edge): default flow 3 m3/s: foam beside rocks 0.21 (was 0.024), 56 spray droplets in the lower river; flow 10 m3/s: 180 droplets, foam pillows and wakes; balance error -4.8e-4 / -3.4e-4 m3; falls, lip crest and cliff unchanged by screenshot; simtest PASS (+~0.1 ms/step); no console errors.
- Not verified: motion (still frames only); frame rate read 22-45 fps across runs with step cost 7.5-9 ms at default flow, so any slowdown is within run-to-run noise.
- Open: white saw-teeth where the surface meets some rocks and a blade beside one bank rock (older shoreline issue, not caused by crests); spray thresholds are hand-picked.
- Next: unchanged.

## 2026-12-02 — wind and hurricanes
- Task: see how water particles are blown and land in high winds from different angles (Atoms World has hurricanes).
- Files: sim/Wind.js (new), sim/FallParticles.js (wind drag, thick-water resistance, wall hits, mist in wind), solvers/HybridSolver.js, core/{params,Gui,App}.js (`wind` group, Wind folder with speed and direction presets, direction arrow above the lip), tools/simtest.mjs (two 45 m/s runs).
- Decisions: same units and direction convention as Atoms World's weather (read from its app.js / sim.js); terrain shelter and wall updraft from two precomputed per-cell heights; grip divided by column crowding because treating every droplet as a lone raindrop held the whole fall against the cliff and filled the particle pool at 33 m/s upstream.
- Verified (headless Edge): 33 m/s across / downstream / upstream and 58 m/s upstream / across, plus a 20 m/s quartering gale, by screenshot and stats; balance error -4e-4 to -1e-3 m3; calm run unchanged (19.2k particles, 7.4-7.7 ms/step); simtest PASS including both wind runs; no console errors.
- Numbers: wet bank cells 490 calm, ~2000 at 20 m/s, 4000-4500 at 33, 7700 at 58 across; water blown off the map ~2 m3 over 50 s at 33 m/s, ~27 m3 in 15 s at 58 across; particles 32k at 33 upstream, 52k at 58 upstream (pool cap 60k).
- Cost: wind on adds ~3-4 ms/step at the same particle count (10-11.5 ms at 20 m/s; 12-16 ms in hurricanes), 20-28 fps headless.
- Not verified: motion (still frames only); the Wind folder controls by hand; the particle solver ignores wind.
- Open: at 58 m/s upstream the particle pool nears its cap; wind constants (lee slope 0.35, updraft 0.6, tear speed 9 m/s) are hand-picked; mist does not collide with terrain.
- Next: unchanged (read Atoms World water code, plan the port; its falls.js already takes weather wind).

## 2026-12-02 — random gusts
- Task (user screenshot): blown mist and spray gathered into regular clumps and streaks in high wind; wanted gusts randomised, swinging further both ways as wind rises, without going flat at low wind.
- Cause: gusts were one repeating wave 14 m long, so mist bunched at evenly spaced fronts; beyond the map edge the wind had no gusts, so the bunches drifted on as fixed blobs.
- Files: sim/Wind.js (random gust field, speed-scaled swing, sideways and lift components, per-droplet kicks, open-air sampling), sim/FallParticles.js (mist uses the gust field off the map), core/{params,Gui}.js (label and comment).
- Verified: node measurement over 60 s per speed (gusts 0.35): speed factor 0.83-1.16 / heading +-5 deg at 5 m/s, 0.77-1.23 / +-8 at 20, 0.62-1.39 / +-14 at 33, 0.50-1.50 / +-20 at 45-70; strongest repeat of the gust series ~0.3 (0.49 at 70 m/s) against 1.0 for a periodic wave. Headless Edge: 45 m/s plume ragged and different 3 s later, 12 m/s still gives moving mist trails; balance error -4e-4 to -7e-4 m3; simtest PASS; no console errors.
- Not verified: motion (still frames only). Step cost with wind on read 10.5-11 ms at 12-45 m/s, about the same as before this change.
- Open: at 70 m/s the squall layer repeats more (its tile passes quickly); the lip still makes a dense white patch of mist before it breaks up.
- Next: unchanged.

## 2026-12-02 — Atoms World river flow and wave defaults
- Task: check Atoms World's water settings and give the lab's rivers the same defaults for flow, currents and wave speeds (not the falls work), to see how that flow looks here.
- Found in World Engine (read only): river settings that drive motion are "Flow of every spring" 0.5x (0.25-2) and "Surface wave amount" 0.35x (0-1.5); no current-speed setting (velocity comes out of its cell exchange). Its other liquid settings are optics: clear preset, tint #1d564f, foam tint #ddeae7, clarity 1, roughness 0.7, reflection 1, refraction 1.5, foam response 0.
- Files: view/rippleTexture.js (new, ported generator), view/WaterSurfaceView.js (Atoms ripple model replaces the lab's noise on the surface normal), solvers/HybridSolver.js (uMotion, uWind), core/params.js (`source.flowRate` 3.0 -> 2.88, new `liquid.motion` 0.35), core/Gui.js (Source: "Atoms World flow (x)", "Atoms World surface wave amount (x)").
- Decisions: matched flow per metre of river width (0.48 m2/s at 0.5x), since the rivers differ in size (about 28 m there, 6 m here); optics and foam response left as they are in the lab.
- Verified (headless Edge, 60 s): no shader or console errors; currents unchanged by the 4 % flow change (upper river median 1.0 m/s, lower 1.4, 90th percentile 2.05); screenshots at wave amount 0.35, 1.5 and 0; lip and falls unchanged; simtest PASS.
- Not verified: motion (still frames only); a side-by-side with Atoms World itself (not run).
- Next: unchanged.

## 2026-12-02 — Atoms World default wind
- Task: set the lab's wind to Atoms World's default so the falls can be seen at that default.
- Found (World Engine sim.js defaultWeather, index.html): wind 4 m/s, dir 35 deg, gusts off, gust 0.35.
- Files: core/params.js (`wind.speed` 0 -> 4, `wind.dir` 90 -> 35, `wind.gusts` now on/off = false, new `wind.gust` 0.35), sim/Wind.js, core/Gui.js (gusts checkbox, gust strength slider, "Atoms World default" presets).
- Verified (headless Edge, 60 s): falls look as in calm air with the mist leaning toward +x; 18.5k particles, no water blown off the map, balance error -5e-4 m3; simtest PASS; no console errors.
- Cost: wind is now on by default, so the default step cost is ~9.7-10.5 ms (was ~7.5 in calm air), 21-25 fps headless.
- Not verified: motion (still frames only).
- Next: unchanged.

## 2026-12-02 — Repository preparation
- Task: update the master plan and log, prepare the project for a GitHub repository, move past test images and test items into an archive folder that stays out of the repository.
- Files: new `.gitignore`, `.gitattributes`, `README.md`; MASTER.md (long-term goal, Status, Repository section, run steps, known limits refreshed, Atoms World reading status); LOG.md (this entry; a local drive path removed from the first entry and from MASTER.md).
- Archive (`archive/`, ignored by git): `shots/` (the 12 screenshots that were in the project), `session-tests/` (probe scripts and screenshots from the working sessions, copied from the temp scratchpad), `review-screenshots/` (the user's 9 review images).
- Decisions: `assets/rocks/` is ignored by default because the scans are licensed Megascans assets; one line in `.gitignore` turns that off. The lab runs without them (procedural rocks). No licence file added. `git init` on `main` only: nothing committed, no remote, nothing pushed.
- Verified: dry-run add lists 33 files (docs, index.html, serve.mjs, start.bat, package files, src/, tools/); `archive/`, `assets/`, `node_modules/` reported as ignored; no local drive paths or personal details in tracked files except the default Edge install path in tools/shot.mjs; simtest PASS (calm, two 45 m/s wind runs, particle solver).
- Not verified: a fresh clone + `npm install` + run on another machine.
- Next: owner picks public or private and a licence, then first commit and push; after that, plan the Atoms World port.

## 2026-12-02 — Consolidation into a portable water system, MIT license
- Task (owner): clean up and consolidate into fewer files with a clean architecture; remove unneeded and unused files; a "native" Waterfall and River system (our own functions, credit where anything is ported) that is easy to move into other programs; keep only the settings that make a difference; add Adam Barnett as co-developer with Claude; check everything works for a GitHub upload under MIT; move the older files to the archive.
- New layout: `water/WaterSim.js` (simulation, no dependencies: Grid, WaterSim, and inside it ShallowWater, Droplets, Mist, Wind), `water/WaterView.js` (three.js drawing: WaterView, WetMap), `lab/app.js`, `lab/scene.js`, `lab/terrain.js`, `lab/camera.js`, `tools/simtest.mjs`, `tools/shot.mjs`. 21 source files → 6.
- Settings: 39 water settings → 15 (`WATER_DEFAULTS`). `foam` and `spray` each replace three separate amounts. The rest became named constants at the top of WaterSim.js with unchanged values. Panel: 104 controls → 36.
- Removed (kept in `archive/v1/`): particle reference solver and solver registry, froude / vorticity views, collision and terrain wireframes, settings export / import, save-screenshot, cliff shoulder rocks and the cliff model, two camera presets, the unused particle `age` array.
- Added: `LICENSE` (MIT, copyright 2026 Adam Barnett); authorship line in every source file; README rewritten (how to use `water/` in another program, settings table, credits for every method and ported part); package.json (version 1.0.0, license, author, contributor, puppeteer-core moved to devDependencies); serve.mjs answers HEAD without reading the file; the lab asks once whether the optional rock scans exist before loading them.
- Renames for the portable API: `hf.h / base / bank` → `grid.height / ground / soil`; fall particles → droplets; `lab.solver` → `lab.water`; params now `lab.params.{water, terrain, rocks, view, run}`.
- Verified:
  - Old and new simulation run side by side with the same seeded random numbers and stand-in rocks, 40 s each, in four conditions (default; 45 m/s into the falls with gusts; calm at flow 10; no free fall): every array identical (depth, velocity, foam, wetness, droplets, mist, volume counters). Script kept as `archive/session-tests/v2-ab.mjs` (it compared against `src/` before that moved to `archive/v1/`).
  - `npm run simtest`: PASS in five conditions, balance error about -2.4e-4 m3 of 86 m3.
  - Headless Edge on the new lab, 70 s: no console errors, 58 rocks, 4 scanned models, 18.5k droplets, 10.0 ms/step, balance error -6e-4 m3; screenshots overview / falls / river / lip looked as before the change.
  - Controls script (`archive/session-tests/v2-interact.mjs`): hurricane with gusts, speed and foam views, surface-only mode, add / select / remove rock, re-place rocks, rebuild with a 7 m cliff and no ledge or shelf, under-water camera (fog on), reset all settings, pause and single step: all behaved, no console errors.
  - Clean copy of only the files git would upload (19 files), fresh `npm install`, no rock scans: simtest PASS; lab ran with built-in rocks, no console errors.
- Not verified: dragging a rock with the gizmo and clicking the panel widgets by hand; motion (still frames only); a real clone from GitHub (nothing is committed or pushed yet).
- Blocker: none. `git init` on `main` only; no commit, no remote.
- Next: owner reviews the lab in motion, then first commit and push; after that, plan the Atoms World port.

## 2026-12-02 — Defaults: surface waves 1, droplet size 0.3
- Task (owner): set the surface wave default to 1 and the droplet size default to 0.3.
- Files: water/WaterSim.js (`WATER_DEFAULTS.waves` 0.35 → 1), water/WaterView.js (`dropletSize` 0.2 → 0.3), lab/app.js (`view.dropletSize` 0.2 → 0.3), README.md, MASTER.md.
- Decision: waves no longer matches Atoms World's default (0.35); noted in the setting's comment and the docs. Both are look-only: the simulation is unchanged.
- Verified (headless Edge, 60 s): the lab starts with waves 1 and droplet size 0.3 (read back from the live settings and shader values); no console errors; balance error -5e-4 m3.
- Next: unchanged.

## 2026-12-02 — New interface and static site for GitHub Pages
- Task (owner): upgrade the GUI: options split into drop-down buttons near the top of the page instead of one panel on the right; sleek, high-tech, translucent look; main features easy to reach and adjust; larger, more readable text; the project should work as a static GitHub page.
- Files: new `lab/ui.js`, `lab/ui.css`, `vendor/three/` (9 files copied from three 0.187.0, with LICENSE and a README), `.nojekyll`; changed `index.html`, `lab/app.js` (lil-gui panel removed, uses `buildUi`), `lab/camera.js` (left-drag / one-finger orbit), `lab/scene.js` (FBX loader fetched only when the scans exist), `serve.mjs`, `start.bat` (no install step), `package.json` (no runtime dependency; puppeteer-core stays as a dev tool), README.md, MASTER.md.
- Decisions: own small interface code instead of a panel library; one menu open at a time, staying open while the scene is used; play / pause and a short status always on the bar; readout card at the bottom right so the left-hand menus do not cover it; three.js copied into the repository rather than loaded from a CDN, so the page has no outside requests and no install; the scanned-models switch is shown only when the scans are found.
- Verified (headless Edge, script `archive/session-tests/v3-ui.mjs`): six menus open and close, one at a time; slider drag, typed value (clamped, junk rejected), switch, pills and joined buttons all change the live settings; wind pills and slider stay in step; a ledge change rebuilds the world; reset restores everything; Space pauses after using a control; left-drag and right-drag orbit, wheel zooms, a click selects a rock and Esc deselects; at 720 px wide the bar and menu stay inside the window; no console errors; no requests to other sites. Text sizes: menus 16 px, labels 15.5 px, readout 14.5 px.
- Verified as a static site: only the 31 files git would upload, copied into a sub-folder and served without node_modules (as GitHub Pages serves `/<repository>/`): same script passes, lab runs with built-in rocks, simtest PASS.
- Not verified: the real GitHub Pages deployment (nothing is committed or pushed); touch input; Firefox and Safari; `start.bat` from a cold start.
- Next: owner reviews the interface in the live lab, then first commit, push and Pages setting.

## 2026-12-02 — First publish to GitHub
- Task (owner): publish to https://github.com/adamspencerbarnett-afk/Waterfall-River-System.
- Files: none changed; first commit of the 31 tracked files on `main`, pushed to `origin`.
- Decisions: commit author set for this repository only, using the GitHub no-reply address so no personal email is published; tracked files searched for personal paths and email addresses before the commit (none found).
- Blocker: GitHub Pages is not switched on yet (the site address returns 404); it needs the owner to set Settings → Pages → Deploy from a branch → `main`, `/ (root)`.
- Next: owner enables Pages; then check the live page.

## 2026-12-02 — README picture and live demo link
- Task (owner): add the owner's screenshot near the top of README and a link so visitors can load the demo from the GitHub Pages address; publish.
- Files: new `media/waterfall-lab.png`; changed README.md (demo link and picture at the top, "Live demo" paragraph), MASTER.md (file map, published addresses).
- Verified: GitHub Pages is on; `tools/shot.mjs` against https://adamspencerbarnett-afk.github.io/Waterfall-River-System/ loaded the lab with 58 built-in rocks, ran 30 s of water (balance error -2e-4 m3) with no console errors.
- Next: none open for this task.

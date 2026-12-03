# Waterfall Lab

**[▶ Open the live demo](https://adamspencerbarnett-afk.github.io/Waterfall-River-System/)** — runs in the browser, nothing to install.

[![The Waterfall Lab: a river falling over a cliff into a pool and running on between boulders](media/waterfall-lab.png)](https://adamspencerbarnett-afk.github.io/Waterfall-River-System/)

A real-time waterfall and river water system, with a browser test bench around it. An upper river runs to a cliff, falls past rocks, a ledge and a shelf into a plunge pool, and leaves as a lower river between boulders.

The water system is two files in [water/](water/) that can be copied into another program. The rest of the repository is the demo that exercises it.

Co-developed by **Adam Barnett** and **Claude** (Anthropic). MIT licensed.

## What the water does

- **Rivers and pools**: a shallow-water heightfield with momentum, so the current speeds up through gaps and curls behind rocks.
- **Falling water**: where water leaves the ground it becomes droplets that carry its volume and give it back where they land. Volume is tracked end to end (the "balance error" readout stays near zero).
- **Landing**: water soaks into water, rock throws spray and sheds runoff, soil takes one dull splash and goes damp.
- **Rocks in the current**: foam wraps and trails them, and fast water throws spray with the current's own speed and heading.
- **Wind**: speed, direction and random gusts, shaped by the terrain (shelter behind high ground, updraft at walls), up to hurricane force.
- **Look**: ripples that ride the current, white water on slopes, a crest at the lip of a fall, mist, and rock that darkens where it is wet and dries again.

## Run the lab

The lab is a static site: plain files, no build step and nothing to install. It needs a browser with WebGL 2.

**Live demo.** https://adamspencerbarnett-afk.github.io/Waterfall-River-System/ is this repository served by GitHub Pages. To host your own copy, fork it and set Settings → Pages → "Deploy from a branch" → branch `main`, folder `/ (root)` → Save; after a minute it is live at `https://<user>.github.io/<repository>/`.

**On your own machine.** The page must be served over http (opening `index.html` from disk will not work). With [Node.js](https://nodejs.org) 18 or newer:

```
npm start
```

Then open http://localhost:5173. On Windows, `start.bat` starts the server and opens the lab. Any other static file server works too.

| Input | Action |
|---|---|
| Drag (left or right button, or one finger) | Orbit |
| Middle-drag | Pan (the point under the pointer stays under it) |
| Wheel | Zoom toward the pointer (Shift fast, Ctrl fine) |
| Left-click a rock | Select it; W / E / R move, rotate, scale; Del removes |
| Space | Pause |
| . | Single step |

The bar at the top has a drop-down menu for each group of settings: **Water**, **Wind**, **Scene** (cliff, ledge, shelf, rocks), **View** (cameras, display modes), **Run** and **Help**. A menu stays open while you work in the scene; click its button again to close it. Values can be dragged or typed. The readout at the bottom right shows the frame rate and the water bookkeeping.

## Use the water system in another program

Copy the [water/](water/) folder.

| File | What it is | Needs |
|---|---|---|
| [water/WaterSim.js](water/WaterSim.js) | The simulation: grid, rivers and pools, droplets, mist, wind | Nothing (plain JavaScript; runs in a browser, a worker or Node) |
| [water/WaterView.js](water/WaterView.js) | Drawing: water surface, droplets, mist, wet look for your materials | [three.js](https://threejs.org) |

```js
import { Grid, WaterSim } from './water/WaterSim.js';
import { WaterView, WetMap } from './water/WaterView.js';

// 1. The ground. One height per cell; y is up, sizes in metres.
const grid = new Grid({ nx: 96, nz: 256, dx: 0.25, x0: -12, z0: 0 });
for (let c = 0; c < grid.n; c++) {
  grid.ground[c] = myGroundHeight(c);   // bare ground
  grid.soil[c] = myIsSoil(c) ? 1 : 0;   // 1 = soil (soaks up spray), 0 = rock
}
grid.clearRocks();                       // collision height = ground
grid.stampTriangles(rockPositions, rockIndex);   // optional: any mesh, rasterised top-down

// 2. The water.
const sim = new WaterSim(grid, { flow: 3 });      // settings below; edit the object any time
sim.setSource(cellsWhereWaterComesIn);
sim.reset();

// 3. Drawing (three.js).
const view = new WaterView(sim, sunDirection);
scene.add(view.group);
const wetMap = new WetMap(); wetMap.resize(grid);
wetMap.apply(myRockMaterial);                     // optional: rock darkens where wet

// 4. Every frame.
sim.step(1 / 120);                                // fixed step; repeat to keep up with real time
wetMap.update(sim);
view.update(simTime, canvas.height, cameraIsUnderWater);
```

Things to know before porting:

- The river leaves the grid over its **+z edge**. The other three edges are walls.
- Use a fixed step: 1/120 s for 0.25 m cells. Larger cells allow a longer step.
- The ground is a heightfield, so there are no overhangs or caves, and a rock acts as its top surface.
- Everything the simulation holds is in typed arrays you can read directly: `sim.river.d` (depth), `.u` `.w` (velocity), `.foam`, `.wet`; `sim.droplets` and `sim.mist` (`n`, `px`, `py`, `pz`, ...). `sim.stats()` gives the volume bookkeeping.
- The lab's mouse camera has no pinch zoom, so on a phone you can orbit but not zoom.
- It runs on the CPU: about 10 ms per step for the lab's 96 × 256 grid with around 18,000 droplets.

### Settings

These are the settings that make a visible difference. Everything else is a named constant at the top of `WaterSim.js`, with a comment saying what it does.

| Setting | Default | Meaning |
|---|---|---|
| `flow` | 2.88 | Water fed into the source cells, m³/s |
| `friction` | 0.03 | Bed friction: higher gives slower, deeper rivers |
| `freeFall` | true | Water dropping off an edge becomes droplets; false keeps it a surface sheet with no droplets |
| `foam` | 1 | Amount of white water (rapids, around rocks, under falls) |
| `spray` | 1 | Droplets thrown up off rock and torn off by strong wind |
| `mist` | 1 | Mist from hard landings |
| `waves` | 1 | Surface ripple strength (Atoms World's own default is 0.35) |
| `wind.speed` | 4 | m/s (25 storm, 33 hurricane, 58 severe hurricane, 70 maximum) |
| `wind.dir` | 35 | Degrees; the wind blows toward (cos, sin) in x, z |
| `wind.gusts` | false | Random gusts and lulls |
| `wind.gust` | 0.35 | Gust strength, 0 to 1; the swing grows with wind speed |
| `gravity` | 9.81 | m/s² |
| `dropletVolume` | 0.0003 | m³ of water per droplet: smaller gives finer falls and more droplets |
| `maxDroplets`, `maxMist` | 60000, 14000 | Pool sizes, read when the simulation is created |

## Checks

```
npm run simtest          # the water system in Node, no browser: volume balance and timing in five conditions
npm install              # once, for the screenshot check only
npm run shot -- --t=70 --cams=overview,falls,river
```

`shot` takes headless screenshots into `shots/` and reports console errors and statistics. It needs the server running and Microsoft Edge; set the `BROWSER` environment variable to use another Chromium. On Windows run it from PowerShell. Settings can be changed for a run, for example `--set=water.wind.speed=45,water.wind.gusts=true`.

## Layout

| Path | Contents |
|---|---|
| `water/` | The water system (2 files, see above) |
| `lab/terrain.js` | The test terrain and rock placement, as plain data |
| `lab/scene.js` | The ground and rocks as three.js objects |
| `lab/camera.js` | Mouse camera |
| `lab/app.js` | The app: world, loop, rock editing |
| `lab/ui.js`, `lab/ui.css` | The interface: top bar, drop-down menus, readout (plain DOM, no library) |
| `vendor/three/` | The three.js files the lab uses, copied from the npm package (see its README) |
| `tools/` | The two checks |
| `index.html`, `serve.mjs`, `start.bat` | Page, local server, Windows launcher |

[MASTER.md](MASTER.md) is the design record: the method, the decisions and the known limits. [LOG.md](LOG.md) is the dated work log.

## Rock models

The lab can show scanned rock models from `assets/rocks/<name>/` (`model.fbx` plus `basecolor.jpg`, `normal.jpg`, `roughness.jpg`, `ao.jpg`; names are listed in `lab/scene.js`). Those files are licensed scans and are not part of this repository. Without them the lab uses its built-in rocks and everything else works the same.

## Credits

The code is original work by the authors. It builds on published methods and on other software:

- **Heightfield water as columns joined by pipes**: O'Brien and Hodgins, "Dynamic Simulation of Splashing Fluids" (1995); Mei, Decaudin and Hu, "Fast Hydraulic Erosion Simulation and Visualization on GPU" (2007); Št'ava and others, "Interactive Terrain Modeling Using Hydraulic Erosion" (2008).
- **Heightfield combined with particles for water that leaves the surface**: Chentanez and Müller, "Real-time Simulation of Large Bodies of Water with Small Scale Details" (2010).
- **Semi-Lagrangian advection**: Stam, "Stable Fluids" (1999). **Vorticity confinement**: Fedkiw, Stam and Jensen, "Visual Simulation of Smoke" (2001).
- **Filling hollows to their spill level**: Barnes, Lehman and Mulla, "Priority-Flood" (2014).
- **Flow-carried surface detail**: Vlachos, "Water Flow in Portal 2" (Valve, SIGGRAPH 2010).
- **Noise with analytic derivatives**: Inigo Quilez's published notes. **Fresnel term**: Schlick's approximation. **Seeded random numbers**: mulberry32 by Tommy Ettinger (public domain).
- **Atoms World** (Adam Barnett's World Engine): the river ripple tile, the ripple field and the mouse camera are ported from it; the wind terms (speed, heading, gust surge) follow its weather; and the default flow and wind values are its defaults.
- **[three.js](https://threejs.org)** (MIT) for rendering, with its FBX loader (which uses **fflate**, MIT) and transform gizmo. The files used are copied into `vendor/three/` with their license. **puppeteer-core** (Apache 2.0) drives the screenshot check.
- The optional rock scans used during development are **Quixel Megascans** assets; they are not distributed here.

## License

[MIT](LICENSE). Copyright (c) 2026 Adam Barnett.

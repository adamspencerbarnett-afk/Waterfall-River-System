// Waterfall Lab: the demo around the water system. Builds the test scene, runs the
// simulation at a fixed step and draws it. The interface is in ui.js.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { WaterSim, WATER_DEFAULTS } from '../water/WaterSim.js';
import { WaterView, WetMap } from '../water/WaterView.js';
import { Terrain, TERRAIN_DEFAULTS, ROCK_DEFAULTS } from './terrain.js';
import { TerrainMesh, RockSet } from './scene.js';
import { CameraRig } from './camera.js';
import { buildUi } from './ui.js';

const DT = 1 / 120, MAX_STEPS_PER_FRAME = 4;

// Everything the interface edits. water is handed to the simulation as its live settings.
const DEFAULTS = {
  water: WATER_DEFAULTS,
  terrain: TERRAIN_DEFAULTS,      // changes rebuild the world
  rocks: ROCK_DEFAULTS,           // changes re-place the rocks
  view: { water: 'shaded', rocks: true, shadows: true, dropletSize: 0.3, readout: true },
  run: { paused: false, timeScale: 1 },
};

const CAMERAS = {
  overview: { pos: [24, 17, 60], target: [0, 3, 28] },
  falls: { pos: [10, 6, 38], target: [0, 5.5, 19] },
  river: { pos: [5, 2.5, 63], target: [0, -1.5, 42] },
  lip: { pos: [6, 15.5, 25], target: [0, 11.5, 18.5] },
  cliff: { pos: [1.5, 9, 33], target: [0, 6.5, 19] },
  top: { pos: [0.01, 62, 32], target: [0, 0, 32] },
};

const clone = (o) => JSON.parse(JSON.stringify(o));
// Copy values from src into dst for keys that exist in dst (keeps object identity).
function assignDeep(dst, src) {
  for (const k of Object.keys(dst)) {
    if (dst[k] && typeof dst[k] === 'object') assignDeep(dst[k], src[k]);
    else dst[k] = src[k];
  }
}

class App {
  constructor(container) {
    this.params = clone(DEFAULTS);
    this.simTime = 0; this.stepMs = 0; this.fps = 0; this.frame = 0;
    this._acc = 0; this._last = 0; this._stepOnce = false;
    this._windDir = new THREE.Vector3();
    this.onSelect = () => {};
    this.onModels = () => {};

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.sky = new THREE.Color(0x9fc3e2); this.murk = new THREE.Color(0x1b4a4d);
    this.scene.background = this.sky.clone();
    this.scene.fog = new THREE.FogExp2(this.murk, 0);      // only thickens while the camera is under water
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    this.rig = new CameraRig(this.camera, r.domElement, {
      pick: (o, d) => this.pickSurface(o, d),
      solid: (p) => !!this.grid && p.y < this.surfaceAt(p.x, p.z, false) + 0.1,
      floor: (x, z) => (this.grid ? this.surfaceAt(x, z, false) + 0.15 : -Infinity),
      leftOrbit: () => !this.gizmo.axis,     // the left button also orbits, unless it is on the rock gizmo
    });

    this.sunDir = new THREE.Vector3(0.5, 0.72, 0.48).normalize();
    this.sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0015; this.sun.shadow.normalBias = 0.08;
    this.scene.add(this.sun, this.sun.target, new THREE.HemisphereLight(0xbdd7f0, 0x47402f, 1.1));

    // wind direction and strength, drawn above the lip (hidden in calm air)
    this.windArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, 0xffd060, 1.2, 0.7);
    this.scene.add(this.windArrow);

    this.wetMap = new WetMap();
    this.rocks = new RockSet((m) => this.wetMap.apply(m));
    this.scene.add(this.rocks.group);

    this.gizmo = new TransformControls(this.camera, r.domElement);
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.rig.enabled = !e.value;
      if (!e.value) this.rebakeRocks();
    });
    this._bindInput(r.domElement);

    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.setCamera('overview');
  }

  async start() {
    this.buildWorld();                       // built-in rocks first, so the lab is usable immediately
    this.renderer.setAnimationLoop((t) => this._frame(t));
    const found = await this.rocks.loadModels();
    if (this.rocks.loadErrors.length) console.warn('Rock models not loaded:', this.rocks.loadErrors.join('; '));
    if (found) { this.onModels(); if (this.params.rocks.useModels) this.buildRocks(); }
  }

  // ---- world ------------------------------------------------------------
  buildWorld() {
    const P = this.params;
    if (this.waterView) { this.scene.remove(this.waterView.group); this.waterView.dispose(); }
    if (this.terrainMesh) { this.scene.remove(this.terrainMesh.group); this.terrainMesh.dispose(); }
    this.terrain = new Terrain(P.terrain);
    const grid = this.grid = this.terrain.grid;
    this.wetMap.resize(grid);
    this.terrainMesh = new TerrainMesh(grid, (m) => this.wetMap.apply(m, true));
    this.scene.add(this.terrainMesh.group);
    this.select(null);
    this.rocks.layout(this.terrain, P.rocks);
    this.rocks.bakeInto(grid);

    const span = Math.max(grid.length, grid.width) * 0.62;
    this.sun.target.position.set(0, P.terrain.cliffHeight * 0.4, grid.length / 2);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 90);
    const sc = this.sun.shadow.camera;
    sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span; sc.near = 1; sc.far = 220;
    sc.updateProjectionMatrix();

    this.water = new WaterSim(grid, P.water);
    this.water.setSource(this.terrain.sourceCells());
    this.water.reset();
    this.waterView = new WaterView(this.water, this.sunDir);
    this.scene.add(this.waterView.group);
    this.simTime = 0; this._acc = 0;
  }

  buildRocks() {
    this.select(null);
    this.rocks.layout(this.terrain, this.params.rocks);
    this.rebakeRocks();
  }

  // Call after any rock change: refreshes what the water collides with; the water stays.
  rebakeRocks() {
    this.rocks.bakeInto(this.grid);
    this.water.terrainChanged();
  }

  addRockAtTarget() {
    const t = this.rig.target, rp = this.params.rocks;
    const m = this.rocks.addRock(this.grid, {
      x: t.x, z: t.z, size: 1.6, sink: rp.sink, pick: Math.random(), rotY: Math.random() * 6.28, tiltX: 0, tiltZ: 0,
    }, rp.useModels);
    this.rebakeRocks();
    this.select(m);
  }

  removeSelected() {
    const m = this.selected;
    if (!m) return;
    this.select(null);
    this.rocks.remove(m);
    this.rebakeRocks();
  }

  select(mesh) {
    this.selected = mesh;
    if (mesh) this.gizmo.attach(mesh); else this.gizmo.detach();
    this.onSelect(mesh);
  }

  // ---- simulation -------------------------------------------------------
  resetWater() { this.water.reset(); this.simTime = 0; this._acc = 0; }
  stepOnce() { this._stepOnce = true; }

  // Advance the simulation without drawing (fast-forward, and the screenshot tool).
  advance(seconds) {
    for (let s = Math.round(seconds / DT); s > 0; s--) { this.water.step(DT); this.simTime += DT; }
  }

  resetParams() { assignDeep(this.params, clone(DEFAULTS)); this.buildWorld(); }

  // ---- view -------------------------------------------------------------
  setCamera(name) {
    const c = CAMERAS[name];
    if (c) this.rig.set(c.pos, c.target);
  }

  // Top of the ground and rocks (and water when asked) at world (x, z); -Infinity outside the grid.
  surfaceAt(x, z, water = true) {
    const g = this.grid;
    if (x < g.x0 || z < g.z0 || x > g.x0 + g.width || z > g.z0 + g.length) return -Infinity;
    return g.heightAt(x, z) + (water ? g.sample(this.water.river.d, x, z) : 0);
  }

  // First point where a ray meets the ground, rocks or water surface (what the camera pans and zooms on).
  pickSurface(origin, dir) {
    if (!this.grid) return null;
    const p = new THREE.Vector3();
    let prev = 0, above = false;
    for (let t = 0; t < 400; t += Math.max(0.1, t * 0.02)) {
      p.copy(origin).addScaledVector(dir, t);
      if (p.y >= this.surfaceAt(p.x, p.z)) { above = true; prev = t; continue; }
      if (!above) return null;
      let lo = prev, hi = t;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        p.copy(origin).addScaledVector(dir, mid);
        if (p.y < this.surfaceAt(p.x, p.z)) hi = mid; else lo = mid;
      }
      return p.copy(origin).addScaledVector(dir, lo);
    }
    return null;
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  _bindInput(el) {
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = e.button === 0 ? [e.clientX, e.clientY] : null; });
    el.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || this.gizmo.dragging) return;
      ndc.set((e.clientX / el.clientWidth) * 2 - 1, -(e.clientY / el.clientHeight) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hit = this.params.view.rocks ? ray.intersectObjects(this.rocks.meshes, false)[0] : null;
      if (hit) this.select(hit.object); else if (!this.gizmo.axis) this.select(null);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const k = e.key.toLowerCase();
      if (k === 'w') this.gizmo.setMode('translate');
      else if (k === 'e') this.gizmo.setMode('rotate');
      else if (k === 'r') this.gizmo.setMode('scale');
      else if (k === 'escape') this.select(null);
      else if (k === 'delete') this.removeSelected();
      else if (k === ' ') { this.params.run.paused = !this.params.run.paused; e.preventDefault(); }
      else if (k === '.') this.stepOnce();
    });
  }

  // ---- loop -------------------------------------------------------------
  _frame(now) {
    const P = this.params, run = P.run;
    const real = Math.min(0.05, (now - this._last) / 1000 || 0);
    this._last = now;
    if (real > 0) this.fps += (1 / real - this.fps) * 0.05;

    let steps = 0;
    if (!run.paused) this._acc += real * run.timeScale;
    if (this._stepOnce) { this._acc = DT; this._stepOnce = false; }
    else if (run.paused) this._acc = 0;
    const t0 = performance.now();
    while (this._acc >= DT && steps < MAX_STEPS_PER_FRAME) {
      this.water.step(DT);
      this.simTime += DT; this._acc -= DT; steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this._acc = 0;       // can't keep up: drop time instead of spiralling
    if (steps) this.stepMs += ((performance.now() - t0) / steps - this.stepMs) * 0.1;

    this.rocks.group.visible = P.view.rocks;
    this.sun.castShadow = P.view.shadows;
    const W = P.water.wind, wa = this.windArrow, T = P.terrain;
    wa.visible = W.speed > 0.05;
    if (wa.visible) {
      const a = W.dir * Math.PI / 180, len = 2 + W.speed * 0.12;
      wa.setDirection(this._windDir.set(Math.cos(a), 0, Math.sin(a)));
      wa.setLength(len, 1.2, 0.7);
      wa.position.set(-Math.cos(a) * len * 0.5, T.cliffHeight + T.bankHeight + 3, T.lipZ - Math.sin(a) * len * 0.5);
    }
    this.rig.update(real);
    if (this.frame % 2 === 0) this.wetMap.update(this.water);
    const eye = this.camera.position, top = this.surfaceAt(eye.x, eye.z);
    const under = eye.y < top && top - this.surfaceAt(eye.x, eye.z, false) > 0.03;
    this.scene.fog.density = under ? 0.3 : 0;
    this.scene.background.copy(under ? this.murk : this.sky);
    this.waterView.mode = P.view.water;
    this.waterView.dropletSize = P.view.dropletSize;
    this.waterView.update(this.simTime, this.renderer.domElement.height, under);
    this.renderer.render(this.scene, this.camera);
    this.frame++;
  }
}

// ---- start ----------------------------------------------------------------
const app = new App(document.getElementById('view'));
window.lab = app;                       // console access: lab.params, lab.water, lab.advance(5) ...
const ui = buildUi(app, CAMERAS);
app.onSelect = (m) => ui.setHint(m ? 'Rock selected: W move, E turn, R scale, Del remove, Esc deselect' : 'Drag to look around. Click a rock to edit it.');
app.onModels = () => ui.showModels();
app.onSelect(null);

setInterval(() => {
  if (!app.water) return;
  const s = app.water.stats(), g = app.grid, fps = app.fps.toFixed(0);
  ui.setStats({
    'Frame rate': `${fps} fps`,
    'Simulated time': `${app.simTime.toFixed(1)} s`,
    'Step cost': `${app.stepMs.toFixed(1)} ms`,
    'Grid': `${g.nx} × ${g.nz} at ${g.dx} m`,
    'Water stored': `${s.stored.toFixed(1)} m³`,
    'In / out': `${s.inflow.toFixed(1)} / ${s.outflow.toFixed(1)} m³`,
    'Balance error': `${s.balanceError.toExponential(1)} m³`,
    'Droplets': s.droplets.toLocaleString('en-US'),
    'Mist puffs': s.mist.toLocaleString('en-US'),
    'Fastest water': `${s.maxSpeed.toFixed(1)} m/s`,
  }, `${fps} fps · ${s.droplets.toLocaleString('en-US')} droplets`);
  ui.refresh();
}, 250);

app.start().then(() => { window.labReady = true; });

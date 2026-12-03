// Waterfall and river water system: the simulation.
// Plain JavaScript with no dependencies; runs in a browser, a worker or Node.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
//
// What it is: rivers and pools are a shallow-water heightfield on a grid; water that leaves
// the ground (a waterfall lip, a ledge, spray off a rock) becomes droplets that carry its
// volume through the air and give it back where they land. Volume is conserved end to end.
//
// Use:
//   const grid = new Grid({ nx, nz, dx, x0, z0 });
//   ...fill grid.ground (bare ground height per cell) and grid.soil, then grid.clearRocks()
//   grid.stampTriangles(positions, index);           // optional: rocks or any mesh, top-down
//   const sim = new WaterSim(grid, { flow: 3 });      // settings: see WATER_DEFAULTS
//   sim.setSource(cellIndices); sim.reset();
//   sim.step(1 / 120);                                // fixed step, as often as needed
//   read sim.river (d, u, w, foam, wet), sim.droplets, sim.mist, sim.stats()
// WaterView.js draws all of it with three.js; nothing in this file needs it.
//
// Conventions: metres, seconds, y up. Cell (i, k) has index k * nx + i and its centre at
// (x0 + (i + .5) dx, z0 + (k + .5) dx). Water leaves the grid over the +z edge (open
// boundary); the other three edges are walls. With 0.25 m cells use a step of 1/120 s.
//
// Methods this builds on (the code is our own):
//   - Heightfield water as columns joined by "virtual pipes": O'Brien & Hodgins 1995;
//     Mei, Decaudin & Hu 2007; St'ava et al. 2008.
//   - Heightfield plus particles for water that leaves the surface, with volume handed back
//     and forth: Chentanez & Mueller 2010, "Real-time Simulation of Large Bodies of Water
//     with Small Scale Details".
//   - Semi-Lagrangian advection: Stam 1999, "Stable Fluids". Vorticity confinement:
//     Fedkiw, Stam & Jensen 2001.
//   - Filling hollows to their spill level: priority-flood, Barnes, Lehman & Mulla 2014.
//   - Wind speed, heading and gust terms follow Atoms World (Adam Barnett's World Engine).

// The settings worth changing. The object given to WaterSim is read every step, so a host
// can edit it in place. maxDroplets and maxMist are read once, when the sim is made.
export const WATER_DEFAULTS = {
  gravity: 9.81,
  flow: 2.88,            // m^3/s fed into the source cells (2.88 = Atoms World's default spring flow for a 6 m wide river)
  friction: 0.03,        // bed friction: higher = slower, deeper rivers
  freeFall: true,        // water that drops off an edge becomes droplets; false = it stays a surface sheet (no particles)
  foam: 1,               // amount of white water: rapids, around rocks, under falls (0 = none)
  spray: 1,              // droplets thrown up off rock and torn off by strong wind (0 = none)
  mist: 1,               // mist from hard landings (0 = none)
  waves: 1,              // surface ripple strength, used by WaterView (Atoms World's "Surface wave amount"; its own default is 0.35)
  dropletVolume: 0.0003, // m^3 carried by one droplet: smaller = finer falls, more droplets
  maxDroplets: 60000,
  maxMist: 14000,
  wind: {                // Atoms World's weather terms; the defaults are its default weather
    speed: 4,            // m/s: 25 storm, 33 hurricane, 58 severe hurricane, 70 the most it reaches
    dir: 35,             // degrees: it blows toward (cos dir, sin dir) in x, z
    gusts: false,        // random gusts and lulls
    gust: 0.35,          // gust strength 0..1; the swing grows with the wind speed
  },
};

// Tuning that was settled by testing and rarely needs to change.
const SWIRL = 0.3;            // vorticity confinement: restores eddies behind rocks (above ~1 the water boils)
const MAX_SPEED = 14;         // m/s cap on cell velocity
const DETACH_DROP = 0.15;     // surface drop per cell (m) that counts as a free overfall
const MIN_FALL = 0.6;         // a drop into standing water less than this below is a pour-over: no droplets
const POOL = 0.12;            // depth (m) from which water counts as a body of water, not a film
const WEIR = 0.3;             // discharge factor at a lip: lower = deeper, thicker crest
const FOAM_RATE = 0.6, FOAM_FROUDE = 1.7, FOAM_DECAY = 0.6;   // foam made above this Froude number, and how fast it fades
const FOAM_IMPACT = 0.02;     // foam per droplet landing in water
const SPRAY_SPEED = 1.8;      // approach speed (m/s) at which the current hitting a rock throws spray
const WET_DRY = 25;           // seconds for splashed ground to dry
const SEEP = 0.02, SOAK_DEPTH = 0.08;   // m/s that soil soaks up films and puddles this shallow
const DRAG = 0.12, TURBULENCE = 2.5;    // air drag and jitter on droplets
const WIND_GRIP = 0.02;       // 1/m: wind takes hold of a droplet at grip x wind speed per second
const WIND_BULK = 12;         // droplets in one grid column that halve that grip (thick water resists)
const ROCK_DEPTH = POOL, MAX_HOPS = 24, HARD = 3.5, WALL = 0.4;   // droplet landings, see Droplets.step

const L = 0, R = 1, U = 2, D = 3;                 // -x, +x, -z, +z
const DIRX = [-1, 1, 0, 0], DIRZ = [0, 0, -1, 1];

// ---------------------------------------------------------------------------------------
// Grid: the ground the water runs on.
//   ground : bare ground height per cell
//   height : what the water collides with = max(ground, rocks stamped on it)
//   soil   : 0 = rock (channel bed, cliff), 1 = soil (banks). Soil soaks up spray and takes
//            a dull splash; rock throws spray and sheds runoff.
export class Grid {
  constructor({ nx, nz, dx, x0 = 0, z0 = 0 }) {
    this.nx = nx; this.nz = nz; this.n = nx * nz; this.dx = dx; this.x0 = x0; this.z0 = z0;
    this.width = nx * dx; this.length = nz * dx;
    this.ground = new Float32Array(this.n);
    this.height = new Float32Array(this.n);
    this.soil = new Float32Array(this.n);
  }

  cellX(i) { return this.x0 + (i + 0.5) * this.dx; }
  cellZ(k) { return this.z0 + (k + 0.5) * this.dx; }

  // Index of the cell containing world (x, z), or -1 outside the grid.
  cellAt(x, z) {
    const i = Math.floor((x - this.x0) / this.dx), k = Math.floor((z - this.z0) / this.dx);
    return i < 0 || k < 0 || i >= this.nx || k >= this.nz ? -1 : k * this.nx + i;
  }

  // Bilinear sample of any per-cell array at world (x, z).
  sample(arr, x, z) {
    const { nx, nz, dx } = this;
    let fx = (x - this.x0) / dx - 0.5, fz = (z - this.z0) / dx - 0.5;
    fx = fx < 0 ? 0 : fx > nx - 1.001 ? nx - 1.001 : fx;
    fz = fz < 0 ? 0 : fz > nz - 1.001 ? nz - 1.001 : fz;
    const i = fx | 0, k = fz | 0, tx = fx - i, tz = fz - k, c = k * nx + i;
    const a = arr[c], b = arr[c + 1], d = arr[c + nx], e = arr[c + nx + 1];
    return a + (b - a) * tx + (d - a) * tz + (a - b - d + e) * tx * tz;
  }
  heightAt(x, z) { return this.sample(this.height, x, z); }
  groundAt(x, z) { return this.sample(this.ground, x, z); }

  clearRocks() { this.height.set(this.ground); }

  // Rocks: rasterise world-space triangles top-down into the collision height
  // (height = max(height, triangle)). pos: xyz triples; index optional.
  stampTriangles(pos, index) {
    const { nx, nz, dx, x0, z0, height } = this;
    const triCount = index ? index.length / 3 : pos.length / 9;
    for (let t = 0; t < triCount; t++) {
      const ia = index ? index[t * 3] * 3 : t * 9;
      const ib = index ? index[t * 3 + 1] * 3 : t * 9 + 3;
      const ic = index ? index[t * 3 + 2] * 3 : t * 9 + 6;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - x0) / dx - 0.5));
      const i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx, cx) - x0) / dx - 0.5));
      const k0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - z0) / dx - 0.5));
      const k1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz, cz) - z0) / dx - 0.5));
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-12) continue;
      for (let k = k0; k <= k1; k++) {
        const z = z0 + (k + 0.5) * dx;
        for (let i = i0; i <= i1; i++) {
          const x = x0 + (i + 0.5) * dx;
          const wa = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
          const wb = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
          const wc = 1 - wa - wb;
          if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) continue;
          const y = wa * ay + wb * by + wc * cy, c = k * nx + i;
          if (y > height[c]) height[c] = y;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------------------
// WaterSim: the whole system behind one object.
export class WaterSim {
  constructor(grid, settings = {}) {
    this.grid = grid;
    this.settings = settings;
    for (const k of Object.keys(WATER_DEFAULTS)) if (!(k in settings)) settings[k] = k === 'wind' ? { ...WATER_DEFAULTS.wind } : WATER_DEFAULTS[k];
    this.river = new ShallowWater(grid);
    this.droplets = new Droplets(settings.maxDroplets);
    this.mist = new Mist(settings.maxMist);
    this.wind = new Wind(grid);
    this._tick = 0;
    this._emit = (x, y, z, vx, vy, vz, vol) => this.droplets.emit(x, y, z, vx, vy, vz, vol);
    // mist from hard landings; kind: 0 water, 1 rock, 2 soil
    this._land = (x, y, z, speed, vol, kind) => {
      if (speed > 3 && Math.random() < (kind === 0 ? 0.26 : kind === 1 ? 0.2 : 0.04) * this.settings.mist) this.mist.spawn(x, y, z, speed);
    };
  }

  // Cells that receive the inflow (settings.flow is shared between them).
  setSource(cells) { this.river.source = cells; }

  // Empty the water. prefill: start with every hollow (plunge pool, behind rocks) full to
  // its spill level, so the river is running within seconds.
  reset(prefill = true) {
    this.river.reset(); this.droplets.reset(); this.mist.reset();
    if (prefill) this.river.prefill();
  }

  // Call after grid.height changed (rocks moved). The water stays where it is.
  terrainChanged() { this.wind.invalidate(); }

  step(dt) {
    const S = this.settings, grid = this.grid, river = this.river;
    const wind = S.wind.speed > 0.05 ? this.wind : null;
    if (wind) wind.set(S.wind, dt);
    river.step(dt, S, S.freeFall ? this._emit : null);
    this.droplets.step(dt, S, grid, river, this._land, wind);
    this.mist.step(dt, wind, grid);
    if (wind) wind.blow(dt, S, river, this.droplets, this.mist);
    // drifting mist dampens whatever it hangs over (every 4th step is plenty)
    if (++this._tick & 3) return;
    const m = this.mist, wet = river.wet, add = 2.4 * dt;
    for (let i = 0; i < m.n; i++) {
      const c = grid.cellAt(m.px[i], m.pz[i]);
      if (c >= 0 && wet[c] < 1) wet[c] += add;
    }
  }

  // Volumes in m^3. balanceError is what the bookkeeping cannot account for; it stays near zero.
  stats() {
    const r = this.river, f = this.droplets, stored = r.volume() + f.volume();
    return {
      stored, inflow: r.volIn, outflow: r.volOut + f.lost + r.volSeep,
      balanceError: r.volInit + r.volIn - r.volOut - r.volSeep - f.lost - stored,
      droplets: f.n, mist: this.mist.n, maxSpeed: r.maxSpeed,
    };
  }
}

// ---------------------------------------------------------------------------------------
// Rivers and pools: a column of water per cell, joined to its four neighbours by pipes.
// Depths can never go negative (outflow limiter). Bed friction is semi-implicit.
//
// Free fall: a face whose water surface drops by more than DETACH_DROP to the next cell is a
// free overfall. Its discharge follows critical flow (q = WEIR * d * sqrt(g d)) and is passed
// to emit(...) as droplet volume instead of being handed to the lower cell. A drop into
// standing water less than MIN_FALL below is a pour-over and makes no droplets: deep water
// (a rock the river runs over) keeps flowing in the heightfield; a thin film (water running
// off a rock) has its volume put straight into the water below, as foam.
//
// Rocks in the current: water that strikes or streams past a rock makes foam in proportion
// to its speed, and where it hits hard enough part of it is thrown up as spray droplets that
// carry the water's own speed and heading.

// Bilinear sample that ignores dry faces (stored as exactly 0): banks and rock sides then act
// as free-slip walls instead of dragging the flow to a stop.
function sampleWet(a, c0, nx, tx, tz, fallback) {
  const v0 = a[c0], v1 = a[c0 + 1], v2 = a[c0 + nx], v3 = a[c0 + nx + 1];
  const w0 = v0 !== 0 ? (1 - tx) * (1 - tz) : 0, w1 = v1 !== 0 ? tx * (1 - tz) : 0;
  const w2 = v2 !== 0 ? (1 - tx) * tz : 0, w3 = v3 !== 0 ? tx * tz : 0;
  const ws = w0 + w1 + w2 + w3;
  return ws > 0.25 ? (v0 * w0 + v1 * w1 + v2 * w2 + v3 * w3) / ws : fallback;
}
// Advection weight: none in thin films (their velocity is noise), full from 15 cm depth.
function thin(depth) {
  const t = (depth - 0.05) / 0.1;
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

class ShallowWater {
  constructor(grid) {
    this.grid = grid;
    const n = grid.n;
    this.d = new Float32Array(n);             // water depth (m)
    this.u = new Float32Array(n);             // velocity x (m/s)
    this.w = new Float32Array(n);             // velocity z (m/s)
    this.foam = new Float32Array(n);          // 0..2
    this.wet = new Float32Array(n);           // 0..1 how wet the ground or rock is (water, spray, mist); dries slowly
    this.det = new Uint8Array(n);             // bitmask of out-faces in free fall: 1 -x, 2 +x, 4 -z, 8 +z
    this.f = [0, 1, 2, 3].map(() => new Float32Array(n));   // outflow per direction (m^3/s)
    this.acc = new Float32Array(n * 4);       // detached volume waiting to become a droplet
    this._foam2 = new Float32Array(n);
    this._ux = new Float32Array(n); this._wz = new Float32Array(n);
    this._gx = new Float32Array(n); this._gz = new Float32Array(n); this._curl = new Float32Array(n);
    this.source = [];
    this.volIn = 0; this.volOut = 0; this.volInit = 0; this.volSeep = 0; this.maxSpeed = 0;
  }

  reset() {
    this.d.fill(0); this.u.fill(0); this.w.fill(0); this.foam.fill(0); this.wet.fill(0);
    this.acc.fill(0); this.det.fill(0);
    for (const f of this.f) f.fill(0);
    this.volIn = 0; this.volOut = 0; this.volInit = 0; this.volSeep = 0;
  }

  // Fill every hollow to its spill level: priority-flood from the open +z edge.
  prefill() {
    const { nx, nz, n, height: h, soil } = this.grid, d = this.d;
    const level = new Float32Array(n).fill(Infinity), done = new Uint8Array(n);
    const heap = new Int32Array(n); let size = 0;
    const push = (c) => {
      let i = size++; heap[i] = c;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (level[heap[p]] <= level[heap[i]]) break;
        const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
      }
    };
    const pop = () => {
      const top = heap[0]; heap[0] = heap[--size];
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < size && level[heap[l]] < level[heap[m]]) m = l;
        if (r < size && level[heap[r]] < level[heap[m]]) m = r;
        if (m === i) break;
        const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
      }
      return top;
    };
    for (let i = 0; i < nx; i++) { const c = (nz - 1) * nx + i; level[c] = h[c]; done[c] = 1; push(c); }
    while (size) {
      const c = pop(), i = c % nx, k = (c / nx) | 0, lc = level[c];
      for (let q = 0; q < 4; q++) {
        const ii = i + DIRX[q], kk = k + DIRZ[q];
        if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) continue;
        const cn = kk * nx + ii;
        if (done[cn]) continue;
        done[cn] = 1; level[cn] = Math.max(h[cn], lc); push(cn);
      }
    }
    for (let c = 0; c < n; c++) d[c] = soil[c] < 0.5 ? Math.max(0, level[c] - h[c]) : 0;   // no puddles up on the banks
    this.volInit = this.volume();
  }

  // A droplet gives its water back.
  deposit(c, vol, foam) {
    this.d[c] += vol / (this.grid.dx * this.grid.dx);
    const f = this.foam[c] + foam;
    this.foam[c] = f > 2 ? 2 : f;
    this.wet[c] = 1;
  }

  volume() {
    let s = 0, a = 0;
    const d = this.d, acc = this.acc;
    for (let c = 0; c < d.length; c++) s += d[c];
    for (let c = 0; c < acc.length; c++) a += acc[c];
    return s * this.grid.dx * this.grid.dx + a;
  }

  // Momentum the plain pipes model lacks:
  //  - self-advection: every face looks backward along the flow and takes the velocity that
  //    was there (semi-Lagrangian, unconditionally stable)
  //  - vorticity confinement: push around local spin maxima to restore the swirl that the
  //    advection blur removes
  // It works on face velocities (staggered grid): net face flux / upwind depth. The result is
  // written back as face fluxes, so the depth update stays in flux form and volume stays
  // exact. What keeps it stable: sampled velocities are capped at Froude 3, thin films are not
  // advected, dry faces are ignored, and nothing is pushed up a wall.
  _momentum(dt, g) {
    const { nx, nz, dx, height: b } = this.grid, d = this.d, det = this.det;
    const fL = this.f[L], fR = this.f[R], fU = this.f[U], fD = this.f[D];
    const dmin = 0.05, s = dt / dx, fr = 3 * Math.sqrt(g);
    const ux = this._ux, wz = this._wz, gx = this._gx, gz = this._gz, curl = this._curl;

    // face velocities: ux[c] on the face between c and c+1, wz[c] between c and c+nx
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const c = k * nx + i;
      if (i < nx - 1) {
        const q = fR[c] - fL[c + 1], dup = q >= 0 ? d[c] : d[c + 1];
        if (dup > dmin) { const v = q / (dx * dup), cap = fr * Math.sqrt(dup); ux[c] = v > cap ? cap : v < -cap ? -cap : v; }
        else ux[c] = 0;
      } else ux[c] = 0;
      if (k < nz - 1) {
        const q = fD[c] - fU[c + nx], dup = q >= 0 ? d[c] : d[c + nx];
        if (dup > dmin) { const v = q / (dx * dup), cap = fr * Math.sqrt(dup); wz[c] = v > cap ? cap : v < -cap ? -cap : v; }
        else wz[c] = 0;
      } else wz[c] = 0;
    }

    // vorticity-confinement velocity change per cell (gx, gz)
    const u = this.u, w = this.w;
    for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
      const c = k * nx + i;
      curl[c] = d[c] > dmin ? (0.5 * (w[c + 1] - w[c - 1]) - 0.5 * (u[c + nx] - u[c - nx])) / dx : 0;
    }
    for (let k = 2; k < nz - 2; k++) for (let i = 2; i < nx - 2; i++) {
      const c = k * nx + i;
      const ax = Math.abs(curl[c + 1]) - Math.abs(curl[c - 1]);
      const az = Math.abs(curl[c + nx]) - Math.abs(curl[c - nx]);
      const len = Math.hypot(ax, az);
      if (len > 1e-3 && d[c] > dmin) {
        const m = SWIRL * dx * curl[c] * dt / len;
        gx[c] = az * m; gz[c] = -ax * m;
      } else { gx[c] = 0; gz[c] = 0; }
    }

    // x faces, at grid position (i + 0.5, k)
    for (let k = 1; k < nz - 1; k++) for (let i = 0; i < nx - 1; i++) {
      const c = k * nx + i;
      if ((det[c] & 2) || (det[c + 1] & 1) || (d[c] <= dmin && d[c + 1] <= dmin)) continue;
      const v0 = ux[c]; let v = v0;
      const wv = 0.25 * (wz[c] + wz[c + 1] + wz[c - nx] + wz[c + 1 - nx]);
      let fx = i - v * s, fz = k - wv * s;
      fx = fx < 0 ? 0 : fx > nx - 2.001 ? nx - 2.001 : fx;
      fz = fz < 0 ? 0 : fz > nz - 1.001 ? nz - 1.001 : fz;
      const i0 = fx | 0, k0 = fz | 0;
      const a = sampleWet(ux, k0 * nx + i0, nx, fx - i0, fz - k0, v);
      v += (a - v) * thin(d[c] < d[c + 1] ? d[c] : d[c + 1]);
      v += 0.5 * (gx[c] + gx[c + 1]);
      if (v === v0) continue;
      const q0 = fR[c] - fL[c + 1];
      let q = q0 + (v - v0) * dx * (q0 >= 0 ? d[c] : d[c + 1]);
      const dn = q >= 0 ? c : c + 1, rc = q >= 0 ? c + 1 : c;
      if (b[rc] >= b[dn] + d[dn]) q = 0;             // never push water up a wall (bank, rock side)
      fR[c] = q > 0 ? q : 0; fL[c + 1] = q < 0 ? -q : 0;
    }

    // z faces, at grid position (i, k + 0.5)
    for (let k = 0; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
      const c = k * nx + i;
      if ((det[c] & 8) || (det[c + nx] & 4) || (d[c] <= dmin && d[c + nx] <= dmin)) continue;
      const v0 = wz[c]; let v = v0;
      const uv = 0.25 * (ux[c] + ux[c - 1] + ux[c + nx] + ux[c + nx - 1]);
      let fx = i - uv * s, fz = k - v * s;
      fx = fx < 0 ? 0 : fx > nx - 1.001 ? nx - 1.001 : fx;
      fz = fz < 0 ? 0 : fz > nz - 2.001 ? nz - 2.001 : fz;
      const i0 = fx | 0, k0 = fz | 0;
      const a = sampleWet(wz, k0 * nx + i0, nx, fx - i0, fz - k0, v);
      v += (a - v) * thin(d[c] < d[c + nx] ? d[c] : d[c + nx]);
      v += 0.5 * (gz[c] + gz[c + nx]);
      if (v === v0) continue;
      const q0 = fD[c] - fU[c + nx];
      let q = q0 + (v - v0) * dx * (q0 >= 0 ? d[c] : d[c + nx]);
      const dn = q >= 0 ? c : c + nx, rc = q >= 0 ? c + nx : c;
      if (b[rc] >= b[dn] + d[dn]) q = 0;
      fD[c] = q > 0 ? q : 0; fU[c + nx] = q < 0 ? -q : 0;
    }
  }

  // S: settings. emit: null (pure heightfield) or fn(x, y, z, vx, vy, vz, vol).
  step(dt, S, emit) {
    const grid = this.grid, { nx, nz, dx } = grid, b = grid.height;
    const d = this.d, fL = this.f[L], fR = this.f[R], fU = this.f[U], fD = this.f[D];
    const det = this.det, g = S.gravity, A = dx * dx, Vp = S.dropletVolume;
    const drop = DETACH_DROP, bedDrop = drop * 0.5, foamImpact = FOAM_IMPACT * S.foam;
    // Pour-over test for the face of cell c toward st (cell step; room = cells to the edge):
    // returns the first standing water ahead (up to 4 cells) if it is less than MIN_FALL
    // below the surface Hi, else -1. pourH is how far the water drops onto it.
    let pourH = 0;
    const pourTo = (c, st, room, Hi) => {
      for (let n = 1; n <= 4 && n <= room; n++) {
        const cn = c + st * n;
        if (d[cn] >= POOL) { pourH = Hi - b[cn] - d[cn]; return pourH < MIN_FALL ? cn : -1; }
      }
      return -1;
    };

    // 1. inflow
    const src = this.source;
    if (src.length && S.flow > 0) {
      const add = S.flow * dt / (src.length * A);
      for (let s = 0; s < src.length; s++) d[src[s]] += add;
      this.volIn += S.flow * dt;
    }

    // 2. outflow per face: pipe flow, or critical flow where the face is a free overfall
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        const c = k * nx + i, di = d[c];
        if (di <= 1e-6) { fL[c] = fR[c] = fU[c] = fD[c] = 0; det[c] = 0; continue; }
        const bi = b[c], Hi = bi + di, crit = Math.sqrt(g * di);
        const acc = dt * g * di, fr = dt * S.friction / (di > 0.02 ? di : 0.02) / (dx * di);
        const weir = WEIR * dx * di * crit, deep = di >= POOL;
        let flags = 0, f, dh, cn;

        if (i > 0) {
          cn = c - 1; dh = Hi - b[cn] - d[cn];
          if (emit && dh > drop && bi - b[cn] > bedDrop && !(deep && pourTo(c, -1, i, Hi) >= 0)) { f = weir; flags |= 1; }
          else { f = fL[c] + acc * dh; f = f > 0 ? f / (1 + fr * f) : 0; }
          fL[c] = f;
        } else fL[c] = 0;

        if (i < nx - 1) {
          cn = c + 1; dh = Hi - b[cn] - d[cn];
          if (emit && dh > drop && bi - b[cn] > bedDrop && !(deep && pourTo(c, 1, nx - 1 - i, Hi) >= 0)) { f = weir; flags |= 2; }
          else { f = fR[c] + acc * dh; f = f > 0 ? f / (1 + fr * f) : 0; }
          fR[c] = f;
        } else fR[c] = 0;

        if (k > 0) {
          cn = c - nx; dh = Hi - b[cn] - d[cn];
          if (emit && dh > drop && bi - b[cn] > bedDrop && !(deep && pourTo(c, -nx, k, Hi) >= 0)) { f = weir; flags |= 4; }
          else { f = fU[c] + acc * dh; f = f > 0 ? f / (1 + fr * f) : 0; }
          fU[c] = f;
        } else fU[c] = 0;

        if (k < nz - 1) {
          cn = c + nx; dh = Hi - b[cn] - d[cn];
          if (emit && dh > drop && bi - b[cn] > bedDrop && !(deep && pourTo(c, nx, nz - 1 - k, Hi) >= 0)) { f = weir; flags |= 8; }
          else { f = fD[c] + acc * dh; f = f > 0 ? f / (1 + fr * f) : 0; }
          fD[c] = f;
        } else fD[c] = dx * di * crit;          // open +z boundary (critical outflow)

        const sum = fL[c] + fR[c] + fU[c] + fD[c], maxOut = di * A / dt;
        if (sum > maxOut) {                     // a cell cannot give more than it holds
          const s = maxOut / sum;
          fL[c] *= s; fR[c] *= s; fU[c] *= s; fD[c] *= s;
        }
        det[c] = flags;
      }
    }

    // 3. depths and cell velocities
    const u = this.u, w = this.w;
    let maxSp = 0;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        const c = k * nx + i;
        const inL = i > 0 && !(det[c - 1] & 2) ? fR[c - 1] : 0;
        const inR = i < nx - 1 && !(det[c + 1] & 1) ? fL[c + 1] : 0;
        const inU = k > 0 && !(det[c - nx] & 8) ? fD[c - nx] : 0;
        const inD = k < nz - 1 && !(det[c + nx] & 4) ? fU[c + nx] : 0;
        const out = fL[c] + fR[c] + fU[c] + fD[c];
        const d0 = d[c];
        let d1 = d0 + dt * (inL + inR + inU + inD - out) / A;
        if (d1 < 0) d1 = 0;
        d[c] = d1;
        if (k === nz - 1) this.volOut += fD[c] * dt;
        const db = 0.5 * (d0 + d1);
        if (db > 1e-4) {
          const s = 0.5 / (dx * (db > 0.01 ? db : 0.01));
          let uu = (inL - fL[c] + fR[c] - inR) * s, ww = (inU - fU[c] + fD[c] - inD) * s;
          const sp = Math.hypot(uu, ww);
          if (sp > MAX_SPEED) { uu *= MAX_SPEED / sp; ww *= MAX_SPEED / sp; }
          if (sp > maxSp) maxSp = sp;
          u[c] = uu; w[c] = ww;
        } else { u[c] = 0; w[c] = 0; }
      }
    }
    this.maxSpeed = maxSp > MAX_SPEED ? MAX_SPEED : maxSp;

    // 4. water that went over a free fall: into droplets, or straight into the water just below
    if (emit) {
      const accv = this.acc, foamNow = this.foam;
      for (let c = 0; c < d.length; c++) {
        const flags = det[c];
        if (!flags) continue;
        const i = c % nx, k = (c / nx) | 0;
        for (let dir = 0; dir < 4; dir++) {
          if (!(flags & (1 << dir))) continue;
          // a film pouring into water just below: no droplets, the volume joins that water
          const tgt = pourTo(c, DIRX[dir] + DIRZ[dir] * nx, dir === 0 ? i : dir === 1 ? nx - 1 - i : dir === 2 ? k : nz - 1 - k, b[c] + d[c]);
          if (tgt >= 0) {
            const vol = this.f[dir][c] * dt + accv[c * 4 + dir];
            accv[c * 4 + dir] = 0;
            d[tgt] += vol / A;
            const fo = foamNow[tgt] + foamImpact * vol / Vp * Math.min(1, Math.sqrt(2 * g * (pourH > 0 ? pourH : 0)) / 6);
            foamNow[tgt] = fo > 2 ? 2 : fo;
            continue;
          }
          const a = accv[c * 4 + dir] + this.f[dir][c] * dt;
          if (a < Vp) { accv[c * 4 + dir] = a; continue; }
          accv[c * 4 + dir] = 0;
          const count = Math.min(6, Math.floor(a / Vp)), vol = a / count;
          const ex = DIRX[dir], ez = DIRZ[dir];
          const cn = c + ex + ez * nx;
          const di = d[c] + a / A;             // depth before this volume left
          const along = u[c] * ex + w[c] * ez;
          const speed = Math.max(Math.sqrt(g * di), along);
          const floor = b[cn] + d[cn] + 0.02;
          for (let q = 0; q < count; q++) {
            const side = (Math.random() - 0.5) * dx;
            const x = grid.cellX(i) + ex * (dx * 0.52) + ez * side;
            const z = grid.cellZ(k) + ez * (dx * 0.52) + ex * side;
            const y = Math.max(b[c] + Math.random() * di, floor);
            const sv = speed * (0.85 + 0.3 * Math.random());
            emit(x, y, z, ex * sv + ez * ez * u[c], 0, ez * sv + ex * ex * w[c], vol);
          }
        }
      }
    }

    this._momentum(dt, g);

    // 5. foam (carried by the flow, fading, made where the flow is fast for its depth and
    //    where it meets rocks), rock spray, wetness and soil soaking up spray.
    const foam = this.foam, foam2 = this._foam2, wet = this.wet, soil = grid.soil, base = grid.ground;
    const foamRate = FOAM_RATE * S.foam, rockFoam = S.foam, spray = emit ? S.spray : 0;
    const rocks = rockFoam > 0 || spray > 0, accv = this.acc, Vs = Vp / 3;   // spray droplets are a third of a fall droplet
    const decay = Math.exp(-FOAM_DECAY * dt), dry = Math.exp(-dt / WET_DRY);
    // Soil soaks up water that is only a film or shallow puddle (SOAK_DEPTH or less, and not
    // touching deeper water). The river's own margins are left alone.
    const soak = SEEP * dt;
    let seeped = 0;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        const c = k * nx + i;
        let di = d[c];
        if (di > 0 && di <= SOAK_DEPTH && soil[c] > 0.5 &&
            !(i > 0 && d[c - 1] > SOAK_DEPTH) && !(i < nx - 1 && d[c + 1] > SOAK_DEPTH) &&
            !(k > 0 && d[c - nx] > SOAK_DEPTH) && !(k < nz - 1 && d[c + nx] > SOAK_DEPTH)) {
          const s = di < soak ? di : soak;
          di -= s; d[c] = di; seeped += s;
        }
        wet[c] = di > 0.002 ? 1 : wet[c] * dry;
        if (di < 1e-3) { foam2[c] = 0; continue; }
        let fx = i - u[c] * dt / dx, fz = k - w[c] * dt / dx;
        fx = fx < 0 ? 0 : fx > nx - 1.001 ? nx - 1.001 : fx;
        fz = fz < 0 ? 0 : fz > nz - 1.001 ? nz - 1.001 : fz;
        const i0 = fx | 0, k0 = fz | 0, tx = fx - i0, tz = fz - k0, c0 = k0 * nx + i0;
        let v = (foam[c0] * (1 - tx) + foam[c0 + 1] * tx) * (1 - tz) +
                (foam[c0 + nx] * (1 - tx) + foam[c0 + nx + 1] * tx) * tz;
        v *= decay;
        const uc = u[c], wc = w[c], sp = Math.hypot(uc, wc);
        const fr = sp / Math.sqrt(g * di) - FOAM_FROUDE;
        if (fr > 0) v += dt * foamRate * (fr > 2 ? 2 : fr);
        if (rocks && sp > 0.4 && di > 0.03 && i > 1 && i < nx - 2 && k > 1 && k < nz - 2) {
          // top: 0..1 on a rock under shallow water. contact: also 1 beside a rock that stands in the flow.
          // hit: speed at which the current runs into that rock. The cell against the rock is nearly
          // stalled, so the approach speed is read from the two cells upstream of the face as well.
          const bc = b[c], need = bc + 0.6 * di, top = bc - base[c] > 0.1 && di < 0.4 ? 1 - di / 0.4 : 0;
          let contact = top, hit = 0, hd = -1;
          for (let dir = 0; dir < 4; dir++) {
            const ex = DIRX[dir], ez = DIRZ[dir], st = ex + ez * nx, cn = c + st;
            if (b[cn] < need || b[cn] - base[cn] < 0.1) continue;
            contact = 1;
            let vn = 2 * (uc * ex + wc * ez);
            const c1 = c - st, c2 = c1 - st;
            if (d[c1] > 0.05) { const v1 = u[c1] * ex + w[c1] * ez; if (v1 > vn) vn = v1; }
            if (d[c1] > 0.05 && d[c2] > 0.05) { const v2 = u[c2] * ex + w[c2] * ez; if (v2 > vn) vn = v2; }
            if (vn > hit) { hit = vn; hd = dir; }
          }
          if (contact > 0) {
            const e = (sp + 0.5 * hit - 0.8) / 1.5;
            if (e > 0) v += dt * rockFoam * 3 * contact * (e > 2 ? 2 : e);
            // spray: thrown up where the current hits a rock (impact), or carried off the top of a
            // rock it is racing over. Either way it starts with the water's own speed and heading.
            const impact = hd >= 0 && hit > SPRAY_SPEED, vs = impact ? hit : top > 0.3 ? sp : 0;
            if (spray > 0 && vs > SPRAY_SPEED && di > 0.06) {
              let vol = spray * 0.04 * dx * (di < 0.4 ? di : 0.4) * (vs - SPRAY_SPEED) * dt;
              if (vol > 0.1 * di * A) vol = 0.1 * di * A;
              di -= vol / A; d[c] = di;
              const slot = c * 4 + (impact ? hd : 0), acc = accv[slot] + vol;
              if (acc < Vs) accv[slot] = acc;
              else {
                accv[slot] = 0;
                const count = Math.min(6, Math.floor(acc / Vs)), pv = acc / count, H = bc + di, x = grid.cellX(i), z = grid.cellZ(k);
                if (impact) {
                  const ex = DIRX[hd], ez = DIRZ[hd], cn = c + ex + ez * nx;
                  const over = b[cn] < H + 0.6 * vs * vs / (2 * g);   // low rock: the water goes over the top
                  const ut = uc * ez * ez, wt = wc * ex * ex;           // flow along the rock face
                  for (let q = 0; q < count; q++) {
                    const side = (Math.random() - 0.5) * dx, j = (Math.random() - 0.5) * 0.5 * vs;
                    const fwd = over ? vs * (0.3 + 0.3 * Math.random()) : -vs * (0.05 + 0.2 * Math.random());
                    emit(x + ex * dx * 0.45 + ez * side, (over && b[cn] > H ? b[cn] : H) + 0.03, z + ez * dx * 0.45 + ex * side,
                      ex * fwd + ut + ez * ez * j, vs * (over ? 0.3 + 0.3 * Math.random() : 0.45 + 0.4 * Math.random()), ez * fwd + wt + ex * ex * j, pv);
                  }
                } else {
                  for (let q = 0; q < count; q++) {
                    const m = 0.9 + 0.3 * Math.random(), j = 0.25 * vs;
                    emit(x + (Math.random() - 0.5) * dx, H + 0.03, z + (Math.random() - 0.5) * dx,
                      uc * m + (Math.random() - 0.5) * j, vs * (0.15 + 0.35 * Math.random()), wc * m + (Math.random() - 0.5) * j, pv);
                  }
                }
              }
            }
          }
        }
        foam2[c] = v > 2 ? 2 : v;
      }
    }
    this.foam = foam2; this._foam2 = foam;
    this.volSeep += seeped * A;
  }
}

// ---------------------------------------------------------------------------------------
// Droplets: each carries a volume of water through the air and returns it to the heightfield
// where it lands. What it lands on decides what happens (kind, also passed to onLand):
//   0 water : a body of water (ROCK_DEPTH or deeper). The droplet soaks in.
//   1 rock  : a hard hit (over HARD m/s) bounces off as spray. A spent drop becomes runoff:
//             it slides downhill in low skips, gaining speed with the slope and losing a
//             quarter of it each skip, so it runs off slopes and comes to rest on flat rock,
//             where it soaks in.
//   2 soil  : at most one small dull splash, then it soaks in and leaves a wet mark.
// Bounces and skips happen with probability settings.spray (up to 1). A droplet keeps its
// volume throughout, so nothing is lost; after MAX_HOPS it soaks in wherever it is.
// A droplet that flies sideways into the face of a wall or boulder (the ground there is more
// than WALL above it) splatters: it loses its speed into the wall, wets it and falls down it.
// Wind drags airborne droplets toward the local air velocity at WIND_GRIP x wind speed per
// second, fine spray half as fast again. Thick water resists: the rate is divided by
// 1 + (droplets in the same grid column) / WIND_BULK, so the body of a heavy fall keeps
// falling while its fringes and loose spray are carried off.
class Droplets {
  constructor(max) {
    this.max = max; this.n = 0;
    this.px = new Float32Array(max); this.py = new Float32Array(max); this.pz = new Float32Array(max);
    this.vx = new Float32Array(max); this.vy = new Float32Array(max); this.vz = new Float32Array(max);
    this.vol = new Float32Array(max);
    this.hops = new Uint8Array(max);    // times this droplet has bounced or skipped
    this.lost = 0;                      // volume that left the grid
    this.crowd = null; this._crowd = null;
  }

  reset() { this.n = 0; this.lost = 0; }

  emit(x, y, z, vx, vy, vz, vol) {
    if (this.n >= this.max) {           // pool full: keep the volume, fold it into a live droplet
      this.vol[(Math.random() * this.n) | 0] += vol;
      return;
    }
    const i = this.n++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.vol[i] = vol; this.hops[i] = 0;
  }

  volume() { let s = 0; for (let i = 0; i < this.n; i++) s += this.vol[i]; return s; }

  step(dt, S, grid, river, onLand, wind) {
    const { px, py, pz, vx, vy, vz, vol, hops } = this;
    const g = S.gravity, Vp = S.dropletVolume, damp = 1 - DRAG * dt, turb = TURBULENCE * dt;
    const grip = wind ? WIND_GRIP * dt : 0, fine = 0.5 * Vp, invBulk = 1 / WIND_BULK;
    if (grip > 0 && !this.crowd) { this.crowd = new Uint16Array(grid.n); this._crowd = new Uint16Array(grid.n); }
    const crowd = this.crowd, crowdNext = this._crowd;       // droplets per column: last step's, and this step's being counted
    const b = grid.height, base = grid.ground, soil = grid.soil, d = river.d, wet = river.wet;
    const wetAdd = 1.5 * dt, splash = S.spray < 1 ? S.spray : 1, foamImpact = FOAM_IMPACT * S.foam;
    const nx = grid.nx, nz = grid.nz, inv2dx = 0.5 / grid.dx;
    for (let i = this.n - 1; i >= 0; i--) {
      vx[i] = vx[i] * damp + (Math.random() - 0.5) * turb;
      vz[i] = vz[i] * damp + (Math.random() - 0.5) * turb;
      vy[i] = vy[i] * damp - g * dt;
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      const c = grid.cellAt(px[i], pz[i]);
      let dead = false;
      if (c < 0) { this.lost += vol[i]; dead = true; }
      else {
        const surf = b[c] + d[c];
        if (py[i] <= surf) {
          if (surf - py[i] > WALL) {
            const x0 = px[i] - vx[i] * dt, z0 = pz[i] - vz[i] * dt, c0 = grid.cellAt(x0, z0);
            if (c0 >= 0 && c0 !== c && b[c0] + d[c0] < py[i] - vy[i] * dt) {
              let wx = (c0 % nx) - (c % nx), wz = ((c0 / nx) | 0) - ((c / nx) | 0);     // out of the wall
              const wl = Math.hypot(wx, wz); wx /= wl; wz /= wl;
              const vn = vx[i] * wx + vz[i] * wz;
              if (vn < 0) {
                if (onLand && vn < -3) onLand(x0, py[i], z0, -vn, vol[i], 1);
                const r = 1.1 + 0.15 * Math.random();
                vx[i] = (vx[i] - r * vn * wx) * 0.7; vz[i] = (vz[i] - r * vn * wz) * 0.7;
              }
              px[i] = x0; pz[i] = z0; wet[c] = 1;
              continue;
            }
          }
          const speed = Math.hypot(vx[i], vy[i], vz[i]);
          const kind = d[c] >= ROCK_DEPTH ? 0 : soil[c] > 0.5 && b[c] - base[c] < 0.05 ? 2 : 1;
          if (onLand) onLand(px[i], surf, pz[i], speed, vol[i], kind);
          let stays = false;
          if (kind && hops[i] < MAX_HOPS && Math.random() < splash) {
            const ci = c % nx, ck = (c / nx) | 0;
            let ax = -(b[ci < nx - 1 ? c + 1 : c] - b[ci > 0 ? c - 1 : c]) * inv2dx;
            let az = -(b[ck < nz - 1 ? c + nx : c] - b[ck > 0 ? c - nx : c]) * inv2dx;
            let ay = 1 / Math.hypot(ax, 1, az); ax *= ay; az *= ay;       // surface normal
            if (speed > HARD) {
              if (kind === 1 || hops[i] === 0) {
                // bounce: lively off rock, a small dull splash off soil
                let vn = vx[i] * ax + vy[i] * ay + vz[i] * az;
                if (vn >= 0) { ax = 0; ay = 1; az = 0; vn = vy[i]; }
                const dull = kind === 2;
                const r = dull ? 0.06 + 0.06 * Math.random() : 0.2 + 0.2 * Math.random(), j = speed * (dull ? 0.06 : 0.22);
                vx[i] = (vx[i] - 2 * vn * ax) * r + (Math.random() - 0.5) * j;
                vz[i] = (vz[i] - 2 * vn * az) * r + (Math.random() - 0.5) * j;
                vy[i] = Math.abs((vy[i] - 2 * vn * ay) * r) + (dull ? 0.15 : 0.3);
                stays = true;
              }
            } else if (kind === 1) {
              // runoff: (ax, az) is the downhill direction scaled by the steepness
              const hx = vx[i] * 0.75 + ax * 4 + (Math.random() - 0.5) * 0.3;
              const hz = vz[i] * 0.75 + az * 4 + (Math.random() - 0.5) * 0.3;
              if (hx * hx + hz * hz > 0.12) {             // still moving (> ~0.35 m/s); otherwise it has come to rest
                vx[i] = hx; vz[i] = hz; vy[i] = 0.35 + 0.25 * Math.random();
                stays = true;
              }
            }
          }
          if (stays) {
            hops[i]++;
            py[i] = surf + 0.02;
            wet[c] = 1;
          } else {
            river.deposit(c, vol[i], foamImpact * vol[i] / Vp * Math.min(1, speed / 6));
            dead = true;
          }
        } else {
          const wv = wet[c] + wetAdd; wet[c] = wv > 1 ? 1 : wv;
          if (grip > 0) {
            crowdNext[c]++;
            let k = grip * wind.air(c, px[i], py[i], pz[i], py[i] - surf) * (vol[i] < fine ? 1.5 : 1) / (1 + crowd[c] * invBulk);
            if (k > 1) k = 1;
            vx[i] += (wind.ax - vx[i]) * k; vy[i] += (wind.ay - vy[i]) * k; vz[i] += (wind.az - vz[i]) * k;
          }
        }
      }
      if (dead) {
        const l = --this.n;
        px[i] = px[l]; py[i] = py[l]; pz[i] = pz[l];
        vx[i] = vx[l]; vy[i] = vy[l]; vz[i] = vz[l];
        vol[i] = vol[l]; hops[i] = hops[l];
      }
    }
    if (grip > 0) { this.crowd = crowdNext; this._crowd = crowd; crowd.fill(0); }
  }
}

// Mist: drifting puffs with no volume, only for the look. Mist rides the wind.
class Mist {
  constructor(max) {
    this.max = max; this.n = 0; this._tick = 0;
    this.px = new Float32Array(max); this.py = new Float32Array(max); this.pz = new Float32Array(max);
    this.vx = new Float32Array(max); this.vy = new Float32Array(max); this.vz = new Float32Array(max);
    this.life = new Float32Array(max);  // 1 -> 0
    this.rate = new Float32Array(max);
  }
  reset() { this.n = 0; }
  spawn(x, y, z, speed) {
    // when full, replace a random puff so no source (pool or rock) is starved
    const i = this.n < this.max ? this.n++ : (Math.random() * this.max) | 0, a = Math.random() * 6.283, s = speed * (0.05 + 0.12 * Math.random());
    this.px[i] = x; this.py[i] = y + 0.05; this.pz[i] = z;
    this.vx[i] = Math.cos(a) * s; this.vz[i] = Math.sin(a) * s + 0.3;
    this.vy[i] = speed * (0.08 + 0.18 * Math.random());
    this.life[i] = 1; this.rate[i] = 1 / (1.2 + 2.2 * Math.random());
  }
  step(dt, wind, grid) {
    const { px, py, pz, vx, vy, vz, life, rate } = this;
    const damp = 1 - 1.4 * dt, kw = Math.min(1, 16 * dt), tick = ++this._tick;
    for (let i = this.n - 1; i >= 0; i--) {
      vx[i] *= damp; vz[i] *= damp; vy[i] = vy[i] * damp - 1.2 * dt;
      if (wind && !((i + tick) & 3)) {                    // each puff reads the air every 4th step
        const c = grid.cellAt(px[i], pz[i]);
        wind.air(c, px[i], py[i], pz[i], c >= 0 ? py[i] - grid.height[c] : 2);
        vx[i] += (wind.ax - vx[i]) * kw; vy[i] += (wind.ay - vy[i]) * kw; vz[i] += (wind.az - vz[i]) * kw;
      }
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      life[i] -= rate[i] * dt;
      if (life[i] <= 0) {
        const l = --this.n;
        px[i] = px[l]; py[i] = py[l]; pz[i] = pz[l];
        vx[i] = vx[l]; vy[i] = vy[l]; vz[i] = vz[l];
        life[i] = life[l]; rate[i] = rate[l];
      }
    }
  }
}

// ---------------------------------------------------------------------------------------
// Wind over the terrain. The ground shapes it through two per-cell heights, rebuilt when the
// direction or the terrain changes:
//   lee  : below this height a point is in the wind shadow of higher ground upwind. Slack,
//          churning air: a quarter of the wind speed.
//   wall : below this height the wind is running into ground just ahead. It slows and turns
//          upward, which is what blows a waterfall back up its own cliff.
// Close to the ground the wind is slower (40 % at the surface, full speed from 1.5 m up).
//
// Gusts are random, not a repeating wave: squalls tens of metres across with smaller ones
// inside them drift downwind and keep changing, the whole field surges and lulls over time
// (the three-sine mix Atoms World uses), and every droplet gets its own small kicks. Each gust
// changes the speed, swings the wind sideways and lifts or presses it. The swing grows with
// the wind: at gust 0.35 about +-17 % and +-5 deg in a breeze, +-50 % and +-20 deg from
// 45 m/s. Gusts reach past the edge of the grid, so blown mist keeps breaking up.
const TN = 128, TM = TN - 1, LEE_SLOPE = 0.35, LEE_REACH = 80, WALL_REACH = 16;
const PICKS = 300;        // surface cells tested for blown spray each step
const TEAR = 9;           // wind speed just above the water (m/s) at which spray starts to tear off

// Smooth random field that tiles, about -1..1 (strong gusts and lulls saturate): a sum of random waves.
function gustTable() {
  const t = new Float32Array(TN * TN), waves = [];
  for (let q = 0; q < 20; q++) waves.push([(2 + ((Math.random() * 6) | 0)) * (Math.random() < 0.5 ? -1 : 1), 1 + ((Math.random() * 7) | 0), Math.random() * 6.2832, 0.6 + 0.8 * Math.random()]);
  let sum = 0;
  for (let j = 0; j < TN; j++) for (let i = 0; i < TN; i++) {
    let v = 0;
    for (const w of waves) v += w[3] * Math.sin((i * w[0] + j * w[1]) * 6.2832 / TN + w[2]);
    t[j * TN + i] = v; sum += v * v;
  }
  const k = 0.5 / Math.sqrt(sum / (TN * TN));
  for (let q = 0; q < t.length; q++) { const v = t[q] * k; t[q] = v > 1 ? 1 : v < -1 ? -1 : v; }
  return t;
}

class Wind {
  constructor(grid) {
    this.grid = grid;
    this.lee = new Float32Array(grid.n);
    this.wall = new Float32Array(grid.n);
    this.speed = 0; this.dirX = 0; this.dirZ = 1; this.time = 0;
    this.ax = 0; this.ay = 0; this.az = 0;      // air velocity from the last air() call
    this._dir = NaN;
    this._t1 = gustTable(); this._t2 = gustTable();
    this.swing = 0; this.veer = 0; this.surge = 1;      // gust strength now: speed swing, sideways swing (fractions), field-wide factor
    this._o1 = 0; this._o2 = 0; this._oc = 0;           // how far the gust layers have drifted
  }

  invalidate() { this._dir = NaN; }             // terrain changed

  // w: settings.wind
  set(w, dt) {
    this.speed = w.speed; this.time += dt;
    const g = w.gusts ? w.gust || 0 : 0, t = this.time, U = w.speed;
    let sl = (U - 8) / 42; sl = sl < 0 ? 0 : sl > 1 ? 1 : sl; sl = sl * sl * (3 - 2 * sl);   // 0 in a breeze, 1 from 50 m/s
    this.swing = g * (0.6 + 1.2 * sl); this.veer = g * (0.35 + sl);
    this.surge = 1 + 0.4 * this.swing * (Math.sin(t * 1.43) * 0.42 + Math.sin(t * 0.57 + 0.7) * 0.34 + Math.sin(t * 0.19 + 1.4) * 0.24);
    // squalls ride downwind at 70 % of the wind, the smaller gusts inside them at 45 %, and both slide sideways slowly
    this._o1 = 8192 - (0.7 * U * t) % TN; this._o2 = 8192 - (0.45 * U * t * 3.3) % TN; this._oc = 8192 + (0.07 * U * t + 1.3 * t) % TN;
    if (w.dir !== this._dir) {
      this._dir = w.dir;
      const a = w.dir * Math.PI / 180;
      this.dirX = Math.cos(a); this.dirZ = Math.sin(a);
      this._shape();
    }
  }

  _shape() {
    const { nx, nz, dx, height: h } = this.grid, lee = this.lee, wall = this.wall, ex = this.dirX, ez = this.dirZ;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      let l = -1e9, wl = -1e9;
      for (let s = 1; s <= LEE_REACH; s++) {
        const ii = Math.round(i - ex * s), kk = Math.round(k - ez * s);
        if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) break;
        const v = h[kk * nx + ii] - LEE_SLOPE * s * dx;
        if (v > l) l = v;
      }
      for (let s = 1; s <= WALL_REACH; s++) {
        const ii = Math.round(i + ex * s), kk = Math.round(k + ez * s);
        if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) break;
        const v = h[kk * nx + ii] - s * dx;
        if (v > wl) wl = v;
      }
      lee[k * nx + i] = l; wall[k * nx + i] = wl;
    }
  }

  // Air velocity at (x, y, z) over cell c (c < 0: off the grid, open air), hgt above the ground
  // or water there. Sets ax, ay, az and returns the horizontal wind speed.
  air(c, x, y, z, hgt) {
    let f = 1, up = 0, us = this.speed;
    if (c >= 0) {
      f = (y - this.lee[c] + 1) * 0.5; f = f < 0 ? 0 : f > 1 ? 1 : f;              // 0 in the wind shadow, 1 clear of it
      up = (this.wall[c] - y) / 1.5; up = up < 0 ? 0 : up > 1 ? 1 : up;            // 1 hard against a wall
      us *= (0.25 + 0.75 * f) * (0.4 + 0.6 * (hgt > 1.5 ? 1 : hgt < 0 ? 0 : hgt / 1.5));
    }
    const ex = this.dirX, ez = this.dirZ, sw = this.swing;
    let side = 0, lift = 0, kick = this.speed * 0.5 * (1 - f);                      // kick: churn in the lee
    if (sw > 0) {
      const al = x * ex + z * ez, cr = x * ez - z * ex, t1 = this._t1, t2 = this._t2;
      const i1 = (al + this._o1) | 0, j1 = (cr + this._oc) | 0, i2 = (al * 3.3 + this._o2) | 0, j2 = (cr * 3.3 + this._oc) | 0;
      const m = this.surge + sw * (0.65 * t1[((j1 & TM) << 7) | (i1 & TM)] + 0.35 * t2[((j2 & TM) << 7) | (i2 & TM)]);
      us *= m < 0.2 ? 0.2 : m;
      side = us * this.veer * (0.65 * t2[(((i1 + 41) & TM) << 7) | ((j1 + 17) & TM)] + 0.35 * t1[(((i2 + 73) & TM) << 7) | ((j2 + 29) & TM)]);
      lift = us * this.veer * 0.3 * t1[(((j1 + 89) & TM) << 7) | ((i1 + 53) & TM)];
      kick += us * 0.2 * sw;
    }
    const fwd = us * (1 - 0.6 * up);
    this.ax = ex * fwd - ez * side; this.az = ez * fwd + ex * side; this.ay = us * 0.6 * up + lift;
    if (kick > 0) { this.ax += (Math.random() - 0.5) * kick; this.ay += (Math.random() - 0.5) * kick; this.az += (Math.random() - 0.5) * kick; }
    return us;
  }

  // What a strong wind does to the water itself, beyond pushing droplets:
  //  - tears spray off open water: volume leaves the heightfield as fine droplets, with a puff
  //    of mist and a fleck of foam (whitecaps). settings.spray scales it.
  //  - shreds falling water into mist.
  blow(dt, S, river, droplets, mist) {
    const grid = this.grid, { nx, dx, n } = grid, b = grid.height, d = river.d, A = dx * dx, Vs = S.dropletVolume / 3;
    const gain = S.spray * 0.03 * dt * n / PICKS;
    if (gain > 0) for (let q = 0; q < PICKS; q++) {
      const c = (Math.random() * n) | 0, dc = d[c];
      if (dc < 0.05) continue;
      const x = grid.cellX(c % nx), z = grid.cellZ((c / nx) | 0), y = b[c] + dc;
      const us = this.air(c, x, y + 0.3, z, 0.3) - TEAR;
      if (us <= 0 || Math.random() > gain * us * Math.sqrt(us)) continue;
      const fo = river.foam[c] + 0.25; river.foam[c] = fo > 2 ? 2 : fo;
      mist.spawn(x, y, z, us);
      if (dc * A < 4 * Vs) continue;
      d[c] = dc - Vs / A;
      droplets.emit(x + (Math.random() - 0.5) * dx, y + 0.05, z + (Math.random() - 0.5) * dx,
        river.u[c] + this.ax * 0.3, 0.4 + 0.05 * us * Math.random(), river.w[c] + this.az * 0.3, Vs);
    }
    for (let q = droplets.n < 120 ? droplets.n : 120; q > 0; q--) {
      const i = (Math.random() * droplets.n) | 0, c = grid.cellAt(droplets.px[i], droplets.pz[i]);
      if (c < 0) continue;
      this.air(c, droplets.px[i], droplets.py[i], droplets.pz[i], droplets.py[i] - b[c] - d[c]);
      const rel = Math.hypot(this.ax - droplets.vx[i], this.az - droplets.vz[i]);
      if (rel > 8 && Math.random() < (rel - 8) * 0.04) mist.spawn(droplets.px[i], droplets.py[i], droplets.pz[i], rel * 0.3);
    }
  }
}

// The lab's test scene as plain data: the waterfall terrain and where its rocks go.
// Plain JavaScript (no three.js), so the simulation check can run it in Node.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
import { Grid } from '../water/WaterSim.js';

export const TERRAIN_DEFAULTS = {
  width: 24, length: 64, dx: 0.25, seed: 7,
  lipZ: 18, cliffHeight: 12, cliffRun: 2.0,
  upperSlope: 0.02, lowerSlope: 0.06,
  upperHalfWidth: 3.0, lowerHalfWidth: 3.6,
  bankHeight: 2.6, bankRun: 2.5,
  poolDepth: 1.6, poolRadius: 5.0,
  meanderAmp: 2.2, meanderFreq: 0.16,
  noiseAmp: 0.35, cliffRough: 1.2,
  ledgeSide: 1, ledgeOut: 2.0, ledgeAngle: 38,   // chute sticking out at the top of one side (0 = none, -1 left, 1 right)
  bench: true, benchLevel: 0.5, benchOut: 2.2,   // shelf part-way down the other side
  sourceZ: 1.5, sourceLength: 1.5, sourceHalfWidth: 2.2,   // strip across the upper river where the water comes in
};

export const ROCK_DEFAULTS = {
  useModels: true, seed: 3,
  lipCount: 2, poolCount: 5, upperCount: 5, riverCount: 28, bankCount: 12, cliffCount: 6,
  minSize: 0.6, maxSize: 2.6, sink: 0.35,
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Small seeded random number generator ("mulberry32", Tommy Ettinger, public domain).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Seeded 2D value noise summed over octaves; fbm(x, y, octaves) is roughly in [-1, 1].
export function makeFbm(seed) {
  const rnd = mulberry32(seed);
  const perm = new Uint8Array(512), val = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; val[i] = rnd() * 2 - 1; }
  for (let i = 255; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const lat = (ix, iy) => val[perm[(ix & 255) + perm[iy & 255]]];
  function noise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = lat(ix, iy), b = lat(ix + 1, iy), c = lat(ix, iy + 1), d = lat(ix + 1, iy + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }
  return function fbm(x, y, octaves = 4) {
    let amp = 0.5, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise(x, y);
      norm += amp;
      x = x * 2.03 + 17.1; y = y * 2.03 + 5.3; amp *= 0.5;
    }
    return sum / norm;
  };
}

// Upper river (gentle) -> cliff (smooth step of cliffHeight over cliffRun) -> plunge pool ->
// lower river (gentle, meandering). The river runs toward +z; x is across it.
// Two optional features split the falls into three strips to compare:
//   ledge: on one side the lip sticks out `ledgeOut` further as a chute sloping at `ledgeAngle`
//   bench: on the other side a shelf `benchOut` deep at `benchLevel` of the cliff height
// The middle strip stays a plain free fall.
export class Terrain {
  constructor(tp) {
    this.tp = tp;
    const nx = Math.round(tp.width / tp.dx), nz = Math.round(tp.length / tp.dx);
    const grid = this.grid = new Grid({ nx, nz, dx: tp.dx, x0: -nx * tp.dx / 2, z0: 0 });
    const fbm = makeFbm(tp.seed), base = grid.ground, bank = grid.soil;
    const zp = this.poolZ(), pr2 = tp.poolRadius * tp.poolRadius * 0.5;
    const side = tp.ledgeSide || 0, bside = tp.bench ? (side ? -side : -1) : 0;
    const tanL = Math.tan((tp.ledgeAngle || 0) * Math.PI / 180);
    for (let k = 0; k < nz; k++) {
      const z = grid.cellZ(k);
      const t = this.cliffT(z);
      const up = tp.cliffHeight + (tp.lipZ - z) * tp.upperSlope;
      const lo = -(z - tp.lipZ - tp.cliffRun) * tp.lowerSlope;
      const bed = up * (1 - t) + lo * t;
      let bedL = bed, bedB = bed;
      if (side) {
        const zl = tp.lipZ + tp.ledgeOut, tl = smoothstep(zl, zl + tp.cliffRun, z);
        bedL = (up - clamp(z - tp.lipZ, 0, tp.ledgeOut) * tanL) * (1 - tl) + lo * tl;
      }
      if (bside) {
        const half = tp.cliffRun * 0.5, z1 = tp.lipZ + half, z2 = z1 + tp.benchOut;
        const t1 = smoothstep(tp.lipZ, z1, z), t2 = smoothstep(z2, z2 + half, z);
        const shelf = tp.cliffHeight * tp.benchLevel - clamp(z - z1, 0, tp.benchOut) * 0.08;
        bedB = lerp(lerp(up, shelf, t1), lo, t2);
      }
      const cx = this.channelCenter(z), hw = this.channelHalfWidth(z);
      const face = Math.sin(Math.PI * t);
      for (let i = 0; i < nx; i++) {
        const x = grid.cellX(i);
        const b = smoothstep(0, 1, (Math.abs(x - cx) - hw) / tp.bankRun);
        const dxp = x - cx, dzp = z - zp;
        const wl = side ? smoothstep(0.7, 1.3, dxp * side) * (1 - smoothstep(hw + 0.3, hw + 1.2, dxp * side)) : 0;
        const wb = bside ? smoothstep(0.7, 1.3, dxp * bside) * (1 - smoothstep(hw + 0.3, hw + 1.2, dxp * bside)) : 0;
        let y = bed + wl * (bedL - bed) + wb * (bedB - bed) + tp.bankHeight * b;
        y -= tp.poolDepth * Math.exp(-(dxp * dxp + dzp * dzp) / pr2);
        y += tp.noiseAmp * (0.35 + 0.65 * b) * fbm(x * 0.35, z * 0.35, 4);
        y += tp.cliffRough * face * (1 - 0.7 * Math.max(wl, wb)) * fbm(x * 0.9 + 31, z * 2.5, 3);
        base[k * nx + i] = y;
        bank[k * nx + i] = b;            // 0 in the rocky channel, 1 on the soil banks
      }
    }
    grid.clearRocks();
  }

  cliffT(z) { const p = this.tp; return smoothstep(p.lipZ, p.lipZ + p.cliffRun, z); }
  channelCenter(z) {
    const p = this.tp, zb = p.lipZ + p.cliffRun;
    return p.meanderAmp * Math.sin((z - zb) * p.meanderFreq) * smoothstep(zb + 2, zb + 14, z);
  }
  channelHalfWidth(z) {
    const p = this.tp, e = (z - this.poolZ()) / p.poolRadius;
    return lerp(p.upperHalfWidth, p.lowerHalfWidth, this.cliffT(z)) + Math.max(0, p.poolRadius - p.lowerHalfWidth) * Math.exp(-e * e);
  }
  poolZ() { const p = this.tp; return p.lipZ + p.cliffRun + p.poolRadius * 0.7; }

  // Cells that receive the inflow: a strip across the upper river.
  sourceCells() {
    const grid = this.grid, p = this.tp, cells = [];
    for (let k = 0; k < grid.nz; k++) {
      const z = grid.cellZ(k);
      if (z < p.sourceZ || z > p.sourceZ + p.sourceLength) continue;
      const cx = this.channelCenter(z);
      for (let i = 0; i < grid.nx; i++) if (Math.abs(grid.cellX(i) - cx) <= p.sourceHalfWidth) cells.push(k * grid.nx + i);
    }
    return cells;
  }
}

// Deterministic rock placement. Each entry: { x, z, size, sink (share of its height below
// ground), pick (0..1, which rock shape), rotY, tiltX, tiltZ, dz (optional offset) }.
export function rockLayout(terrain, rp) {
  const rnd = mulberry32(rp.seed);
  const tp = terrain.tp, grid = terrain.grid, out = [];
  const zb = tp.lipZ + tp.cliffRun, zp = terrain.poolZ(), zEnd = grid.z0 + grid.length, wUp = tp.upperHalfWidth;
  const add = (x, z, size, sink = rp.sink) => out.push({
    x, z, size, sink, pick: rnd(), rotY: rnd() * Math.PI * 2,
    tiltX: (rnd() - 0.5) * 0.5, tiltZ: (rnd() - 0.5) * 0.5,
  });

  // boulders on the lip that split the falls into strands
  for (let s = 0; s < rp.lipCount; s++) {
    const f = rp.lipCount === 1 ? 0 : (s / (rp.lipCount - 1)) * 2 - 1;
    add(f * wUp * 0.55 + (rnd() - 0.5) * 0.6, tp.lipZ - 0.3 - rnd() * 0.8, lerp(1.6, 2.6, rnd()), 0.45);
  }
  // ring of boulders around the downstream rim of the plunge pool
  for (let s = 0; s < rp.poolCount; s++) {
    const a = lerp(-1.25, 1.25, (s + 0.5) / rp.poolCount) + (rnd() - 0.5) * 0.2;
    const r = tp.poolRadius * lerp(0.85, 1.1, rnd());
    add(terrain.channelCenter(zp) + Math.sin(a) * r, zp + Math.cos(a) * r * 0.9, lerp(1.2, 2.8, rnd()));
  }
  // upper river
  for (let s = 0; s < rp.upperCount; s++) {
    const z = lerp(4, tp.lipZ - 3, rnd());
    add(terrain.channelCenter(z) + (rnd() * 2 - 1) * terrain.channelHalfWidth(z), z, lerp(0.6, 1.5, rnd()));
  }
  // lower river: many rocks in and beside the channel
  for (let s = 0; s < rp.riverCount; s++) {
    const z = lerp(zp + tp.poolRadius * 0.9, zEnd - 2, rnd());
    const size = lerp(rp.minSize, rp.maxSize, Math.pow(rnd(), 1.8));
    add(terrain.channelCenter(z) + (rnd() * 2 - 1) * terrain.channelHalfWidth(z) * 1.15, z, size);
  }
  // bank dressing
  for (let s = 0; s < rp.bankCount; s++) {
    const z = lerp(zb, zEnd - 2, rnd()), side = rnd() < 0.5 ? -1 : 1;
    add(terrain.channelCenter(z) + side * (terrain.channelHalfWidth(z) + 1 + rnd() * 3), z, lerp(1, 3, rnd()));
  }
  // boulders stuck on the cliff face, spread across the falls so the water hits them on the way down
  for (let s = 0; s < rp.cliffCount; s++) {
    const x = lerp(-0.85, 0.85, (s + 0.5) / rp.cliffCount) * wUp + (rnd() - 0.5) * 0.5;
    add(x, tp.lipZ + tp.cliffRun * lerp(0.25, 0.9, rnd()), lerp(1.0, 1.9, rnd()), 0.3);
    out[out.length - 1].dz = -0.15 * out[out.length - 1].size;   // set back into the wall
  }
  return out;
}

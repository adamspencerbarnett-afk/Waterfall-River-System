// Check of the water system in Node (no browser, no three.js):
//   node tools/simtest.mjs [seconds]
// Runs it on the lab's terrain in several conditions and prints the volume balance and
// timing, so a regression shows up as a number.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
import { WaterSim, WATER_DEFAULTS } from '../water/WaterSim.js';
import { Terrain, TERRAIN_DEFAULTS } from '../lab/terrain.js';

const seconds = Number(process.argv[2] || 30), dt = 1 / 120, steps = Math.round(seconds / dt);
const terrain = new Terrain(TERRAIN_DEFAULTS);

function run(label, change) {
  const settings = { ...WATER_DEFAULTS, ...change, wind: { ...WATER_DEFAULTS.wind, ...(change.wind || {}) } };
  const sim = new WaterSim(terrain.grid, settings);
  sim.setSource(terrain.sourceCells());
  sim.reset(false);                       // start dry, so everything stored came in through the source
  let peak = 0;
  const t0 = performance.now();
  for (let s = 0; s < steps; s++) { sim.step(dt); if (sim.droplets.n > peak) peak = sim.droplets.n; }
  const ms = (performance.now() - t0) / steps, st = sim.stats();
  let maxD = 0, bad = false;
  for (const v of sim.river.d) { if (!(v >= 0)) bad = true; if (v > maxD) maxD = v; }
  const ok = !bad && Math.abs(st.balanceError) < 0.02 * Math.max(1, st.inflow);
  console.log(`${label}: in ${st.inflow.toFixed(2)}  out ${st.outflow.toFixed(2)}  stored ${st.stored.toFixed(2)}  balance error ${st.balanceError.toExponential(2)} m3`);
  console.log(`   max depth ${maxD.toFixed(2)} m  max speed ${st.maxSpeed.toFixed(2)} m/s  peak droplets ${peak}  ${ms.toFixed(3)} ms/step  ${bad ? 'INVALID DEPTHS' : ok ? 'ok' : 'VOLUME NOT CONSERVED'}`);
  return ok;
}

const ok = [
  run('default settings', {}),
  run('calm air', { wind: { speed: 0 } }),
  run('no free fall (surface only)', { freeFall: false }),
  run('hurricane 45 m/s across, gusts', { wind: { speed: 45, dir: 0, gusts: true } }),
  run('hurricane 45 m/s into the falls, gusts', { wind: { speed: 45, dir: 270, gusts: true } }),
].every(Boolean);
console.log(ok ? 'SIMTEST PASS' : 'SIMTEST FAIL');
process.exit(ok ? 0 : 1);

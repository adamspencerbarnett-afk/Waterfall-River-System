// Browser check: loads the lab in a headless browser, fast-forwards the simulation, saves
// screenshots and reports console errors and statistics.
//   node tools/shot.mjs [--t=25] [--cams=overview,falls,river] [--out=shots] [--set=water.wind.speed=45,view.water=speed] [--url=http://localhost:5173/]
// Needs the server running (npm start) and Microsoft Edge, or another Chromium given in the
// BROWSER environment variable. On Windows run it from PowerShell.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const t = Number(arg('t', 25)), cams = arg('cams', 'overview,falls,river').split(',');
const out = arg('out', 'shots'), set = arg('set', '');
const browserPath = process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: browserPath, headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1400,860'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 860 });
// the scanned rock models are optional: the one request that looks for them is not a problem
const optional = (url) => url.includes('/assets/rocks/');
const problems = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !optional(m.location().url || '')) problems.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => { if (!optional(r.url())) problems.push(`[requestfailed] ${r.url()}`); });
page.on('response', (r) => { if (r.status() >= 400 && !optional(r.url())) problems.push(`[${r.status()}] ${r.url()}`); });

await page.goto(arg('url', 'http://localhost:5173/'), { waitUntil: 'load' });
await page.waitForFunction('window.labReady === true', { timeout: 120000 });
const info = await page.evaluate((t, set) => {
  const lab = window.lab;
  if (set) for (const kv of set.split(',')) {
    const [path, v] = kv.split('='), keys = path.split('.');
    let o = lab.params; for (const k of keys.slice(0, -1)) o = o[k];
    const cur = o[keys.at(-1)];
    o[keys.at(-1)] = typeof cur === 'number' ? Number(v) : typeof cur === 'boolean' ? v === 'true' : v;
  }
  const t0 = performance.now();
  lab.advance(t);
  const gl = lab.renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    advanceMs: Math.round(performance.now() - t0),
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
    rocks: lab.rocks.meshes.length, rockModels: lab.rocks.models.length, rockErrors: lab.rocks.loadErrors,
  };
}, t, set);
for (const cam of cams) {
  await page.evaluate((c) => window.lab.setCamera(c), cam);
  await new Promise((r) => setTimeout(r, 1200));
  const file = join(out, `${cam}${set ? '-' + set.replace(/[^\w]+/g, '_') : ''}.png`);
  await page.screenshot({ path: file });
  console.log('saved', file);
}
const stats = await page.evaluate(() => ({ fps: +window.lab.fps.toFixed(1), stepMs: +window.lab.stepMs.toFixed(2), simTime: +window.lab.simTime.toFixed(1), ...window.lab.water.stats() }));
console.log(JSON.stringify({ info, stats }, null, 1));
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no console errors');
await browser.close();

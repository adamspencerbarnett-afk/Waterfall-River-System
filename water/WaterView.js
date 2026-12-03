// Waterfall and river water system: drawing, with three.js.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
//
// Use:
//   const view = new WaterView(sim, sunDirection);    // sim: a WaterSim
//   scene.add(view.group);
//   each frame: view.update(simTime, canvasHeightInPixels, cameraIsUnderWater);
// Optional wet look for the host's own ground and rock materials:
//   const wetMap = new WetMap(); wetMap.resize(grid);
//   wetMap.apply(material);                           // any MeshStandardMaterial
//   every frame or two: wetMap.update(sim);
//
// Credits (the code is our own unless noted):
//   - rippleTexture and rippleField are ported from Atoms World (Adam Barnett's World Engine,
//     src/render.js), so rivers here carry the same waves as there.
//   - Detail carried along by the flow with two cross-faded phases: the flow-map technique of
//     Vlachos, "Water Flow in Portal 2" (Valve, SIGGRAPH 2010).
//   - Value noise with analytic derivatives after Inigo Quilez's published notes; the
//     fract(sin(dot)) hash is the common GLSL one-liner of unknown origin.
//   - Fresnel term: Schlick's approximation.
//   - three.js (MIT) does the rendering.
import * as THREE from 'three';

const MODES = { shaded: 0, depth: 1, speed: 2, foam: 3 };

// One vertex per grid cell centre; uv addresses the matching texel of a per-cell data texture.
export function gridGeometry(grid) {
  const { nx, nz } = grid;
  const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const c = k * nx + i;
    pos[c * 3] = grid.cellX(i); pos[c * 3 + 2] = grid.cellZ(k);
    uv[c * 2] = (i + 0.5) / nx; uv[c * 2 + 1] = (k + 0.5) / nz;
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let o = 0;
  for (let k = 0; k < nz - 1; k++) for (let i = 0; i < nx - 1; i++) {
    const a = k * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

// Cells around the edge of the grid, in order.
export function perimeterCells(grid) {
  const { nx, nz } = grid, out = [];
  for (let i = 0; i < nx; i++) out.push(i);
  for (let k = 1; k < nz; k++) out.push(k * nx + nx - 1);
  for (let i = nx - 2; i >= 0; i--) out.push((nz - 1) * nx + i);
  for (let k = nz - 2; k >= 0; k--) out.push(k * nx);
  return out;
}

// Ripple tile for the river surface, ported from Atoms World (World Engine src/render.js,
// rippleTexture): a sum of 48 random waves with whole wave numbers 4..28 across the tile (so
// it repeats seamlessly), same seed and weights.
//   r, g: surface slope in x and z, 127.5 = level, unit RMS = 42.5 steps
//   b: foam grain (20 broader waves); alpha unused here
function rippleTexture(n = 256) {
  let state = 20261130;
  const random = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const cosine = Float32Array.from({ length: n }, (_, i) => Math.cos(i / n * Math.PI * 2)), mask = n - 1, count = n * n;
  const waves = (total, lo, hi, falloff) => Array.from({ length: total }, () => {
    const k = lo + (hi - lo) * random(), angle = random() * Math.PI * 2;
    return { x: Math.round(Math.cos(angle) * k), y: Math.round(Math.sin(angle) * k), phase: Math.floor(random() * n), amp: k ** -falloff };
  });
  const surface = waves(48, 4, 28, 1.2), grainWaves = waves(20, 2, 14, 1);
  const sx = new Float32Array(count), sy = new Float32Array(count), grain = new Float32Array(count);
  let slopeSum = 0, grainSum = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = x + y * n;
    for (const w of surface) { const s = w.amp * cosine[w.x * x + w.y * y + w.phase + n / 4 & mask]; sx[i] += s * w.x; sy[i] += s * w.y; }
    for (const w of grainWaves) grain[i] += w.amp * cosine[w.x * x + w.y * y + w.phase & mask];
    slopeSum += sx[i] * sx[i] + sy[i] * sy[i]; grainSum += grain[i] * grain[i];
  }
  const slopeScale = 1 / Math.sqrt(slopeSum / count / 2), grainScale = 1 / Math.sqrt(grainSum / count);
  const out = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    out[i * 4] = 127.5 + sx[i] * slopeScale * 42.5; out[i * 4 + 1] = 127.5 + sy[i] * slopeScale * 42.5;
    out[i * 4 + 2] = 255 / (1 + Math.exp(-1.3 * grain[i] * grainScale)); out[i * 4 + 3] = 255;
  }
  return new Uint8Array(out.buffer);
}

// ---------------------------------------------------------------------------------------
// Water surface. The look follows the slope of the surface and how much water there is:
// level = clear stream, steeper = white streaks, a thin film on a near-vertical face is not
// drawn as a sheet (the rock under it shows wet instead), and at the crest of a fall the
// sheet bends over the edge and thins out where the droplets take over.
const SURFACE_VERT = /* glsl */`
uniform sampler2D tState;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 s = texture2D(tState, uv);
  vec3 p = vec3(position.x, s.r, position.z);
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const SURFACE_FRAG = /* glsl */`
uniform sampler2D tState;   // r: surface height, g: depth, b: u, a: w
uniform sampler2D tAux;     // r: foam, g: overfall edge (1 on the cell just past a lip), b: lip (1 on the cell the water falls from)
uniform sampler2D tRipple;  // rg: ripple slope
uniform vec2 uTexel, uWind;
uniform float uDx, uTime, uFreeFall, uWaves;
uniform int uMode;
uniform vec3 uSun, uShallow, uDeep, uHorizon, uZenith;
varying vec2 vUv;
varying vec3 vWorld;
const float FOAM_SLOPE = 0.3;   // surface slope (rise / run) where it starts turning white; fully white 1.0 above that

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// value noise + analytic gradient (xy = d/dx, d/dy ; z = value)
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = hash(i), b = hash(i + vec2(1, 0)), c = hash(i + vec2(0, 1)), d = hash(i + vec2(1, 1));
  return vec3(du * vec2(b - a + (a - b - c + d) * u.y, c - a + (a - b - c + d) * u.x),
              a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y);
}
// detail carried along by the flow (two-phase flow-map blend); breaks up the foam
vec3 flowNoise(vec2 p, vec2 vel, float freq) {
  float t = uTime * 0.6;
  float p0 = fract(t), p1 = fract(t + 0.5);
  vec3 a = noised((p - vel * p0) * freq) + 0.5 * noised((p - vel * p0) * freq * 2.3 + 7.0);
  vec3 b = noised((p - vel * p1) * freq + 3.7) + 0.5 * noised((p - vel * p1) * freq * 2.3 + 1.0);
  return mix(a, b, abs(1.0 - 2.0 * p0)) / 1.5;
}
// Atoms World's river ripples (World Engine src/render.js, rippleField): three independently
// drifting samples of one tile, 11.8 m, 5.9 m (turned) and 2.4 m across. xy: surface slope, centred on zero.
vec2 rippleField(vec2 p) {
  const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8), turnBack = mat2(0.8, -0.6, 0.6, 0.8);
  vec2 broad = texture2D(tRipple, p * 0.085 + vec2(0.023, -0.037) * uTime).xy - 0.5;
  vec2 mid = texture2D(tRipple, turn * p * 0.17 + vec2(-0.037, 0.028) * uTime + 0.31).xy - 0.5;
  vec2 fine = texture2D(tRipple, p * 0.41 + vec2(0.04, -0.08) * uTime).xy - 0.5;
  return broad * 0.62 + turnBack * mid * 0.50 + fine * 0.30;
}
vec3 ramp(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(vec3(0.05, 0.05, 0.35), vec3(0.0, 0.65, 0.9), smoothstep(0.0, 0.33, t));
  c = mix(c, vec3(0.95, 0.9, 0.2), smoothstep(0.33, 0.66, t));
  return mix(c, vec3(0.9, 0.1, 0.05), smoothstep(0.66, 1.0, t));
}

void main() {
  vec4 s = texture2D(tState, vUv);
  float d = s.g;
  if (d < 0.004) discard;
  vec2 vel = s.ba;
  float speed = length(vel);
  vec3 aux = texture2D(tAux, vUv).rgb;
  float foam = aux.r, edge = aux.g, crest = smoothstep(0.85, 1.0, aux.g + aux.b);   // 1 only on the strip between a lip and the cell just past it

  if (uMode > 0) {           // data views: depth (0..2 m), speed (0..8 m/s), foam (0..1)
    gl_FragColor = vec4(ramp(uMode == 1 ? d / 2.0 : uMode == 2 ? speed / 8.0 : foam), 0.95);
    #include <colorspace_fragment>
    return;
  }

  float hL = texture2D(tState, vUv - vec2(uTexel.x, 0.0)).r;
  float hR = texture2D(tState, vUv + vec2(uTexel.x, 0.0)).r;
  float hU = texture2D(tState, vUv - vec2(0.0, uTexel.y)).r;
  float hD = texture2D(tState, vUv + vec2(0.0, uTexel.y)).r;
  vec3 n = vec3(-(hR - hL), 2.0 * uDx, -(hD - hU));
  float slope = length(n.xz) / (2.0 * uDx);
  float white = smoothstep(FOAM_SLOPE, FOAM_SLOPE + 1.0, slope) * mix(1.0, 0.6, smoothstep(0.05, 0.6, d));
  float film = smoothstep(1.2, 2.5, slope) * (1.0 - smoothstep(0.02, 0.10, d));
  vec2 downhill = n.xz / max(length(n.xz), 1e-4);
  n.xz = clamp(n.xz, -4.0 * uDx, 4.0 * uDx);
  n = normalize(n);

  // fast water would smear the flow-mapped detail into contour bands: carry it at 2.5 m/s at most
  vec3 fn = flowNoise(vWorld.xz, vel * min(1.0, 2.5 / max(speed, 1e-3)), 1.6);
  // Surface waves as in Atoms World: the ripple field rides the current at its real speed (3.5 m/s
  // at most) plus a little wind drift. Two copies half a cycle (2.4 s) apart are cross-faded so
  // neither is seen at its reset. They get stronger with the current and the wind and fade out in
  // shallow water.
  vec2 drift = vel * min(1.0, 3.5 / max(speed, 1e-3)) + uWind * 0.018;
  float phase = fract(uTime / 2.4 + noised(vWorld.xz * 0.21 + 7.0).z * 0.75), blend = abs(phase * 2.0 - 1.0);
  vec2 ripple = mix(rippleField(vWorld.xz - drift * phase * 2.4), rippleField(vWorld.xz - drift * fract(phase + 0.5) * 2.4), blend) / sqrt(blend * blend + (1.0 - blend) * (1.0 - blend));
  float agitation = (0.30 + min(speed, 3.0) * 0.40 + min(length(uWind) * 0.02, 0.30)) * smoothstep(0.015, 0.45, d) * uWaves;
  vec2 tilt = -n.xz / max(n.y, 0.15) + ripple * agitation;
  n = normalize(vec3(-tilt.x, 1.0, -tilt.y));

  vec3 v = normalize(cameraPosition - vWorld);
  float ndv = max(dot(n, v), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 r = reflect(-v, n);
  vec3 sky = mix(uHorizon, uZenith, clamp(r.y, 0.0, 1.0));
  float ndl = max(dot(n, uSun), 0.0);
  float spec = pow(max(dot(r, uSun), 0.0), 180.0) * 2.5;

  float absorb = 1.0 - exp(-d * 1.4);
  vec3 body = mix(uShallow, uDeep, absorb) * (0.4 + 0.6 * ndl);
  vec3 col = mix(body, sky, fres) + spec;

  // Heavy foam saturates softly and is broken up by a slow churn, so the impact zone under the
  // falls keeps shifting between white and water instead of sitting as one solid white patch.
  float churn = noised(vWorld.xz * 2.3 + vec2(uTime * 0.9, -uTime * 0.7)).z;
  float fm = (1.0 - exp(-foam * 1.3)) * (0.5 + 0.55 * fn.z + 0.55 * churn) + 0.25 * smoothstep(3.0, 7.0, speed);
  fm = smoothstep(0.3, 0.85, fm);
  // white water: streaks running down the slope; white is the share of the surface they cover
  // (two fixed patterns, one for slopes facing along z and one along x, blended by the slope direction)
  vec2 fall = vec2(vWorld.y * 0.9 + uTime * 4.0, vWorld.y * 2.1 + uTime * 6.5);
  float streakZ = 0.65 * noised(vec2(vWorld.x * 8.0, fall.x)).z + 0.35 * noised(vec2(vWorld.x * 17.0 + 3.1, fall.y)).z;
  float streakX = 0.65 * noised(vec2(vWorld.z * 8.0 + 17.0, fall.x)).z + 0.35 * noised(vec2(vWorld.z * 17.0 + 9.4, fall.y)).z;
  float streak = mix(streakZ, streakX, downhill.x * downhill.x);
  streak = mix(fn.z, streak, smoothstep(0.2, 0.6, white));
  float lace = smoothstep(0.85 - white, 1.15 - white, streak);
  fm = clamp(max(max(fm, lace), smoothstep(0.0, 0.6, edge)), 0.0, 1.0);
  col = mix(col, vec3(0.93, 0.96, 0.97) * (0.7 + 0.3 * ndl), fm);

  float alpha = max(mix(0.42, 0.93, absorb), fres);
  alpha = mix(alpha, 1.0, fm * 0.9) * smoothstep(0.004, 0.035, d);
  if (!gl_FrontFacing) {
    // seen from under water: bright window straight up, dark mirror at a slant
    float window = smoothstep(0.62, 0.78, abs(dot(n, v)));
    col = mix(uDeep * 1.6 + vec3(0.0, 0.04, 0.05), mix(uHorizon, uZenith, 0.4) * 0.95, window);
    col = mix(col, vec3(0.55, 0.70, 0.72), fm * 0.6);
    col = mix(uDeep * 1.3, col, exp(-0.25 * length(cameraPosition - vWorld)));
    alpha = 0.94 * smoothstep(0.004, 0.035, d);
  }
  // thin white water is lacy: the wet rock shows between the streaks
  alpha *= mix(1.0, lace, white * (1.0 - smoothstep(0.08, 0.35, d)) * (1.0 - crest));
  // with free fall on, a near-vertical stretch of surface is only the mesh bridging a drop: the water there is in the air
  // (the crest of a fall is the exception: there the sheet bends over the edge down to the rock and thins out)
  alpha *= (1.0 - film) * (1.0 - smoothstep(0.55, 1.0, edge)) * (1.0 - uFreeFall * (1.0 - crest) * smoothstep(1.8, 3.0, slope));
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Vertical sheet of water around the edge of the grid, from the bed up to the surface, so a
// river cut off by the edge shows a filled cross-section instead of looking hollow.
const CURTAIN_VERT = /* glsl */`
uniform sampler2D tState;
attribute float aTop;
varying float vDepth, vBelow;
void main() {
  vec4 s = texture2D(tState, uv);
  vDepth = s.g; vBelow = (1.0 - aTop) * s.g;
  gl_Position = projectionMatrix * viewMatrix * vec4(position.x, s.r - (1.0 - aTop) * s.g, position.z, 1.0);
}`;
const CURTAIN_FRAG = /* glsl */`
uniform vec3 uShallow, uDeep;
varying float vDepth, vBelow;
void main() {
  if (vDepth < 0.004) discard;
  gl_FragColor = vec4(mix(uShallow, uDeep, 1.0 - exp(-vBelow * 1.6)) * 0.85, 0.9);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Soft round points. aData is the opacity factor (mist: fades and grows as it ages) or, with
// uSizeData, the size factor (droplets: spray carrying less water is drawn smaller).
const POINTS_VERT = /* glsl */`
attribute float aData;
uniform float uSize, uViewH, uGrow, uSizeData;
varying float vData;
void main() {
  vData = mix(aData, 1.0, uSizeData);
  vec4 mv = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = uSize * mix(1.0 + uGrow * (1.0 - aData), aData, uSizeData);
  gl_PointSize = max(1.0, size * uViewH * projectionMatrix[1][1] * 0.5 / -mv.z);
}`;
const POINTS_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uOpacity;
varying float vData;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float a = (1.0 - r2); a *= a;
  gl_FragColor = vec4(uColor, a * uOpacity * vData);
  #include <colorspace_fragment>
}`;

class Points {
  constructor({ max, color, size, opacity, grow = 0, sizeData = false }) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.data = new Float32Array(max);
    const g = this.geometry = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aData', new THREE.BufferAttribute(this.data, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(color) }, uSize: { value: size }, uOpacity: { value: opacity },
        uViewH: { value: 800 }, uGrow: { value: grow }, uSizeData: { value: sizeData ? 1 : 0 },
      },
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
  }

  update(n, px, py, pz, dataFn, viewH) {
    const pos = this.pos, data = this.data;
    if (n > this.max) n = this.max;
    for (let i = 0; i < n; i++) {
      pos[i * 3] = px[i]; pos[i * 3 + 1] = py[i]; pos[i * 3 + 2] = pz[i];
      data[i] = dataFn(i);
    }
    const g = this.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.aData.needsUpdate = true;
    g.setDrawRange(0, n);
    this.material.uniforms.uViewH.value = viewH;
  }

  dispose() { this.geometry.dispose(); this.material.dispose(); }
}

// ---------------------------------------------------------------------------------------
// WaterView: surface, edge curtain, droplets and mist for one WaterSim.
export class WaterView {
  constructor(sim, sunDir) {
    this.sim = sim;
    this.mode = 'shaded';            // shaded | depth | speed | foam
    this.dropletSize = 0.3;          // drawn size of a full droplet (m)
    const grid = sim.grid, { nx, nz, n } = grid;
    this.state = new Float32Array(n * 4);
    this.aux = new Float32Array(n * 4);
    this._lip = new Uint8Array(n);
    const tex = (data) => {
      const t = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
      return t;
    };
    this.tState = tex(this.state); this.tAux = tex(this.aux);
    const rt = this.tRipple = new THREE.DataTexture(rippleTexture(256), 256, 256, THREE.RGBAFormat, THREE.UnsignedByteType);
    rt.wrapS = rt.wrapT = THREE.RepeatWrapping; rt.magFilter = THREE.LinearFilter; rt.minFilter = THREE.LinearMipmapLinearFilter;
    rt.generateMipmaps = true; rt.needsUpdate = true;
    this.material = new THREE.ShaderMaterial({
      vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        tState: { value: this.tState }, tAux: { value: this.tAux }, tRipple: { value: rt },
        uWaves: { value: 1 }, uWind: { value: new THREE.Vector2() },
        uTexel: { value: new THREE.Vector2(1 / nx, 1 / nz) }, uDx: { value: grid.dx },
        uTime: { value: 0 }, uMode: { value: 0 }, uFreeFall: { value: 1 }, uSun: { value: sunDir.clone() },
        uShallow: { value: new THREE.Color(0.16, 0.42, 0.40) }, uDeep: { value: new THREE.Color(0.02, 0.13, 0.17) },
        uHorizon: { value: new THREE.Color(0.72, 0.82, 0.90) }, uZenith: { value: new THREE.Color(0.25, 0.47, 0.78) },
      },
    });
    this.surface = new THREE.Mesh(gridGeometry(grid), this.material);
    this.surface.frustumCulled = false;
    this.surface.renderOrder = 1;

    const ring = perimeterCells(grid), m = ring.length;
    const pos = new Float32Array(m * 6), uv = new Float32Array(m * 4), top = new Float32Array(m * 2), idx = new Uint32Array(m * 6);
    for (let j = 0; j < m; j++) {
      const c = ring[j], i = c % nx, k = (c / nx) | 0;
      for (let t = 0; t < 2; t++) {
        const o = j * 2 + t;
        pos[o * 3] = grid.cellX(i); pos[o * 3 + 2] = grid.cellZ(k);
        uv[o * 2] = (i + 0.5) / nx; uv[o * 2 + 1] = (k + 0.5) / nz; top[o] = t;
      }
      const a = j * 2, b = ((j + 1) % m) * 2;
      idx.set([a, a + 1, b, b, a + 1, b + 1], j * 6);
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    cg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    cg.setAttribute('aTop', new THREE.BufferAttribute(top, 1));
    cg.setIndex(new THREE.BufferAttribute(idx, 1));
    this.curtainMaterial = new THREE.ShaderMaterial({
      vertexShader: CURTAIN_VERT, fragmentShader: CURTAIN_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { tState: this.material.uniforms.tState, uShallow: this.material.uniforms.uShallow, uDeep: this.material.uniforms.uDeep },
    });
    this.curtain = new THREE.Mesh(cg, this.curtainMaterial);
    this.curtain.frustumCulled = false;
    this.curtain.renderOrder = 1;

    this.drops = new Points({ max: sim.droplets.max, color: 0xe8f4fa, size: 0.3, opacity: 0.42, sizeData: true });
    this.puffs = new Points({ max: sim.mist.max, color: 0xffffff, size: 0.5, opacity: 0.1, grow: 3 });
    this.group = new THREE.Group();
    this.group.add(this.surface, this.curtain, this.drops.points, this.puffs.points);
  }

  // time: simulation time (s). viewH: canvas height in pixels. under: the camera is under water.
  update(time, viewH, under = false) {
    const sim = this.sim, S = sim.settings, U = this.material.uniforms, f = sim.droplets, m = sim.mist;
    const wa = S.wind.dir * Math.PI / 180;
    U.uMode.value = MODES[this.mode] ?? 0;
    U.uFreeFall.value = S.freeFall ? 1 : 0;
    U.uWaves.value = S.waves;
    U.uWind.value.set(Math.cos(wa) * S.wind.speed, Math.sin(wa) * S.wind.speed);
    U.uTime.value = time;
    this._fill(sim.river);
    // from under water the spray above is only a dim glow through the surface
    this.drops.material.uniforms.uOpacity.value = under ? 0.1 : 0.42;
    this.puffs.material.uniforms.uOpacity.value = under ? 0.015 : 0.1;
    this.drops.material.uniforms.uSize.value = this.dropletSize;
    const vol = f.vol, invVp = 1 / S.dropletVolume;
    this.drops.update(f.n, f.px, f.py, f.pz, (i) => { const r = vol[i] * invVp; return r >= 1 ? 1 : Math.sqrt(r); }, viewH);
    this.puffs.update(m.n, m.px, m.py, m.pz, (i) => m.life[i], viewH);
  }

  // Refill the two data textures from the simulation arrays.
  _fill(river) {
    const grid = this.sim.grid, { nx, nz, n } = grid, b = grid.height;
    const d = river.d, u = river.u, w = river.w, foam = river.foam, det = river.det;
    const st = this.state, ax = this.aux, lipA = this._lip, wet = 0.004, thick = 0.03, body = 0.12;
    // lip = a body of water going over a fall from here, and not itself fed by a fall just above
    // (a stream that keeps re-detaching down a face is spray, not a crest; nor is a film
    // dripping off a rock: under `body` deep, water that is leaving its cell is drawn as wet rock)
    for (let c = 0; c < n; c++) {
      let lip = 0;
      if (det[c] && d[c] >= body) {
        const i = c % nx, k = (c / nx) | 0;
        lip = (i > 0 && det[c - 1] & 2) || (i < nx - 1 && det[c + 1] & 1) || (k > 0 && det[c - nx] & 8) || (k < nz - 1 && det[c + nx] & 4) ? 0 : 1;
      }
      lipA[c] = lip;
    }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const c = k * nx + i, o = c * 4, di = d[c];
      let H = b[c] + di, edge = 0, show = di;
      if (di < thick || (di < body && det[c])) {
        // Dry or only a film (splash, spray): not a water surface of its own; it shows as wet rock.
        // s/m: neighbours carrying real water, bT/mT: neighbours whose water goes over a free fall into this cell
        // sW/mW: neighbours that are wet at all
        let s = 0, m = 0, bT = 0, mT = 0, sW = 0, mW = 0;
        for (let q = 0; q < 4; q++) {
          if (q === 0 ? i === 0 : q === 1 ? i === nx - 1 : q === 2 ? k === 0 : k === nz - 1) continue;
          const cn = q === 0 ? c - 1 : q === 1 ? c + 1 : q === 2 ? c - nx : c + nx, dn = d[cn];
          if (dn < wet) continue;
          sW += b[cn] + dn; mW++;
          if (dn < thick || (dn < body && det[cn])) continue;
          s += b[cn] + dn; m++;
          if (lipA[cn] && det[cn] & (q === 0 ? 2 : q === 1 ? 1 : q === 2 ? 8 : 4)) { bT += b[cn]; mT++; }
        }
        if (mT) {
          // crest of a fall: this cell sits just past a lip whose water has left the ground (it is
          // in the air as droplets). Bend the sheet over the edge and down onto this cell's rock,
          // so nothing is left hanging with a gap under it; at most 0.75 m below the lip's bed, so
          // a sheer drop does not get a long curtain. The shader turns it white and thins it out.
          H = Math.max(H, bT / mT - 0.75); edge = 1;
        } else if (m) {
          // shore: continue the neighbouring water surface underneath the ground so the mesh edge
          // dips into the bank instead of climbing it (a film sitting higher than that water is
          // not part of its surface)
          if (H > s / m) show = 0;
          H = Math.min(H, s / m) - 0.02;
        } else if (di < wet) H = mW ? Math.min(H, sW / mW) - 0.02 : H - 0.05;
      }
      st[o] = H; st[o + 1] = edge ? Math.max(di, wet) : show; st[o + 2] = u[c]; st[o + 3] = w[c];
      ax[o] = foam[c]; ax[o + 1] = edge; ax[o + 2] = lipA[c];
    }
    this.tState.needsUpdate = true; this.tAux.needsUpdate = true;
  }

  dispose() {
    this.surface.geometry.dispose(); this.material.dispose();
    this.curtain.geometry.dispose(); this.curtainMaterial.dispose();
    this.tState.dispose(); this.tAux.dispose(); this.tRipple.dispose();
    this.drops.dispose(); this.puffs.dispose();
  }
}

// ---------------------------------------------------------------------------------------
// WetMap: top-down "how wet is it here" texture for the host's ground and rock materials.
//   r: wetness 0..1 from the simulation (water, spray, mist; dries over time)
//   g: nearby water level (m). Anything below it, plus a small band above, is wet (the
//      waterline on rocks and banks)
//   b: 1 on soil, 0 on rock
// Wet rock is drawn darker and glossy; soil goes damp and dull. One texel per grid cell, read
// through a noise warp so wet patches get ragged outlines instead of following the grid.
export class WetMap {
  constructor() {
    this.uniforms = { tWet: { value: null }, uWetBox: { value: new THREE.Vector4(0, 0, 1, 1) } };
  }

  // Call once per grid, before the first update.
  resize(grid) {
    if (this.tex) this.tex.dispose();
    const n = grid.n;
    this.data = new Float32Array(n * 4);
    this._lvl = new Float32Array(n);
    for (let c = 0; c < n; c++) { this.data[c * 4 + 1] = -1e3; this.data[c * 4 + 2] = grid.soil[c]; }
    const t = this.tex = new THREE.DataTexture(this.data, grid.nx, grid.nz, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    this.uniforms.tWet.value = t;
    this.uniforms.uWetBox.value.set(grid.x0, grid.z0, 1 / grid.width, 1 / grid.length);
  }

  update(sim) {
    const grid = sim.grid, { nx, nz, n } = grid, b = grid.height, out = this.data, lvl = this._lvl, NONE = -1e6;
    const wet = sim.river.wet, d = sim.river.d;
    lvl.fill(NONE);
    // Each cell of real water tells the ground around it where the waterline is. Deep water
    // reaches two cells in a rounded patch; a shallow puddle only its direct neighbours and with
    // a lower line, so a puddle does not darken a block of ground around itself.
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const c = k * nx + i, dc = d[c];
      if (dc <= 0.03) continue;
      const r = dc > 0.15 ? 2 : 1, lim = r * r + (r > 1 ? 1 : 0);
      const level = b[c] + dc - Math.max(0, 0.2 - 1.5 * dc);
      for (let q = -r; q <= r; q++) {
        const kk = k + q;
        if (kk < 0 || kk >= nz) continue;
        for (let p = -r; p <= r; p++) {
          const ii = i + p, d2 = p * p + q * q;
          if (ii < 0 || ii >= nx || d2 > lim) continue;
          const v = level - 0.05 * Math.sqrt(d2), cn = kk * nx + ii;
          if (v > lvl[cn]) lvl[cn] = v;
        }
      }
    }
    for (let c = 0; c < n; c++) {
      out[c * 4] = wet[c];
      out[c * 4 + 1] = lvl[c] > NONE ? lvl[c] : b[c] - 10;
    }
    this.tex.needsUpdate = true;
  }

  // Make a MeshStandardMaterial respond to the map. soil = true for ground that has soil on
  // it (it then follows the map's soil channel); false for rock.
  apply(material, soil = false) {
    const U = this.uniforms;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.tWet = U.tWet; shader.uniforms.uWetBox = U.uWetBox;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWetPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWetPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D tWet;
          uniform vec4 uWetBox;
          varying vec3 vWetPos;
          float wetHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float wetNoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), f.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec2 wetP = vWetPos.xz + (vec2(wetNoise(vWetPos.xz * 2.3), wetNoise(vWetPos.xz * 2.3 + 19.7)) - 0.5) * 0.5;
          vec4 wetS = texture2D(tWet, (wetP - uWetBox.xy) * uWetBox.zw);
          float wetSplash = smoothstep(0.25, 0.75, wetS.r + (wetNoise(vWetPos.xz * 7.0) - 0.5) * 0.5);
          float wetK = clamp(max(wetSplash, 1.0 - smoothstep(wetS.g + 0.03, wetS.g + 0.3, vWetPos.y)), 0.0, 1.0);
          float wetSoil = ${soil ? 'wetS.b' : '0.0'};
          diffuseColor.rgb *= mix(1.0, mix(0.5, 0.74, wetSoil), wetK);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, mix(0.16, 0.6, wetSoil), wetK);');
    };
    material.customProgramCacheKey = () => (soil ? 'wetmap-soil' : 'wetmap');
    material.needsUpdate = true;
    return material;
  }
}

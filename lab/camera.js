// Mouse camera for the lab, ported from Atoms World (Adam Barnett's World Engine, src/app.js).
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
//   right-drag  orbit around the pivot (the lab adds: left-drag or one finger too, when leftOrbit() allows)
//   middle-drag grab pan: the point picked up under the pointer stays under it
//   wheel       smoothed zoom toward the point under the pointer (Shift fast, Ctrl fine)
// A left click without a drag is left to the lab (rock selection), and so is the rock gizmo.
import * as THREE from 'three';

const MIN_DIST = 0.3, MAX_DIST = 220, ZOOM_FLOOR = 1, ZOOM_REACH = 300, ZOOM_RESPONSE = 16;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wheelDelta = (delta, mode, page) => clamp(delta * (mode === 1 ? 40 : mode === 2 ? Math.max(1, page) : 1), -240, 240);

export class CameraRig {
  // pick(origin, dir) -> THREE.Vector3 | null : world point hit by a ray (ground, rocks, water)
  // solid(point) -> bool : true where the eye would be inside the ground
  // floor(x, z) -> lowest height the eye may have there (the camera never goes under the ground)
  // leftOrbit() -> bool : whether a left-button drag may orbit right now
  constructor(camera, el, { pick, solid, floor, leftOrbit }) {
    this.camera = camera; this.el = el; this.pick = pick; this.solid = solid; this.floor = floor || (() => -Infinity);
    this.leftOrbit = leftOrbit || (() => false);
    this.enabled = true;
    this.target = new THREE.Vector3();
    this.az = 0; this.el_ = 0.4; this.dist = 40;
    this.zoom = 0; this.anchor = null; this.pushDir = null;
    this.drag = null;
    this._eye = new THREE.Vector3(); this._f = new THREE.Vector3(); this._r = new THREE.Vector3(); this._u = new THREE.Vector3();
    this._ray = new THREE.Raycaster(); this._ndc = new THREE.Vector2();
    this._bind();
  }

  set(pos, target) {
    this.target.set(...target);
    const d = new THREE.Vector3(...pos).sub(this.target);
    this.dist = clamp(d.length(), MIN_DIST, MAX_DIST);
    this.el_ = Math.asin(clamp(d.y / d.length(), -1, 1));
    this.az = Math.atan2(d.x, d.z);
    this.zoom = 0; this.anchor = null; this.pushDir = null;
    this._apply();
  }

  _eyeAt(az, el, out) {
    const flat = Math.cos(el) * this.dist;
    return out.set(this.target.x + Math.sin(az) * flat, this.target.y + Math.sin(el) * this.dist, this.target.z + Math.cos(az) * flat);
  }

  _apply() {
    const c = this.camera;
    this._eyeAt(this.az, this.el_, c.position);
    const lift = this.floor(c.position.x, c.position.z) - c.position.y;
    if (lift > 0) { this.target.y += lift; c.position.y += lift; }
    c.lookAt(this.target);
    c.updateMatrixWorld();
    const e = c.matrixWorld.elements;
    this._r.set(e[0], e[1], e[2]); this._u.set(e[4], e[5], e[6]); this._f.set(-e[8], -e[9], -e[10]);
  }

  _anchor(x, y) {
    const b = this.el.getBoundingClientRect();
    this._ndc.set(((x - b.left) / b.width) * 2 - 1, -((y - b.top) / b.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.camera);
    return this.pick(this._ray.ray.origin, this._ray.ray.direction);
  }

  // Moves the orbit pivot to the depth of the point under the pointer without moving the view,
  // so pan, zoom and orbit all work at the scale of what is being looked at.
  _grab(x, y) {
    this._apply();
    const a = this._anchor(x, y);
    const depth = a ? a.sub(this.camera.position).dot(this._f) : 0;
    if (!(depth > 0.05)) return null;
    const eye = this._eye.copy(this.camera.position);
    this.dist = clamp(depth, MIN_DIST, MAX_DIST);
    this.target.copy(eye).addScaledVector(this._f, this.dist);
    return depth;
  }

  _zoomBy(delta) {
    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-6) return;
    this._apply();
    const f = this._f, eye = this._eye.copy(this.camera.position);
    let dir = f, d = clamp(this.dist, MIN_DIST, MAX_DIST), dist = d;
    if (this.anchor) {
      const v = this.anchor.clone().sub(eye), len = v.length(), depth = v.dot(f);
      if (len < 0.02 || depth <= 0.02 || (this.pushDir && v.dot(this.pushDir) <= 0)) this.anchor = null;
      else { dir = v.multiplyScalar(1 / len); this.pushDir = dir; d = len; dist = clamp(depth, MIN_DIST, MAX_DIST); }
    }
    // A gesture that has already passed its surface keeps its line until a new surface is pointed at.
    if (!this.anchor && this.pushDir && delta < 0) dir = this.pushDir;
    let next;
    if (delta < 0) {
      const travel = Math.max(Math.min(d, ZOOM_REACH), ZOOM_FLOOR) * (1 - Math.exp(delta * 0.0015));
      next = Math.max(MIN_DIST, dist * Math.max(0, 1 - travel / d));
      eye.addScaledVector(dir, travel);
    } else {
      const travel = Math.min(d * (MAX_DIST / dist - 1), Math.max(d, ZOOM_FLOOR) * (Math.exp(delta * 0.0015) - 1));
      next = Math.min(MAX_DIST, dist * (1 + travel / d));
      eye.addScaledVector(dir, -travel);
    }
    this.dist = next;
    this.target.copy(eye).addScaledVector(f, next);
  }

  update(dt) {
    if (Math.abs(this.zoom) > 0.01 && dt > 0) {
      const amount = this.zoom * (1 - Math.exp(-ZOOM_RESPONSE * dt));
      this.zoom -= amount;
      this._zoomBy(amount);
      if (Math.abs(this.zoom) <= 0.01) { this.zoom = 0; this.anchor = null; this.pushDir = null; }
    }
    this._apply();
  }

  _bind() {
    const el = this.el;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      const left = e.button === 0 && this.leftOrbit();
      if (!this.enabled || (e.button !== 1 && e.button !== 2 && !left)) return;
      el.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, orbit: e.button !== 1, depth: e.button === 1 ? this._grab(e.clientX, e.clientY) : null };
      if (!left) e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      const g = this.drag;
      if (!g) return;
      if (!this.enabled) { this.drag = null; return; }      // the gizmo took over
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      g.x = e.clientX; g.y = e.clientY;
      if (g.orbit) {
        const az = this.az - dx * 0.005;
        let elv = clamp(this.el_ + dy * 0.004, -1.48, 1.48);
        // Tilting down never sinks the eye into the ground.
        if (elv < this.el_ && this.solid(this._eyeAt(az, elv, this._eye)) && !this.solid(this.camera.position)) elv = this.el_;
        this.az = az; this.el_ = elv;
      } else {
        const depth = g.depth ?? Math.max(this.dist, 1.5);
        const scale = depth * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) / Math.max(1, el.clientHeight);
        this.target.addScaledVector(this._r, -dx * scale).addScaledVector(this._u, dy * scale);
      }
      this._apply();
    });
    const release = () => { this.drag = null; };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    window.addEventListener('blur', release);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.enabled) return;
      const amount = wheelDelta(e.deltaY, e.deltaMode, el.clientHeight) * (e.shiftKey ? 2.5 : e.ctrlKey ? 0.25 : 1);
      if (!amount) return;
      const a = this._anchor(e.clientX, e.clientY);
      const ongoing = Math.abs(this.zoom) > 0.01 && Math.sign(this.zoom) === Math.sign(amount);
      this.zoom = clamp(this.zoom + amount, -2400, 2400);
      this.anchor = a ? a.clone() : null;
      if (a || !ongoing) this.pushDir = null;
    }, { passive: false });
  }
}

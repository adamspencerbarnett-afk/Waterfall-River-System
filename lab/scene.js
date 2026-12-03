// The lab's test scene as three.js objects: the ground block and the rocks.
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.
import * as THREE from 'three';
import { gridGeometry, perimeterCells } from '../water/WaterView.js';
import { makeFbm, rockLayout } from './terrain.js';

// Bare ground, closed into a solid block (side walls and a floor) so it reads as a cut-out
// piece of land from any angle. decorate(material) is applied to the ground material.
export class TerrainMesh {
  constructor(grid, decorate) {
    const nx = grid.nx, n = grid.n, base = grid.ground;
    this.group = new THREE.Group();
    const geo = this.geometry = gridGeometry(grid), pos = geo.attributes.position;
    for (let c = 0; c < n; c++) pos.array[c * 3 + 1] = base[c];
    geo.computeVertexNormals(); geo.computeBoundingSphere();
    // colour: river bed in the channel, moss on the banks, bare rock where it is steep
    const nrm = geo.attributes.normal.array, col = new Float32Array(n * 3);
    const rock = [0.33, 0.31, 0.29], bed = [0.30, 0.26, 0.21], moss = [0.20, 0.30, 0.14];
    for (let c = 0; c < n; c++) {
      const steep = Math.min(1, Math.max(0, (0.82 - nrm[c * 3 + 1]) / 0.3));
      const v = 0.85 + 0.3 * (((c * 2654435761) >>> 0) / 4294967296);
      for (let j = 0; j < 3; j++) {
        const flat = bed[j] + (moss[j] - bed[j]) * grid.soil[c];
        col[c * 3 + j] = (flat + (rock[j] - flat) * steep) * v;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.material = decorate(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true; mesh.castShadow = true;

    // side walls down to a flat floor
    let lowest = Infinity;
    for (let c = 0; c < n; c++) if (base[c] < lowest) lowest = base[c];
    const floor = lowest - 2.5, ring = perimeterCells(grid), p = new Float32Array((ring.length * 6 + 6) * 3);
    const X = (c) => grid.cellX(c % nx), Z = (c) => grid.cellZ((c / nx) | 0);
    let o = 0;
    const v = (x, y, z) => { p[o++] = x; p[o++] = y; p[o++] = z; };
    for (let j = 0; j < ring.length; j++) {
      const a = ring[j], b = ring[(j + 1) % ring.length];
      v(X(a), base[a], Z(a)); v(X(a), floor, Z(a)); v(X(b), base[b], Z(b));
      v(X(b), base[b], Z(b)); v(X(a), floor, Z(a)); v(X(b), floor, Z(b));
    }
    const xa = grid.cellX(0), xb = grid.cellX(nx - 1), za = grid.cellZ(0), zb = grid.cellZ(grid.nz - 1);
    v(xa, floor, za); v(xb, floor, za); v(xa, floor, zb); v(xb, floor, za); v(xb, floor, zb); v(xa, floor, zb);
    this.skirtGeometry = new THREE.BufferGeometry();
    this.skirtGeometry.setAttribute('position', new THREE.BufferAttribute(p, 3));
    this.skirtGeometry.computeVertexNormals();
    this.skirtMaterial = new THREE.MeshStandardMaterial({ color: 0x3f3a34, roughness: 1, metalness: 0, side: THREE.DoubleSide });
    const skirt = new THREE.Mesh(this.skirtGeometry, this.skirtMaterial);
    skirt.receiveShadow = true;
    this.group.add(mesh, skirt);
  }

  dispose() { this.geometry.dispose(); this.skirtGeometry.dispose(); this.material.dispose(); this.skirtMaterial.dispose(); }
}

// Optional scanned rock models under assets/rocks/<name>/ : model.fbx plus basecolor.jpg,
// normal.jpg, roughness.jpg and ao.jpg. They are not part of the repository; without them
// the built-in rocks below are used. To add one, extract those five files and add its name.
const ROCK_MODELS = ['granite', 'icelandic', 'mossy', 'nordic'];
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

// Recentre on the bounding-box centre and scale so the largest extent is 1.
function normalizeGeometry(geo) {
  geo.computeBoundingBox();
  const c = new THREE.Vector3(), s = new THREE.Vector3();
  geo.boundingBox.getCenter(c); geo.boundingBox.getSize(s);
  geo.translate(-c.x, -c.y, -c.z);
  const k = 1 / Math.max(s.x, s.y, s.z);
  geo.scale(k, k, k);
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  return geo;
}

// Built-in rock: a sphere pushed in and out by noise.
function proceduralRock(seed) {
  const geo = new THREE.IcosahedronGeometry(0.5, 4);
  const fbm = makeFbm(seed), p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const r = 0.5 * (0.75 + 0.35 * fbm(v.x * 1.7 + v.z, v.y * 1.7 - v.z * 0.6, 3) + 0.12 * fbm(v.x * 5 + 9, v.y * 5 + v.z * 4, 2));
    p.setXYZ(i, v.x * r, v.y * r * 0.72, v.z * r);
  }
  geo.computeVertexNormals();
  return normalizeGeometry(geo);
}

export class RockSet {
  // decorate(material): applied to every rock material (the wet look)
  constructor(decorate) {
    this.decorate = decorate;
    this.group = new THREE.Group();
    this.meshes = [];
    this.models = [];                                // loaded scans: { geometry, material }
    const mat = decorate(new THREE.MeshStandardMaterial({ color: 0x77726b, roughness: 0.92, flatShading: true }));
    this.builtIn = [0, 1, 2, 3].map((s) => ({ geometry: proceduralRock(11 + s), material: mat }));
    this.loadErrors = [];
  }

  // Loads the scanned models if they are there. Returns true if any were loaded.
  async loadModels(basePath = 'assets/rocks/') {
    const probe = await fetch(`${basePath}${ROCK_MODELS[0]}/model.fbx`, { method: 'HEAD' }).catch(() => null);
    if (!probe || !probe.ok) return false;
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    const manager = new THREE.LoadingManager();
    // the FBX files reference textures by their original paths; we bind our own maps instead
    manager.setURLModifier((url) => (/\.(jpe?g|png|tga|exr|tif+)$/i.test(url) ? BLANK : url));
    const fbx = new FBXLoader(manager), texLoader = new THREE.TextureLoader();
    const tex = (url, srgb) => {
      const t = texLoader.load(url);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const loaded = await Promise.all(ROCK_MODELS.map(async (name) => {
      try {
        const dir = `${basePath}${name}/`;
        const obj = await fbx.loadAsync(dir + 'model.fbx');
        obj.updateMatrixWorld(true);
        let src = null;
        obj.traverse((o) => { if (o.isMesh && (!src || o.geometry.attributes.position.count > src.geometry.attributes.position.count)) src = o; });
        if (!src) throw new Error('no mesh');
        const geometry = normalizeGeometry(src.geometry.clone().applyMatrix4(src.matrixWorld));
        const material = this.decorate(new THREE.MeshStandardMaterial({
          map: tex(dir + 'basecolor.jpg', true), normalMap: tex(dir + 'normal.jpg'),
          roughnessMap: tex(dir + 'roughness.jpg'), aoMap: tex(dir + 'ao.jpg'),
          normalScale: new THREE.Vector2(1, -1), roughness: 1, metalness: 0,      // -1: DirectX-style normal maps
        }));
        return { geometry, material };
      } catch (err) {
        this.loadErrors.push(`${name}: ${err.message}`);
        return null;
      }
    }));
    this.models = loaded.filter(Boolean);
    return this.models.length > 0;
  }

  clear() {
    for (const m of this.meshes) this.group.remove(m);
    this.meshes = [];
  }

  // e: one entry of rockLayout (see terrain.js)
  addRock(grid, e, useModels) {
    const pool = useModels && this.models.length ? this.models : this.builtIn;
    const a = pool[Math.min(pool.length - 1, Math.floor(e.pick * pool.length))];
    const m = new THREE.Mesh(a.geometry, a.material);
    m.castShadow = true; m.receiveShadow = true;
    m.scale.setScalar(e.size);
    m.rotation.set(e.tiltX, e.rotY, e.tiltZ);
    const height = (a.geometry.boundingBox.max.y - a.geometry.boundingBox.min.y) * e.size;
    m.position.set(e.x, grid.groundAt(e.x, e.z) + height * (0.5 - e.sink), e.z + (e.dz || 0));
    this.group.add(m); this.meshes.push(m);
    return m;
  }

  remove(mesh) {
    this.group.remove(mesh);
    this.meshes = this.meshes.filter((m) => m !== mesh);
  }

  layout(terrain, rp) {
    this.clear();
    for (const e of rockLayout(terrain, rp)) this.addRock(terrain.grid, e, rp.useModels);
  }

  // Rebuild grid.height = max(bare ground, rock tops) from where the rocks are now.
  bakeInto(grid) {
    grid.clearRocks();
    const v = new THREE.Vector3();
    for (const m of this.meshes) {
      m.updateMatrixWorld(true);
      const p = m.geometry.attributes.position, out = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
      }
      grid.stampTriangles(out, m.geometry.index ? m.geometry.index.array : null);
    }
  }
}

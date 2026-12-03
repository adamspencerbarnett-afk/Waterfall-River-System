# three.js 0.187.0 (copy)

The files the lab needs from the [three](https://www.npmjs.com/package/three) npm package, version 0.187.0, copied unchanged so the page runs as a static site with no install step. MIT license: see `LICENSE` here. `examples/jsm/libs/fflate.module.js` is fflate 0.8.3 (MIT, licence note in its header).

| File | Used for |
|---|---|
| `build/three.module.js`, `build/three.core.js` | The library |
| `examples/jsm/controls/TransformControls.js` | Moving, turning and scaling a rock |
| `examples/jsm/loaders/FBXLoader.js`, `curves/NURBS*.js`, `libs/fflate.module.js` | Loading the optional scanned rock models (only fetched if they exist) |

To update: `npm install three@<version>` somewhere and copy the same files from `node_modules/three/`.

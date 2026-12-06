# Getting started with three.js r187 in the studio

<!-- studio-kit: source docs/llms-full.txt lines 1-268 of three r187; the import-map/CDN/"always use latest" guidance and the HTML wrappers of the examples were rewritten, see the annotations below -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes. Imports of `three/addons/…` were rewritten to `three/examples/jsm/…`.

<!-- studio-kit: added studio notes -->

> Three.js is a cross-browser JavaScript library for creating 3D graphics using WebGL and WebGPU.

## Instructions for Large Language Models

When generating Three.js code, follow these guidelines:

### 1. Import from the bundled `three` module (no CDN scripts, no import maps)

<!-- studio-kit: rewritten from "### 1. Use Import Maps (Not Old CDN Patterns)" (source lines 9-33: a CDN <script> tag, a jsDelivr import map and "always use latest version"). The studio has no network and bundles one pinned `three` (0.187.0 = r187) into the game build -->

WRONG - none of these work in the studio (there is no network and no HTML page to edit):
- loading three.js with a `<script src="…">` tag, a CDN URL or a global `THREE` from a `three.min.js` file;
- an HTML `<script type="importmap">` that maps `three` to a CDN URL;
- trying to "use the latest version": the version is pinned to r187 (`three@0.187.0`) by the studio and the examples below were written for it.

CORRECT - import from the bundled module; addons come from `three/examples/jsm/...` subpaths:

```js
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
```

The WebGPU build and TSL come from the same package: `import * as THREE from 'three/webgpu';` and `import { … } from 'three/tsl';` (see sections 2 and 3). The studio's game template decides which addon subpaths are allowed in a game; if an addon import does not resolve, pick another approach instead of pasting library code or adding a URL. The build defines `import.meta.url` for you.

### 2. Choosing Between WebGLRenderer and WebGPURenderer

Three.js maintains both renderers:

**Use WebGLRenderer** (default, mature):
- Maximum browser compatibility
- Well-established, many years of development
- Most examples and tutorials use this

```js
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer();
```

**Use WebGPURenderer** when you need:
- Custom shaders/materials using TSL (Three.js Shading Language)
- Compute shaders
- Advanced node-based materials

```js
import * as THREE from 'three/webgpu';
const renderer = new THREE.WebGPURenderer();
await renderer.init();
```

> **Studio:** `WebGLRenderer` is the studio default. `WebGPURenderer` and TSL node materials have not been verified in the studio's game frame yet: use them only when the game's design needs TSL or compute shaders, and check the game template first.

<!-- studio-kit: added studio note on WebGPURenderer -->

### 3. TSL (Three.js Shading Language)

When using WebGPURenderer, use TSL instead of raw GLSL for custom materials:

```js
import { texture, uv, color } from 'three/tsl';

const material = new THREE.MeshStandardNodeMaterial();
material.colorNode = texture( myTexture ).mul( color( 0xff0000 ) );
```

TSL benefits:
- Works with both WebGL and WebGPU backends
- No string manipulation or onBeforeCompile hacks
- Type-safe, composable shader nodes
- Automatic optimization

### 4. NodeMaterial Classes (for WebGPU/TSL)

When using TSL, use node-based materials:
- MeshBasicNodeMaterial
- MeshStandardNodeMaterial
- MeshPhysicalNodeMaterial
- LineBasicNodeMaterial
- SpriteNodeMaterial

---

## Complete Code Examples

### Basic Scene with WebGLRenderer

<!-- studio-kit: the HTML wrapper (doctype, <style>, <script type="importmap">, <script type="module">) was removed and `three/addons/` was rewritten to `three/examples/jsm/`; only the module code is kept. In the studio the game template owns the canvas/host element and the fixed-timestep loop: do not advance game state in `renderer.setAnimationLoop`, render from the template's render step. -->

```js
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Scene
const scene = new THREE.Scene();

// Camera
const camera = new THREE.PerspectiveCamera( 75, window.innerWidth / window.innerHeight, 0.1, 1000 );
camera.position.z = 5;

// Renderer
const renderer = new THREE.WebGLRenderer( { antialias: true } );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.setPixelRatio( window.devicePixelRatio );
document.body.appendChild( renderer.domElement );

// Controls
const controls = new OrbitControls( camera, renderer.domElement );

// Lighting
const ambientLight = new THREE.AmbientLight( 0x404040 );
scene.add( ambientLight );

const directionalLight = new THREE.DirectionalLight( 0xffffff, 1 );
directionalLight.position.set( 5, 5, 5 );
scene.add( directionalLight );

// Mesh
const geometry = new THREE.BoxGeometry( 1, 1, 1 );
const material = new THREE.MeshStandardMaterial( { color: 0x00ff00 } );
const cube = new THREE.Mesh( geometry, material );
scene.add( cube );

// Handle resize
window.addEventListener( 'resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize( window.innerWidth, window.innerHeight );
} );

// Animation loop
function animate() {
  cube.rotation.x += 0.01;
  cube.rotation.y += 0.01;
  controls.update();
  renderer.render( scene, camera );
}
renderer.setAnimationLoop( animate );
```

### Basic Scene with WebGPURenderer and TSL

<!-- studio-kit: the HTML wrapper and the import map (which aliased `three` to the WebGPU build and added `three/tsl`) were removed; `import * as THREE from 'three'` became `import * as THREE from 'three/webgpu'` to keep the WebGPU build; `three/addons/` was rewritten to `three/examples/jsm/`. WebGPURenderer is unverified in the studio (see the note in section 2). Render only: `renderer.setAnimationLoop( animate )` below is an illustration, the template's fixed-timestep loop runs the simulation and `animate` must not advance game state. -->

```js
import * as THREE from 'three/webgpu';
import { color, positionLocal, sin, time } from 'three/tsl';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Scene
const scene = new THREE.Scene();

// Camera
const camera = new THREE.PerspectiveCamera( 75, window.innerWidth / window.innerHeight, 0.1, 1000 );
camera.position.z = 5;

// Renderer
const renderer = new THREE.WebGPURenderer( { antialias: true } );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.setPixelRatio( window.devicePixelRatio );
document.body.appendChild( renderer.domElement );

await renderer.init();

// Controls
const controls = new OrbitControls( camera, renderer.domElement );

// Lighting
const ambientLight = new THREE.AmbientLight( 0x404040 );
scene.add( ambientLight );

const directionalLight = new THREE.DirectionalLight( 0xffffff, 1 );
directionalLight.position.set( 5, 5, 5 );
scene.add( directionalLight );

// Custom TSL material
const material = new THREE.MeshStandardNodeMaterial();
material.colorNode = color( 0x00ff00 ).mul( sin( time ).mul( 0.5 ).add( 0.5 ) );
material.positionNode = positionLocal.add( sin( time.add( positionLocal.y ) ).mul( 0.1 ) );

// Mesh
const geometry = new THREE.BoxGeometry( 1, 1, 1 );
const cube = new THREE.Mesh( geometry, material );
scene.add( cube );

// Handle resize
window.addEventListener( 'resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize( window.innerWidth, window.innerHeight );
} );

// Animation loop
function animate() {
  cube.rotation.x += 0.01;
  cube.rotation.y += 0.01;
  controls.update();
  renderer.render( scene, camera );
}
renderer.setAnimationLoop( animate );
```

### Loading a GLTF Model

<!-- studio-kit: illustration only. `'model.glb'` stands for the packed asset: in the studio pass the embedded `blob:`/`data:` URL (see the studio preamble). Draco-compressed GLB works only if the game template supplies the decoder files (r187 `DRACOLoader` fetches them from a URL at run time); otherwise use uncompressed GLB. KTX2/Basis textures are not usable in the studio (the transcoder files are not packaged): use PNG/WebP. `three/addons/` was rewritten to `three/examples/jsm/`. -->

```js
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const loader = new GLTFLoader();

loader.load(
  'model.glb',
  ( gltf ) => {
    scene.add( gltf.scene );
  },
  ( progress ) => {
    console.log( ( progress.loaded / progress.total * 100 ) + '% loaded' );
  },
  ( error ) => {
    console.error( 'Error loading model:', error );
  }
);
```

---


---
name: threejs-asset-pipeline
description: "Compressed glTF assets for three.js: which loader wiring each codec needs (Draco, meshopt, quantization, WebP/AVIF) and what a missing piece throws. Reference only in the studio: the gltf-transform CLI and gltfjsx are not available; asset optimisation is done by the engine's tools. Use when a loaded model needs a decoder or fails with a compression error."
---

> **Studio preamble (three.js).** Written for r186; the studio pins r187 (three 0.187.0): see `skills/three/SKILL.md` for r187 changes.
> There is NO network and no installs. Import from the bundled `three` and `three/examples/jsm/...`; import maps, CDN script tags and `npx`/`npm` lines do not apply. Every asset (models, textures, HDR, audio, fonts) is packed into the build as `data:`/`blob:` URLs, so examples that load by relative path or URL (`"model.glb"`, `"color.jpg"`) are illustrations: load the project's embedded asset URLs instead (fonts are inline `data:` URIs). `import.meta.url` is defined by the build (do not build asset URLs from it). KTX2/Basis is not usable (the transcoder files are not packaged). Draco works only if the template supplies the decoder files: call `setDecoderPath({ js, wasm })` with the template's URLs. The template's fixed-timestep loop owns simulation: `renderer.setAnimationLoop` / `requestAnimationFrame` examples are render-only, so keep game logic and `Timer` deltas out of them (use the template's `dt`). The studio renders with `WebGLRenderer`; the WebGPU/TSL sections are reference only and untested in the sandbox.
> The game template creates the renderer, the canvas, resize handling and the loop — reuse its handles; Quick Start code that creates a `WebGLRenderer` or appends a canvas is illustrative.

<!-- studio-kit: added studio preamble (template-handles line, assets, no network, bundled imports, KTX2/Draco, template loop, r186 note) -->

> **Not available in the studio:** asset optimisation is done by the engine's tools. The `npx @gltf-transform/cli` commands, the Node scripting SDK and `gltfjsx` were removed from this skill; what remains is background on what compressed glTF files need at load time.

<!-- studio-kit: added not-available note and removed the gltf-transform CLI / SDK / gltfjsx instructions (no network, no installs; asset optimisation is done by the engine's tools) -->

# Three.js Asset Pipeline

Targets three.js r186. Examples use WebGLRenderer; the WebGPU and TSL section uses WebGPURenderer.

## Quick Start

<!-- studio-kit: removed the `inspect` / `optimize` CLI commands (gltf-transform is not available in the studio) -->

Compressed glTF output needs matching loader wiring. Draco output needs a DRACOLoader attached (in the studio, give it the template's decoder files; see Loader Setup); WebP textures decode in the browser:

```javascript
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const sun = new THREE.DirectionalLight(0xffffff, 2); // glTF PBR materials render black without lights or an environment
sun.position.set(3, 5, 2);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x444444, 1.5));

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(2, 1.5, 3);
camera.lookAt(0, 0, 0);

const gltf = await new GLTFLoader()
  .setDRACOLoader(new DRACOLoader().setDecoderPath({ js: dracoJsUrl, wasm: dracoWasmUrl })) // the template supplies the two decoder URLs (studio-kit note: the game template provides these as data:/blob: URLs (see the template skill); never build them from import.meta.url)
  .loadAsync("model.opt.glb");
scene.add(gltf.scene);

function animate() {
  renderer.render(scene, camera);
}

renderer.setAnimationLoop(animate);
```

## Reading a file's requirements

<!-- studio-kit: removed the `inspect` / `validate` CLI commands, the `optimize` command and its flags (gltf-transform is not available in the studio) -->

A glTF lists what it needs in `extensionsRequired`, and that is the runtime contract: `KHR_draco_mesh_compression`, `EXT_meshopt_compression` and `KHR_texture_basisu` each map to a piece of loader wiring below (KTX2 is not usable in the studio), while `KHR_mesh_quantization`, `EXT_mesh_gpu_instancing`, `EXT_texture_webp` and `EXT_texture_avif` need nothing at runtime.

## Geometry Compression

Three codecs with different tradeoffs — pick per model, not per project:

- **Draco**: compresses triangle-mesh geometry only — animation, morph targets, textures, points and lines are not compressed. Runtime: DRACOLoader.
- **Meshopt**: compresses point, line and triangle geometry, morph targets and animation tracks, and decodes very quickly; pair it with lossless gzip or brotli over the wire. Runtime: MeshoptDecoder.
- **Quantize**: stores float attributes as 8- or 16-bit integers under KHR_mesh_quantization — smaller on disk and in GPU memory, and no decoder to wire; GLTFLoader reads quantized attributes natively.

<!-- studio-kit: removed the Geometry Compression CLI commands, the gzip paragraph and the 'make draco, meshopt or optimize the last command in a chain' paragraph (gltf-transform is not available in the studio) -->

## Texture Compression

Two different problems: KTX2 (Basis Universal) stays compressed in GPU memory wherever the GPU supports one of its transcode targets (KTX2Loader falls back to uncompressed RGBA otherwise) and uploads fast — it optimizes GPU memory and performance — while WebP and AVIF shrink the download and are decompressed to raw pixels in GPU memory, which can occupy 4-8x more there.

<!-- studio-kit: removed the texture-compression CLI commands (gltf-transform is not available in the studio) -->

KTX2 is not usable in the studio (the transcoder files are not packaged). WebP and AVIF decode in the browser and need no loader wiring.

<!-- studio-kit: removed the Scene Optimization Commands section (weld/simplify/join/instance/dedup/prune CLI; gltf-transform is not available in the studio) -->

## Loader Setup for Each Output

The pipeline choice decides the loader wiring. In the studio, give DRACOLoader the template's decoder files with `setDecoderPath({ js, wasm })` (data:/blob: URLs): the default decoder URLs are built from `import.meta.url` and point at files that are not packaged. KTX2Loader is unavailable (the transcoder files are not packaged), so create none.

```javascript
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

// Wire every codec the pipeline may emit; a missing one throws at load time
const gltfLoader = new GLTFLoader()
  .setDRACOLoader(new DRACOLoader().setDecoderPath({ js: dracoJsUrl, wasm: dracoWasmUrl })) // KHR_draco_mesh_compression; the template supplies the two decoder URLs
  .setMeshoptDecoder(MeshoptDecoder); // EXT_meshopt_compression; the decoder module embeds its WASM, untested in the studio sandbox
// KHR_texture_basisu needs KTX2Loader, which is not available in the studio

const gltf = await gltfLoader.loadAsync("model.opt.glb");
scene.add(gltf.scene);
```

What each missing piece throws: a Draco file without a DRACOLoader ("No DRACOLoader instance provided"), a meshopt file without a decoder ("setMeshoptDecoder must be called before loading compressed files"), a KTX2 file without a KTX2Loader ("setKTX2Loader must be called before loading KTX2 textures"), and a KTX2Loader that never ran `detectSupport` ("Missing initialization with `.detectSupport( renderer )`"). WebP and AVIF textures, quantized attributes and EXT_mesh_gpu_instancing need none of this.

<!-- studio-kit: removed the Scripted Pipelines (Node SDK) and React Output with gltfjsx sections (gltf-transform, `node pipeline.mjs` and `npx gltfjsx` are not available in the studio; React Three Fiber is not a studio engine) -->

## WebGPU and TSL

The loaders and addons above are identical under WebGPURenderer, which renders the loaded materials as node materials by itself (`mesh.material` stays the class GLTFLoader created). The studio renders with WebGLRenderer, so this section is reference only.

<!-- studio-kit: removed the KTX2Loader WebGPU example (KTX2 is not usable in the studio) -->

## Common Mistakes

<!-- studio-kit: removed the import-map specifier mistake and the gltf-transform CLI mistakes (npx lines are not available in the studio) -->
- `new GLTFLoader().loadAsync("draco.glb")` → `new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath({ js: dracoJsUrl, wasm: dracoWasmUrl })).loadAsync("draco.glb")`: loading a KHR_draco_mesh_compression file without a DRACOLoader throws "No DRACOLoader instance provided". <!-- studio-kit: in the studio give the DRACOLoader the template's decoder URLs: `new DRACOLoader().setDecoderPath({ js, wasm })` -->
- `new GLTFLoader().loadAsync("meshopt.glb")` → `new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync("meshopt.glb")`: an EXT_meshopt_compression file throws "setMeshoptDecoder must be called before loading compressed files".
<!-- studio-kit: removed the KTX2 mistake lines, the 'default decoder path' mistake (the studio must pass the template's decoder files) -->
- `dracoLoader.setDecoderConfig({ type: "js" })` → `new DRACOLoader()`: setDecoderConfig is deprecated in r185; without it DRACOLoader uses the WASM decoder wherever WebAssembly exists.
<!-- studio-kit: removed the KTX2 detectSupportAsync mistake and the npx gltf-transform dequantize mistake -->

## See Also

- `threejs-loaders` - the runtime side: loading progress, caching, cloning skinned models and disposal of what the pipeline produces.
<!-- studio-kit: removed the threejs-react-three-fiber pointer (React Three Fiber is not a studio engine; the skill is not vendored) -->
- `threejs-performance` - measuring what the pipeline bought: draw calls, GPU memory and renderer.info.

---
name: three
description: "Three.js r187 (three 0.187.0) reference for the studio's 3D games. Use it before writing, fixing or porting any Three.js code, from a one-line fix to a whole game. Routes to topic files: getting started (scene, camera, WebGLRenderer, WebGPURenderer, OrbitControls, GLTFLoader, resize), TSL Three.js Shading Language (Fn, uniform, NodeMaterial colorNode positionNode, MeshStandardNodeMaterial, texture, attribute, storage, compute, instancedArray, varying), operators and math, If/Switch/Loop, lights and shadows, fog and background, render pipeline (pass, MRT, bloom, FXAA, post-processing), RTT, oscillators, UV, random, hash, packing, blend modes, color adjustments, material inputs, MaterialX noise, context, override, isolate, sub-builds, raymarching, WGSL/GLSL, and an index of every r187 class name."
---

> **Studio preamble (assets).** In the studio every asset is packed into the game build as `data:`/`blob:` URLs and there is NO network. Examples in this skill that load files by relative path or URL (`'model.glb'`, `'../examples/textures/uv_grid_opengl.jpg'`, `TextureLoader().load(...)`) are illustrations: pass the packed asset's `blob:`/`data:` URL instead. Fonts are inline `data:` URIs only. The game build is a classic bundle that defines `import.meta.url` for you; do not build asset URLs from it. Textures are PNG/WebP/JPEG: **KTX2/Basis is not usable in the studio** (its transcoder files are not packaged). Draco-compressed GLB works only if the game template supplies the decoder files; otherwise use uncompressed GLB.

<!-- studio-kit: reworded the KTX2/Basis reason (transcoder files are not packaged, not 'eval') and softened the Draco claim (r187 DRACOLoader fetches its decoder files from a URL at run time) -->

<!-- studio-kit: authored for the studio kit (router, pitfalls, preamble). The references/ files are split from three.js r187 docs/llms-full.txt with the network/CDN/"latest" guidance rewritten; every change is marked in them and listed in skills-lock.json -->

## What this skill is (and is not)

The source is three.js's own `llms-full.txt` for **r187**: a short getting-started guide plus a long **TSL (Three.js Shading Language)** reference. It has **no per-class API pages** for the core library (Scene, cameras, geometries, standard materials, loaders, animation, audio, math). [references/class-index.md](references/class-index.md) lists every class name that exists in r187 but not their signatures: read the `three` package in the project (`src/`, `examples/jsm/`, type declarations if shipped) for exact signatures, and use `references/getting-started.md` for the working boilerplate.

## Read before you write

1. **List the files.** Write down every row below that your task touches. A typical game uses `getting-started` plus one or two more; a TSL material or post-processing effect usually lists four to six.
2. **Read each listed file before you write that part**, even for a one-line change. Open the file itself; a Grep hit is a fragment that drops the rule and the exception beside it.
3. **Done when every file on your list has been opened.** Then check your code against the pitfalls below.

| Your task or symptom | Read |
|---|---|
| Scene, camera, renderer, lights, controls, resize, loading a GLB; WebGLRenderer or WebGPURenderer | [getting-started](references/getting-started.md) |
| What TSL is, node graph, NodeBuilder, node update lifecycle, serialization | [tsl-introduction](references/tsl-introduction.md) |
| `colorNode`, `positionNode`, `normalNode`, `opacityNode`, `emissiveNode`, `outputNode`, `*NodeMaterial` classes | [tsl-node-material](references/tsl-node-material.md) |
| Method chaining, swizzle, `float()`/`vec3()`/`color()` conversions, operators, integer type promotion | [tsl-values-and-operators](references/tsl-values-and-operators.md) |
| `sin`, `mix`, `smoothstep`, `clamp`, `dot`, `normalize`, `fract`, `pow`, constants | [tsl-math](references/tsl-math.md) |
| `Fn()`, layouts, closures, `.assign()`, `.toVar()`, `Var`/`Const` | [tsl-functions](references/tsl-functions.md) |
| `property`, `varyingProperty`, built-in properties (`roughness`, `diffuseColor`), `array()`, `struct()` | [tsl-properties-and-types](references/tsl-properties-and-types.md) |
| `If`/`ElseIf`/`Else`, `Switch`, `select`, `Loop`, `Break`/`Continue` | [tsl-control-flow](references/tsl-control-flow.md) |
| `vertexStage`, `varying`, `compute()`, `workgroupArray`, `instanceIndex`, subgroup ops | [tsl-shader-stages-and-compute](references/tsl-shader-stages-and-compute.md) |
| `OnFrameUpdate`, `OnMaterialUpdate`, `OnObjectUpdate`, `atomicAdd` | [tsl-events-and-atomic](references/tsl-events-and-atomic.md) |
| `attribute`, `uv()`, `texture()`, `uniform()`, uniform groups, `uniformArray`, `storage`, `storageTexture`, `instancedArray` | [tsl-inputs](references/tsl-inputs.md) |
| `positionLocal/World/View`, `normalView`, `tangent`, `cameraPosition`, `modelWorldMatrix`, `screenUV`, `viewportSharedTexture`, depth | [tsl-accessors](references/tsl-accessors.md) |
| `lights()`, `lightsNode`, `shadow()`, `castShadowNode`, `ProjectorLight` | [tsl-lighting](references/tsl-lighting.md) |
| `scene.fogNode`, `fog()`, `scene.backgroundNode`, procedural sky | [tsl-scene](references/tsl-scene.md) |
| `pass()`, `mrt()`, `bloom`, `gaussianBlur`, `dof`, `fxaa`, `smaa`, `renderOutput`, `renderPipeline.outputNode` | [tsl-render-pipeline](references/tsl-render-pipeline.md) |
| `rtt()`, `time`, `deltaTime`, `oscSine`, `rotate`, `rotateUV`, `spherizeUV`, `replaceDefaultUV` | [tsl-utilities](references/tsl-utilities.md) |
| `range()`, `hash()`, `remap`, `packNormalToRGB`, `.debug()`; particle emitters (fire, smoke, sparks) | [tsl-random-remap-packing-debug](references/tsl-random-remap-packing-debug.md) |
| `blendScreen`/`blendOverlay`, `hue`, `saturation`, `vibrance`, `posterize`, `grayscale`, `luminance` | [tsl-display](references/tsl-display.md) |
| `materialColor`, `materialRoughness`, `materialReference`, `NodeMaterialInstance` | [tsl-material-inputs](references/tsl-material-inputs.md) |
| `mx_noise_float`, `mx_fractal_noise_float`, `mx_worley_noise_*`, `mx_ramp*`, `mx_aastep` | [tsl-materialx](references/tsl-materialx.md) |
| `context()`, `getUV`, `setName`, `uniformFlow`, `overrideNode`, `isolate`, `.once()`/sub-builds | [tsl-context](references/tsl-context.md) |
| `RaymarchingBox`, transpiling GLSL, `wgslFn`, `glslFn` | [tsl-extending-and-native](references/tsl-extending-and-native.md) |
| Does a class/addon exist in r187, and what is it called | [class-index](references/class-index.md) |

## Pitfalls in the studio

- **Imports.** `import * as THREE from 'three'`; addons from `three/examples/jsm/...` (the references were rewritten from `three/addons/...`); the WebGPU build is `three/webgpu`, TSL is `three/tsl`. No CDN `<script>` tags or import maps, no other version: the build pins `three@0.187.0`. `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline` and the storage classes live in `three/webgpu`, not in `three`.
- **Snippets are illustrations.** In ```` ```tsl ```` blocks `import 'scenes/shaderball'`, `model`, `scene`, `camera`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site viewer: create your own scene and call your own update. Texture/model paths are illustrations (see the preamble).
- **Renderer setup in the game frame.** Use the canvas/host element the game template provides (`new THREE.WebGLRenderer({ canvas, antialias: true })` takes an existing canvas). On resize call `renderer.setSize(width, height, false)` from the host's size, then set `camera.aspect` and `camera.updateProjectionMatrix()`. Consider capping `renderer.setPixelRatio` at 2.
- **The loop lives in the template.** The fixed-timestep simulation loop is the game template's: advance game state there and render once per frame from the template's render step. Do **not** use `renderer.setAnimationLoop` (or your own `requestAnimationFrame`) to run simulation; the examples that do are illustrations.
- **Dispose what you remove.** Call `dispose()` on geometries, materials, textures and render targets when you remove them from a scene, and `renderer.dispose()` on teardown; three.js does not free GPU resources for you.
- **Colour space.** Colour textures (albedo, emissive) need `texture.colorSpace = THREE.SRGBColorSpace`; data textures (normal, roughness, masks) stay linear.
- **WebGPU and TSL are unverified in the studio.** `WebGLRenderer` is the default. TSL node materials need `WebGPURenderer` (`await renderer.init()` before the first render) and are not verified in the game frame yet: use them only when the design needs them, and check the game template. Prefer method chaining (`a.mul(b).add(c)`) over importing `mul`/`add` from `three/tsl`.
- **Not available.** KTX2/Basis textures; the `AmmoPhysics`/`JoltPhysics`/`RapierPhysics` addons (they fetch their engines from a CDN at run time: physics comes from the game template); anything else that downloads decoders, WASM or libraries at run time; the third-party packages mentioned in `tsl-introduction` (`tsl-textures`, a Vite operator plugin, `@typegpu/three`).

## Changed or removed in r187 (do not write the old forms)

- `TempNode` is deprecated: extend `Node` directly ([tsl-introduction](references/tsl-introduction.md)).
- `VarIntent()`/`.toVarIntent()` removed; `nodeProxyIntent()`/`nodeObjectIntent()` replaced by `nodeProxyAssignable()`/`nodeObjectAssignable()` ([tsl-functions](references/tsl-functions.md)).
- `transformedNormalView`, `transformedNormalWorld`, `transformedClearcoatNormalView` removed: use `normalView`, `normalWorld`, `clearcoatNormalView` ([tsl-accessors](references/tsl-accessors.md)).
- Integer constants truncate and plain numbers adopt the integer type of the other operand: `int(1.5)` is `1`, `instanceIndex.mul(0.5)` is `instanceIndex * 0u`; use `.toFloat()` or `float()` for float math ([tsl-values-and-operators](references/tsl-values-and-operators.md)).
- `renderer.compute(node, dispatchSize)` throws for a node made with `compute(count)`: use `.compute(count)` with `renderer.compute(node)`, or `.computeKernel(workgroupSize)` with a dispatch size ([tsl-shader-stages-and-compute](references/tsl-shader-stages-and-compute.md)).
- `label()` is deprecated: use `setName()` ([tsl-context](references/tsl-context.md)).
- `renderer.library.addLight()` and `getLightNodeClass()` are deprecated: register with `SunLight.registerNode(SunLightNode)` ([tsl-lighting](references/tsl-lighting.md)).
- `MeshPhysicalMaterial.iridescenceThicknessRange` is deprecated: use `iridescenceThicknessMinimum`/`iridescenceThicknessMaximum` ([tsl-node-material](references/tsl-node-material.md)).
- Use `textureNode.sample(uv)` rather than `textureNode.uv(uv)` (the latter mutates the node) ([tsl-inputs](references/tsl-inputs.md)); detect background depth with `isBackgroundDepth(depth)` ([tsl-accessors](references/tsl-accessors.md)).

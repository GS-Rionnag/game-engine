# TSL: pass, MRT, post-processing and output color transform

<!-- studio-kit: source docs/llms-full.txt lines 4754-5225 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes. Imports of `three/addons/…` were rewritten to `three/examples/jsm/…`.

<!-- studio-kit: added studio notes -->

## Render Pipeline

## Pass

In TSL, **`pass( scene, camera, options )`** creates a `PassNode` that renders a scene from a given camera into an internal render target and returns its output as a TSL texture/expression.

This is the cornerstone of post-processing pipelines and compositing in WebGPU: it allows entire scenes to be rendered, manipulated with TSL math or effects (like blur, color grading, tone mapping, edge detection, vignette), and chained together using `RenderPipeline`.

<code name="postProcessing" default="true">Post-processing</code>

::: api pass( scene, camera, options? ) : PassNode - Creates a render pass node for a scene and camera.
- **scene**: `Scene` - The scene to render.
- **camera**: `Camera` - The camera to render from.
- **options**: `Object` - (Optional) Options for the internal render target (e.g. `minFilter`, `magFilter`, `type`, `depthBuffer`, `samples`).
:::

::: api depthPass( scene, camera, options? ) : PassNode - Creates a dedicated depth pass node that renders the depth buffer of the scene. :::

::: api pass.getTextureNode( name? ) : TextureNode - Returns the texture node for the primary output or named MRT attachment. :::

::: api pass.getDepthNode() : Node - Returns the non-linear depth node from the pass's depth buffer. :::

::: api pass.getLinearDepthNode() : Node - Returns the linear depth (normalized 0 to 1) from the pass's depth buffer. :::

::: api pass.getViewZNode() : Node - Returns the view-space Z depth node from the pass's depth buffer. :::

::: api pass.setResolutionScale( scale ) - Sets a multiplier for the pass resolution relative to the renderer size (e.g. `0.5` for half resolution). :::

```js
import { pass, screenUV, vec2 } from 'three/tsl';

// 1. Create a scene render pass
const scenePass = pass( scene, camera );

// 2. Manipulate the render pass output using TSL operations (e.g., Vignette effect)
const vignette = screenUV.distance( vec2( 0.5 ) ).mul( 1.5 ).oneMinus().clamp();
const finalOutput = scenePass.rgb.mul( vignette );

// 3. Assign the composited pass to the render pipeline
renderPipeline.outputNode = finalOutput;
```

```tsl postProcessing
import 'scenes/shaderball';
import { pass, screenUV, vec2 } from 'three/tsl';

// 1. Create a scene render pass
const scenePass = pass( scene, camera );

// 2. Create a smooth circular vignette effect
const distFromCenter = screenUV.distance( vec2( 0.5 ) );
const vignette = distFromCenter.mul( 1.4 ).oneMinus().clamp();

// 3. Apply color grading and vignette to the scene pass output
const postProcess = scenePass.rgb.mul( vignette );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = postProcess;
```

## MRT

**MRT** (Multiple Render Targets) allows a single render pass to output to multiple render target textures simultaneously from a single fragment shader execution.

This is essential for deferred rendering pipelines, G-Buffer generation, and advanced screen-space post-processing effects (such as SSAO, SSR, SSGI, Motion Blur, Bloom, and selective masks) without rendering the scene geometry multiple times.

<code name="splitView" default="true">Color, Normals and Positions</code>

::: api mrt( outputNodes ) : MRTNode - Creates a Multiple Render Target (MRT) node mapping named targets to node expressions.
- **outputNodes**: `Object<string, Node>` - Dictionary mapping output attachment names (e.g., `output`, `normal`, `position`, `mask`) to their corresponding node expressions.
:::

::: api pass.setMRT( mrtNode ) - Configures a render pass to output to Multiple Render Targets. :::

::: api pass.getTextureNode( name ) : TextureNode - Retrieves the texture node corresponding to a named MRT output attachment from the pass. :::

### Material-Level MRT

::: api material.mrtNode - Assigns a custom MRT node directly to a material to override or append specific output attachments. :::

In addition to setting MRT on the render pass, individual materials can define their own `material.mrtNode` to output custom data (such as selective bloom masks, object IDs, or custom depth) into separate attachments:

```js
// This material outputs a custom glow mask into the 'mask' attachment
glowMaterial.mrtNode = mrt( {
	mask: output
} );
```

```tsl splitView
import 'scenes/shaderball';
import { pass, mrt, output, normalWorld, positionWorld, screenUV, step, mix } from 'three/tsl';

// 1. Create a scene render pass
const scenePass = pass( scene, camera );

// 2. Configure the pass to output Color, World Normals, and World Positions simultaneously via MRT
scenePass.setMRT( mrt( {
	output: output,
	normal: normalWorld,
	position: positionWorld
} ) );

// 3. Retrieve individual MRT texture attachments
const colorTexture = scenePass.getTextureNode( 'output' );
const normalTexture = scenePass.getTextureNode( 'normal' );
const positionTexture = scenePass.getTextureNode( 'position' );

// 4. Display split-screen (Left: Color / Center: World Normals / Right: World Positions)
let splitScreen = colorTexture;
splitScreen = mix( splitScreen, normalTexture, step( 0.333, screenUV.x ) );
splitScreen = mix( splitScreen, positionTexture, step( 0.666, screenUV.x ) );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = splitScreen;
```

## Post-Processing

TSL provides a suite of modular post-processing nodes to create screen-space effects, image processing passes, and anti-aliasing techniques in WebGPU.

Effects are encapsulated into reusable nodes from `three/examples/jsm/tsl/display/` that process render pass outputs `pass( scene, camera )` and can be seamlessly combined and assigned to `renderPipeline.outputNode`.

<code name="bloomExample" default="true">Bloom</code>
<code name="gaussianBlurExample">Gaussian Blur</code>
<code name="dofExample">Depth of Field</code>
<code name="filmExample">Film Grain</code>
<code name="dotScreenExample">Dot Screen</code>
<code name="rgbShiftExample">RGB Shift</code>
<code name="sobelExample">Sobel Edge Detection</code>
<code name="afterImageExample">After Image</code>
<code name="radialBlurExample">Radial Blur</code>

::: api bloom( node, strength?, radius?, threshold? ) : BloomNode - Creates a bloom glow effect extracting high-luminance areas.
- **node**: `Node` - Input texture or pass node.
- **strength**: `number` - (Optional) Strength / intensity multiplier of the bloom. Defaults to `1`.
- **radius**: `number` - (Optional) Bloom blur radius. Defaults to `0`.
- **threshold**: `number` - (Optional) Luminance threshold limit below which pixels do not glow. Defaults to `0`.
:::

::: api gaussianBlur( node, directionNode?, sigma?, options? ) : GaussianBlurNode - Applies a two-pass separable Gaussian blur filter.
- **node**: `Node` - Input texture or pass node.
- **directionNode**: `Node | vec2 | number` - (Optional) Direction vector or radius scale. Defaults to `null`.
- **sigma**: `number` - (Optional) Standard deviation kernel radius. Defaults to `4`.
- **options**: `Object` - (Optional) Configuration options (`premultipliedAlpha`, `resolutionScale`).
:::

::: api radialBlur( node, options? ) : Node - Applies a radial blur centered on the screen.
- **node**: `Node` - Input texture or pass node.
- **options**: `Object` - (Optional) Blur options (e.g. `center`, `samples`, `factor`).
:::

::: api hashBlur( node, blurAmount?, options? ) : Node - Applies a randomized stochastic hash blur to the input.
- **node**: `Node` - Input texture or pass node.
- **blurAmount**: `Node | number` - (Optional) Intensity of the blur. Defaults to `0.1`.
- **options**: `Object` - (Optional) Additional options.
:::

::: api bilateralBlur( node, options? ) : BilateralBlurNode - Applies an edge-preserving bilateral filter.
- **node**: `Node` - Input texture or pass node.
- **options**: `Object` - (Optional) Filter radius, spatial sigma, and range sigma.
:::

::: api boxBlur( node, options? ) : Node - Applies a fast box blur filter.
- **node**: `Node` - Input texture or pass node.
- **options**: `Object` - (Optional) Box blur options.
:::

::: api lensflare( node, params? ) : LensflareNode - Generates bloom-based anamorphic streaks and lens flares.
- **node**: `Node` - Input bloom or emissive texture.
- **params**: `Object` - (Optional) Lensflare parameters.
:::

::: api lensDirt( node, dirtTextureNode, intensity? ) : Node - Reveals a lens dirt texture wherever the scene is bright. The input is typically a blurred luminance of the scene, such as a bloom pass; a wider blur reveals the dirt over a larger area. Import from `three/examples/jsm/tsl/display/lensDirt.js`.
- **node**: `Node` - Blurred scene luminance, e.g. the result of `bloom()`.
- **dirtTextureNode**: `TextureNode` - The lens dirt texture.
- **intensity**: `float` - (Optional) Intensity of the lens dirt. Defaults to `1`.
:::

::: api dof( node, viewZNode, focusDistance?, focalLength?, bokehScale? ) : DepthOfFieldNode - Creates a realistic bokeh Depth of Field lens blur.
- **node**: `Node` - Input color texture or pass node.
- **viewZNode**: `Node` - View-space Z depth buffer node (e.g. `pass.getViewZNode()`).
- **focusDistance**: `Node | number` - (Optional) Distance to the focal plane in world units. Defaults to `1`.
- **focalLength**: `Node | number` - (Optional) Lens focal depth range. Defaults to `1`.
- **bokehScale**: `Node | number` - (Optional) Bokeh blur disc size. Defaults to `1`.
:::

::: api chromaticAberration( node, strength?, center?, scale? ) : ChromaticAberrationNode - Simulates optical lens dispersion by offsetting color channels radially.
- **node**: `Node` - Input texture or pass node.
- **strength**: `Node | number` - (Optional) Chromatic separation strength. Defaults to `1.0`.
- **center**: `Node | vec2` - (Optional) Center coordinate of dispersion. Defaults to screen center `(0.5, 0.5)`.
- **scale**: `Node | number` - (Optional) Distortion scale factor. Defaults to `1.1`.
:::

::: api film( node, intensity?, uvNode? ) : FilmNode - Adds cinematic film grain noise.
- **node**: `Node` - Input color node or pass.
- **intensity**: `Node | number` - (Optional) Grain noise intensity factor. Defaults to `null` (full strength).
- **uvNode**: `Node` - (Optional) Custom or animated UV coordinates node. Defaults to screen `uv()`.
:::

::: api dotScreen( node, angle?, scale? ) : Node - Generates a halftone dot raster printing pattern.
- **node**: `Node` - Input color node.
- **angle**: `Node | number` - (Optional) Grid rotation angle in radians. Defaults to `1.57`.
- **scale**: `Node | number` - (Optional) Dot grid frequency. Defaults to `1.0`.
:::

::: api rgbShift( node, amount?, angle? ) : Node - Offsets red and blue channels along a directional vector.
- **node**: `Node` - Input color node.
- **amount**: `Node | number` - (Optional) Channel offset distance. Defaults to `0.005`.
- **angle**: `Node | number` - (Optional) Offset angle in radians. Defaults to `0.0`.
:::

::: api sobel( node ) : Node - Applies a 3x3 Sobel operator for gradient edge detection.
- **node**: `Node` - Input color or depth node (typically after tone mapping). Returns `vec3` grayscale edges.
:::

::: api sharpen( node, sharpness?, denoise? ) : SharpenNode - Enhances edge contrast and image sharpness.
- **node**: `Node` - Input texture or pass node.
- **sharpness**: `Node | number` - (Optional) Sharpness strength. Defaults to `0.5`.
- **denoise**: `Node | number` - (Optional) Denoising threshold to avoid amplifying noise. Defaults to `0.0`.
:::

::: api afterImage( node, damp? ) : AfterImageNode - Blends previous frames to produce persistent motion blur trails.
- **node**: `Node` - Input texture or pass node.
- **damp**: `Node | number` - (Optional) Trail persistence factor between 0 (no trail) and 1 (infinite trail). Defaults to `0.96`.
:::

::: api lut3D( node, lut, size?, intensity? ) : Node - Color grades the image using a 3D Color Lookup Table.
- **node**: `Node` - Input color node.
- **lut**: `Data3DTexture | Texture` - 3D LUT texture.
- **size**: `number` - (Optional) LUT resolution cube size (e.g. `64`). Defaults to `64`.
- **intensity**: `Node | number` - (Optional) Blend intensity. Defaults to `1.0`.
:::

::: api pixelationPass( scene, camera, pixelSize, normalEdgeStrength?, depthEdgeStrength? ) : PixelationPassNode - Renders a stylized pixelated pass with geometric edge outlines.
- **scene**: `Scene` - Scene to render.
- **camera**: `Camera` - Active camera.
- **pixelSize**: `number` - Pixelation block size.
- **normalEdgeStrength**: `number` - (Optional) Outline strength from normal buffer. Defaults to `0.3`.
- **depthEdgeStrength**: `number` - (Optional) Outline strength from depth buffer. Defaults to `0.4`.
:::

::: api transition( nodeA, nodeB, mixTextureNode, mixRatio, threshold?, useTexture? ) : Node - Transitions between two passes using a gradient wipe texture.
- **nodeA**: `Node` - Initial scene pass node.
- **nodeB**: `Node` - Destination scene pass node.
- **mixTextureNode**: `TextureNode` - Wipe / dissolve pattern texture.
- **mixRatio**: `Node | number` - Progress ratio (0 to 1).
- **threshold**: `Node | number` - (Optional) Edge softness threshold. Defaults to `0.1`.
- **useTexture**: `boolean` - (Optional) Whether to sample texture values. Defaults to `true`.
:::

::: api fxaa( node ) : FXAANode - Computes Fast Approximate Anti-Aliasing (FXAA) in sRGB display space.
- **node**: `Node` - Input sRGB color node (apply `renderOutput()` before FXAA).
:::

::: api smaa( node ) : SMAANode - Applies Subpixel Morphological Anti-Aliasing (SMAA) with subpixel pattern reconstruction.
- **node**: `Node` - Input linear scene pass node.
- **options**: `Object` - (Optional) Additional options.
:::

```tsl bloomExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';

// 1. Create a scene render pass
const scenePass = pass( scene, camera );

// 2. Apply Bloom effect to the scene pass and scale intensity
const bloomPass = bloom( scenePass ).mul( .2 );

// 3. Composite the bloom glow over the scene pass
// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = scenePass.add( bloomPass );
```

```tsl gaussianBlurExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { gaussianBlur } from 'three/examples/jsm/tsl/display/GaussianBlurNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Apply a two-pass Gaussian blur filter
const blurredPass = gaussianBlur( scenePass, 3 );

// 3. Assign blurred output to render pipeline
// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = blurredPass;
```

```tsl dofExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { dof } from 'three/examples/jsm/tsl/display/DepthOfFieldNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );
const colorTexture = scenePass.getTextureNode();
const viewZTexture = scenePass.getViewZNode();

// 2. Apply Depth of Field bokeh blur focused on the central model
const focusDistance = 4.5;
const focalLength = 1.2;
const bokehScale = 2.5;

const dofPass = dof( colorTexture, viewZTexture, focusDistance, focalLength, bokehScale );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = dofPass;
```

```tsl filmExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { film } from 'three/examples/jsm/tsl/display/FilmNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Apply cinematic film grain noise
const filmPass = film( scenePass );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = filmPass;
```

```tsl dotScreenExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { dotScreen } from 'three/examples/jsm/tsl/display/DotScreenNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Apply halftone dot raster screen effect
const dotPass = dotScreen( scenePass, 1.57, 0.35 );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = dotPass;
```

```tsl rgbShiftExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { rgbShift } from 'three/examples/jsm/tsl/display/RGBShiftNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Apply horizontal RGB channel displacement
const shiftedPass = rgbShift( scenePass, 0.006, 0.0 );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = shiftedPass;
```

```tsl sobelExample
import 'scenes/shaderball';
import { pass, renderOutput } from 'three/tsl';
import { sobel } from 'three/examples/jsm/tsl/display/SobelOperatorNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Convert to display space before extracting edges
const outputPass = renderOutput( scenePass );

// 3. Extract edges using Sobel gradient operator
const edgePass = sobel( outputPass );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = edgePass;
```

```tsl afterImageExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { afterImage } from 'three/examples/jsm/tsl/display/AfterImageNode.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Retain previous frames to produce an afterimage motion trail
const trailPass = afterImage( scenePass, 0.94 );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = trailPass;
```

```tsl radialBlurExample
import 'scenes/shaderball';
import { pass } from 'three/tsl';
import { radialBlur } from 'three/examples/jsm/tsl/display/radialBlur.js';

// 1. Render scene pass
const scenePass = pass( scene, camera );

// 2. Apply radial zoom blur expanding from screen center
const blurredPass = radialBlur( scenePass );

// const renderPipeline = new THREE.RenderPipeline();
renderPipeline.outputNode = blurredPass;
```

## Output Color Transform

By default, **`RenderPipeline`** automatically applies tone mapping and color space transformation to `renderPipeline.outputNode` as the final step before presenting pixels to the screen framebuffer `outputColorTransform = true`.

However, in advanced post-processing setups, applying color transformation at the very end can be too late. Certain screen-space effects—such as **FXAA** (Fast Approximate Anti-Aliasing) or stylization filters—expect **sRGB** (display-referred) input rather than linear HDR values.

For such scenarios, set **`renderPipeline.outputColorTransform = false`** and use **`renderOutput()`** to explicitly apply tone mapping and color space conversion at the exact desired position in your effect chain.

### Automatic vs. Manual Color Transformation

| Output Color Transform | Description |
| :--- | :--- |
| `true` (Default) | `RenderPipeline` automatically wraps the final `outputNode` with `renderOutput( outputNode, toneMapping, outputColorSpace )` at the end of the pipeline. Ideal for standard rendering pipelines and linear-space post-processing effects (such as Bloom, Depth of Field, or Motion Blur). |
| `false` (Manual) | Disables automatic end-of-pipeline conversion. You must manually insert `renderOutput()` in the effect chain before any passes that require sRGB input (such as FXAA). |

<code name="outputColorTransform" default="true">Output Color Transform</code>

::: api renderPipeline.outputColorTransform : boolean - Controls whether default tone mapping and color space transformation are automatically applied to the pipeline's output node. Defaults to `true`. :::

::: api renderOutput( colorNode, toneMapping?, outputColorSpace? ) : RenderOutputNode - Applies tone mapping and color space transformation to a color node.
- **colorNode**: `Node` - The color or pass node to transform.
- **toneMapping**: `number` - (Optional) Tone mapping technique to apply. Defaults to the renderer's active tone mapping.
- **outputColorSpace**: `string` - (Optional) Target color space. Defaults to the renderer's active output color space (typically `SRGBColorSpace`).
:::

```js
import { pass, renderOutput } from 'three/tsl';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';

// 1. Disable automatic output color transform at the end of the pipeline
renderPipeline.outputColorTransform = false;

// 2. Render the scene pass
const scenePass = pass( scene, camera );

// 3. Manually convert from linear HDR to output color space (sRGB) with tone mapping
const outputPass = renderOutput( scenePass );

// 4. Compute FXAA in sRGB color space
const fxaaPass = fxaa( outputPass );

// 5. Assign to the pipeline output
renderPipeline.outputNode = fxaaPass;
```

```tsl outputColorTransform
import 'scenes/shaderball';
import { pass, renderOutput } from 'three/tsl';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';

// 1. Disable default automatic output color transformation
renderPipeline.outputColorTransform = false;

// 2. Create the 3D scene pass
const scenePass = pass( scene, camera );

// 3. Manually apply tone mapping and color space transformation (Linear -> sRGB)
const outputPass = renderOutput( scenePass );

// 4. Apply FXAA after color transformation (FXAA requires sRGB input)
const fxaaPass = fxaa( outputPass );

// 5. Output the anti-aliased image
renderPipeline.outputNode = fxaaPass;
```


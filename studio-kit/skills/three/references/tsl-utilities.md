# TSL: RTT, timer, oscillators, rotate and UV utilities

<!-- studio-kit: source docs/llms-full.txt lines 5226-5551 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes. Imports of `three/addons/…` were rewritten to `three/examples/jsm/…`.

<!-- studio-kit: added studio notes -->

## Utilities

## RTT

**RTT** (Render-to-Texture) allows any TSL node expression or fragment graph to be rendered into an offscreen texture using an internal `RenderTarget` and full-screen `QuadMesh`.

The resulting `RTTNode` extends `TextureNode`, enabling the baked output to be sampled across materials, passed into multi-tap image filters (e.g. blurs, blooms, Sobel filters), downscaled for performance, or cached for static procedural generation.

<code name="proceduralTexture" default="true">Procedural Texture</code>

### Functions

::: api rtt( node, width?, height?, options? ) : RTTNode - Renders a TSL node into an internal render target texture.
- **node**: `Node` - The TSL node expression to render into a texture.
- **width**: `int` - (Optional) Fixed width in pixels. If `null`, the render target automatically resizes with the renderer. Defaults to `null`.
- **height**: `int` - (Optional) Fixed height in pixels. If `null`, the render target automatically resizes with the renderer. Defaults to `null`.
- **options**: `Object` - (Optional) Configuration options for the internal render target.
- **options.type**: `number` - (Optional) Texture data type (e.g. `HalfFloatType`, `UnsignedByteType`). Defaults to `HalfFloatType`.
- **options.autoUpdate**: `boolean` - (Optional) Whether the texture should automatically update on each render. Defaults to `true`.
- **options.resolutionScale**: `float` - (Optional) Resolution scaling factor relative to the drawing buffer size. Defaults to `1`.
- **options.wrapS**: `number` - (Optional) Horizontal wrapping mode (e.g. `RepeatWrapping`, `ClampToEdgeWrapping`).
- **options.wrapT**: `number` - (Optional) Vertical wrapping mode.
- **options.minFilter**: `number` - (Optional) Texture minification filter.
- **options.magFilter**: `number` - (Optional) Texture magnification filter.
- **options.generateMipmaps**: `boolean` - (Optional) Whether to generate mipmaps for the texture.
- **options.depthBuffer**: `boolean` - (Optional) Whether to allocate a depth buffer. Defaults to `true`.
:::

::: api convertToTexture( node, width?, height?, options? ) : TextureNode | RTTNode - Ensures a node is converted to a sampleable texture node.
- **node**: `Node` - The node to convert. If already a `TextureNode`, it is returned directly; if a `PassNode`, its texture node is extracted; otherwise, an `rtt()` node is created.
- **width**: `int` - (Optional) Fixed width in pixels. Defaults to `null`.
- **height**: `int` - (Optional) Fixed height in pixels. Defaults to `null`.
- **options**: `Object` - (Optional) Configuration options forwarded to `rtt()`.
:::

### Why RTT?

Evaluating heavy procedural math or noise functions directly inside a surface fragment shader means the GPU recalculates the entire equation for every single pixel on screen. **RTT turns any node graph into a reusable GPU texture**, unlocking significant rendering and performance advantages:

- **Compute Caching**: Complex procedural formulas, fractal noise, or math patterns are evaluated **once** onto a 2D texture, converting millions of per-pixel GPU calculations into lightweight texture lookups.

- **Multi-Tap Image Processing**: Spatial effects—such as **Gaussian Blur**, **Bloom**, **Sobel edge detection**, and screen distortions—require sampling neighboring texels at offset UVs. RTT allows any node expression to be sampled with discrete convolution kernels.

- **Static & On-Demand Baking**: Setting `autoUpdate = false` allows procedural textures to be rendered once at startup, yielding zero ongoing per-frame shader evaluation overhead.

- **Resolution Decoupling**: Costly effects and intermediate passes can be rendered at fractional resolutions (via `setResolutionScale( 0.5 )` or fixed dimensions) to significantly reduce GPU memory bandwidth and fill-rate demands.

```tsl proceduralTexture
import 'scenes/shaderball';
import * as THREE from 'three';
import { rtt, uv, time, color, sin, cos, checker } from 'three/tsl';

// 1. Create an animated procedural pattern node
const scaledUV = uv().mul( 10.0 );
const wave = sin( scaledUV.x.add( time.mul( 2.0 ) ) ).mul( cos( scaledUV.y.add( time.mul( 1.5 ) ) ) );
const pattern = checker( scaledUV ).mix( color( 0x0a192f ), color( 0x00ffcc ) ).add( wave.mul( 0.25 ) );

// 2. Render the procedural node to an offscreen texture (RTT)
const proceduralRTT = rtt( pattern, 512, 512, {
	wrapS: THREE.RepeatWrapping,
	wrapT: THREE.RepeatWrapping
} );

// 3. Sample the baked RTT texture across the model's material
model.material.colorNode = proceduralRTT.sample( uv().mul( 2.0 ) );
model.material.roughnessNode = proceduralRTT.r.mul( 0.6 ).add( 0.2 );
model.material.metalness = 0.8;
```

## Timer

Timer nodes allow accessing the elapsed time and the delta time of the current frame in seconds. These nodes are useful for driving procedural animations, physics simulations in compute shaders, and dynamic visual effects.

<code name="timeExample" default="true">Time</code>

::: api time : float - Represents the elapsed time in seconds. :::

::: api deltaTime : float - Represents the delta time in seconds. :::

```tsl timeExample
import 'scenes/shaderball';
import { positionLocal, time, color } from 'three/tsl';

// Continuous pulsing wave driven by elapsed time
const wave = positionLocal.y.mul( 4.0 ).add( time.mul( 2.0 ) ).sin().mul( 0.5 ).add( 0.5 );

// Interpolate colors based on wave intensity
const baseColor = color( 0x050c1a );
const glowColor = color( 0x00f0ff );

model.material.colorNode = wave.mix( baseColor, glowColor );
model.material.roughness = 0.25;
model.material.metalness = 0.75;
```

## Oscillator

The oscillator functions generate periodic waveforms in the range `[0, 1]` based on a timer node (which defaults to `time`). They are useful for creating cycles, fading transitions, flashing effects, and driving procedural math animations.

<code name="oscillatorExample" default="true">Oscilloscope Waves</code>

::: api oscSine( timer? ) : float - Generates a sine wave oscillation based on a timer (defaults to `time`). :::

::: api oscSquare( timer? ) : float - Generates a square wave oscillation based on a timer (defaults to `time`). :::

::: api oscTriangle( timer? ) : float - Generates a triangle wave oscillation based on a timer (defaults to `time`). :::

::: api oscSawtooth( timer? ) : float - Generates a sawtooth wave oscillation based on a timer (defaults to `time`). :::

```tsl oscillatorExample
import 'scenes/empty';
import { screenUV, color, float, time, smoothstep, min, max, oscSine, oscSquare, oscTriangle, oscSawtooth } from 'three/tsl';

const x = screenUV.x;
const y = screenUV.y;
const speed = time.mul( 0.5 );

// Helper function to draw a continuous wave line in its track
const drawWave = ( waveFunc, offset ) => {

	// Sample the wave at x - dx and x + dx to connect vertical jumps
	const dx = float( 0.0015 );
	const tLeft = x.sub( dx ).mul( 8.0 ).sub( speed );
	const tRight = x.add( dx ).mul( 8.0 ).sub( speed );

	const valLeft = waveFunc( tLeft );
	const valRight = waveFunc( tRight );

	const valMin = min( valLeft, valRight );
	const valMax = max( valLeft, valRight );

	// Scale wave range [0, 1] to track height (0.16) and apply vertical offset
	const targetMin = valMin.mul( 0.16 ).add( offset ).sub( 0.003 );
	const targetMax = valMax.mul( 0.16 ).add( offset ).add( 0.003 );

	// Draw a smooth line between targetMin and targetMax
	const d1 = y.sub( targetMin );
	const d2 = targetMax.sub( y );

	return smoothstep( 0.0, 0.002, d1 ).mul( smoothstep( 0.0, 0.002, d2 ) );

};

// 1. Color-code each wave in its respective vertical track (each 0.25 high)
const color0 = color( 0x00ffcc ).mul( drawWave( oscSine, 0.045 ) ); // Track 0: Sine (bottom)
const color1 = color( 0xffaa00 ).mul( drawWave( oscSquare, 0.295 ) ); // Track 1: Square
const color2 = color( 0xff00bb ).mul( drawWave( oscTriangle, 0.545 ) ); // Track 2: Triangle
const color3 = color( 0x00aaff ).mul( drawWave( oscSawtooth, 0.795 ) ); // Track 3: Sawtooth (top)

// Combine wave colors
const wavesColor = color0.add( color1 ).add( color2 ).add( color3 );

// Dark screen background
const bg = color( 0x050508 );

// Assign oscilloscope to renderPipeline
renderPipeline.outputNode = bg.add( wavesColor );
```

## Rotate

Rotation functions allow you to rotate 2D coordinates or 3D positions/vectors. This is essential for spinning instances in particle systems, rotating UV coordinates for animated textures, or orienting meshes.

<code name="teapotEmitter" default="true">Teapot Emitter</code>

::: api rotate( position, rotation, order? ) : Node - Applies a rotation to the given position or vector node.
- **position**: `vec2 | vec3` - The 2D or 3D vector to rotate.
- **rotation**: `float | vec3` - For 2D positions, a single float angle (in radians). For 3D positions, a Euler rotation vector containing rotation angles for the X, Y, and Z axes.
- **order**: `string` - (Optional) The Euler rotation order (e.g. `'XYZ'`, `'YZX'`, `'ZXY'`, `'XZY'`, `'YXZ'`, `'ZYX'`). Only used for 3D rotation. Defaults to `'XYZ'`.
:::

::: api .rotate( rotation, order? ) : Node - Method chaining helper to rotate the current position or vector node.
- **rotation**: `float | vec3` - Rotation angle in radians for 2D positions, or Euler rotation angles for 3D positions.
- **order**: `string` - (Optional) The Euler rotation order. Only used for 3D rotation. Defaults to `'XYZ'`.
:::

```tsl teapotEmitter
import 'scenes/empty';
import * as THREE from 'three';
import { TeapotGeometry } from 'three/examples/jsm/geometries/TeapotGeometry.js';
import { time, color, vec3, vec4, mix, range, rotate, positionLocal, normalLocal } from 'three/tsl';

// Instantiate the instanced mesh geometry and material
const geometry = new TeapotGeometry( 0.25, 8 );
const material = new THREE.MeshStandardNodeMaterial();
material.roughness = 0.1;
material.metalness = 0.95;

const count = 300;

// Setup randomized properties per instance
const rand = range( vec4( 0.0, 0.4, 0.0, 0.0 ), vec4( 1.0, 0.9, 1.0, 1.0 ) );
const offset = rand.x;
const speed = rand.y;

// Lifetime tracking
const life = time.mul( speed ).add( offset ).fract();

// Fountain mechanics: teapots spout upwards and fall back down (parabolic arc)
const Y = life.mul( 6.0 ).sub( life.pow( 2.0 ).mul( 6.0 ) );
const horizontalSpread = life.mul( 3.0 );
const angle = offset.mul( Math.PI * 2.0 );
const X = angle.cos().mul( horizontalSpread );
const Z = angle.sin().mul( horizontalSpread );
const instancePosition = vec3( X, Y, Z );

// 3D rotation angles over time for each instance
const rotX = offset.mul( 10.0 ).add( time.mul( 1.8 ) );
const rotY = offset.mul( 20.0 ).add( time.mul( 2.5 ) );
const rotZ = offset.mul( 30.0 ).add( time.mul( 1.2 ) );
const instanceRotation = vec3( rotX, rotY, rotZ );

// Apply local rotation to positions and normals so shading remains correct
const rotatedPosition = rotate( positionLocal, instanceRotation );
const rotatedNormal = rotate( normalLocal, instanceRotation );

// Translate the rotated local vertices to the instanced fountain positions
material.positionNode = rotatedPosition.add( instancePosition );
material.normalNode = rotatedNormal;

// Shifting rainbow colors over instance index
material.colorNode = mix( color( 0x00aaff ), color( 0xff00bb ), offset );

const instancedMesh = new THREE.Mesh( geometry, material );
instancedMesh.count = count;
instancedMesh.castShadow = true;
instancedMesh.receiveShadow = true;
instancedMesh.frustumCulled = false;
scene.add( instancedMesh );

// Add a SpotLight to illuminate the teapot fountain and cast shadows
const spotLight = new THREE.SpotLight( 0xffffff, 1000.0, 25.0 );
spotLight.angle = Math.PI / 3.0;
spotLight.penumbra = 0.8;
spotLight.position.set( - 4, 5, 4 );
spotLight.castShadow = true;
scene.add( spotLight );

// Set camera perspective further back to capture the whole area and shadows
camera.position.set( 0, 3.0, 8.0 );
```

## UV

TSL provides dedicated utility functions for transforming 2D UV texture coordinates, such as rotating around pivot centers and applying spherical lens distortion.

<code name="uvExample" default="true">UV Manipulation</code>

::: api rotateUV( uv, rotation, center? ) : vec2 - Rotates the given UV coordinates around a specified 2D center point.
- **uv**: `vec2` - The UV coordinates to rotate.
- **rotation**: `float` - The rotation angle defined in radians.
- **center**: `vec2` - (Optional) The pivot center of rotation. Defaults to `vec2( 0.5, 0.5 )`.
:::

::: api spherizeUV( uv, strength, center? ) : vec2 - Applies a spherical warping (fisheye / lens bulge) effect to the given UV coordinates.
- **uv**: `vec2` - The UV coordinates.
- **strength**: `float` - The strength and direction of the spherical warping effect.
- **center**: `vec2` - (Optional) The center point of the spherical distortion. Defaults to `vec2( 0.5, 0.5 )`.
:::

### Replace Default UV

`replaceDefaultUV()` creates a context that intercepts and overrides default UV coordinates for all textures within a material or node sub-graph.

<code name="replaceDefaultUVExample">Replace Default UV</code>

::: api replaceDefaultUV( callback, node? ) : ContextNode - Replaces the default UV coordinates used in texture lookups across a material or sub-graph.
- **callback**: `Function(Node): Node<vec2> | Node<vec2>` - A callback receiving the texture node and returning the new UV coordinates, or a replacement UV node directly.
- **node**: `Node` - (Optional) Target node to which the context will be applied. Defaults to `null`.
:::

### Example

```js
import { rotateUV, replaceDefaultUV, materialColor, uv, time, vec2 } from 'three/tsl';

// 1. Assign standard texture map
material.map = myTexture;

// 2. Override default UV coordinates for materialColor
material.colorNode = replaceDefaultUV( rotateUV( uv(), time, vec2( 0.5 ) ), materialColor );
```

```tsl replaceDefaultUVExample
import 'scenes/plane';
import * as THREE from 'three';
import { uv, time, rotateUV, replaceDefaultUV, materialColor, vec2 } from 'three/tsl';

// Load texture map
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// 1. Assign texture map to the plane material
plane.material.map = map;

// 2. Continuous rotation angle
const angle = time.mul( 0.5 );

// 3. Override default UVs for materialColor
plane.material.colorNode = replaceDefaultUV( rotateUV( uv().mul( 2.0 ), angle, vec2( 0.5 ) ), materialColor );
```

```tsl uvExample
import 'scenes/plane';
import * as THREE from 'three';
import { uv, time, texture, rotateUV, spherizeUV, vec2 } from 'three/tsl';

// Load texture map
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// 1. Continuous rotation angle in radians
const angle = time.mul( 0.5 );

// 2. Dynamic pulsating spherical warp strength
const strength = time.mul( 2.0 ).sin().mul( 1.2 );

// 3. Rotate UV coordinates and apply spherical lens distortion
const transformedUV = spherizeUV( rotateUV( uv().mul( 2.0 ), angle, vec2( 0.5 ) ), strength, vec2( 0.5 ) );

// 4. Sample texture on the plane material
plane.material.colorNode = texture( map, transformedUV );
```


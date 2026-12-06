# TSL: random, remap, packing and debug

<!-- studio-kit: source docs/llms-full.txt lines 5552-6074 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes. Imports of `three/addons/…` were rewritten to `three/examples/jsm/…`.

<!-- studio-kit: added studio notes -->

## Random

TSL provides utilities for generating pseudo-random values. These are useful for procedural generation, noise, and randomized instanced attributes (e.g., varying speed, size, or color across thousands of particle instances).

<code name="rangeExample" default="true">Instanced Range</code>
<code name="hashExample">Hash Grid</code>
<code name="fireParticles">Realistic Bonfire</code>

::: api range( min, max ) : Node - Generates a range `attribute` of values between min and max. Attribute randomization is useful when you want to randomize values between instances and not between pixels.
- **min**: `Node | number | Vector2 | Vector3 | Vector4 | Color` - The minimum value.
- **max**: `Node | number | Vector2 | Vector3 | Vector4 | Color` - The maximum value.
:::

::: api hash( seed ) : float - Generates a hash value in the range `[ 0, 1 ]` from the given seed.
- **seed**: `Node | float | int | uint` - The input value to generate the hash from.
:::

```tsl rangeExample
import 'scenes/empty';
import * as THREE from 'three';
import { time, color, vec3, range, positionLocal } from 'three/tsl';

// Instantiate 100 spheres using a standard Mesh with .count
const geometry = new THREE.SphereGeometry( 0.15, 16, 16 );
const material = new THREE.MeshStandardNodeMaterial();

const count = 100;

// Randomize positions along the X and Z axes per instance
const randomPosition = range( vec3( - 2.5, 0.0, - 2.5 ), vec3( 2.5, 0.0, 2.5 ) );

// Randomize animation speed and maximum bounce height per instance
const randomSpeed = range( 1.5, 4.0 );
const randomHeight = range( 0.5, 1.8 );

// Animate vertical position dynamically using the instance-specific speed and height (adding 0.15 radius offset to stay above floor)
const posY = time.mul( randomSpeed ).sin().add( 1.0 ).mul( randomHeight ).add( 0.15 );

// Apply position transformation
material.positionNode = positionLocal.add( randomPosition ).add( vec3( 0.0, posY, 0.0 ) );

// Randomize material colors between bright blue and pink per instance
const randomColor = range( color( 0x00aaff ), color( 0xff00bb ) );
material.colorNode = randomColor;

const instancedMesh = new THREE.Mesh( geometry, material );
instancedMesh.count = count;
instancedMesh.frustumCulled = false;
scene.add( instancedMesh );

// Add a light to illuminate the spheres
const dirLight = new THREE.DirectionalLight( 0xffffff, 2.0 );
dirLight.position.set( 5, 10, 5 );
scene.add( dirLight );

camera.position.set( 0, 4.0, 6.0 );
```

```tsl hashExample
import 'scenes/empty';
import { screenUV, floor, hash } from 'three/tsl';

// Divide the screen coordinates into a 16x16 grid of cells
const gridCoords = floor( screenUV.mul( 16.0 ) );

// Hash each cell's 2D coordinate to generate a pseudo-random value [0, 1] per cell
const randomVal = hash( gridCoords );

// Output the random value as a grayscale color
renderPipeline.outputNode = randomVal;
```

```tsl fireParticles
import 'scenes/empty';
import * as THREE from 'three';
import { range, time, uv, color, float, vec3, mix, smoothstep, mx_noise_float, vec4, spherizeUV, vec2, hash, instanceIndex } from 'three/tsl';
import { curlNoise } from 'three/examples/jsm/tsl/math/curlNoise.js';

// Particle count parameters grouped at the top of the code
const fireCount = 400;
const smokeCount = 700;
const sparkCount = 300;

// Global simulation speed multiplier constant
const simSpeed = 0.9;
const speedTime = time.mul( simSpeed );

// Fire Particle Emitter (Flame Core)
// Slower fire speed range
const fireRand = range( vec4( 0.0, 0.22, 0.0, 0.0 ), vec4( 1.0, 0.7, 1.0, 1.0 ) );
const fireOffset = fireRand.x;
const fireSpeed = fireRand.y;

// Map Z and W components of range() to a circular disk base of radius 0.35
const fireRadiusBase = fireRand.z.mul( 0.35 );
const fireAngleBase = fireRand.w.mul( Math.PI * 2.0 );
const fireBaseX = fireAngleBase.cos().mul( fireRadiusBase );
const fireBaseZ = fireAngleBase.sin().mul( fireRadiusBase );

const fireScale = range( 0.22, 0.42 );
const fireLife = speedTime.mul( fireSpeed ).add( fireOffset ).fract();

// Calculate fire position: starts narrow at base, then expands/funnels outwards as it rises and dissipates (upward cone)
const fireSpread = fireLife.mix( float( 0.5 ), float( 1.7 ), fireLife ); // starts narrow, expands outwards widely
const fireCurrentAngle = fireOffset.mul( Math.PI * 2.0 ).add( fireLife.mul( 1.5 ) );

// Add randomized dispersion offsets that grow with life to scatter particles as they rise
const fireScatterX = hash( instanceIndex.add( 11.0 ) ).sub( 0.5 ).mul( 0.8 ).mul( fireLife.pow( 1.5 ) );
const fireScatterZ = hash( instanceIndex.add( 22.0 ) ).sub( 0.5 ).mul( 0.8 ).mul( fireLife.pow( 1.5 ) );

const fireX = fireBaseX.mul( fireSpread ).add( fireScatterX ).add( fireCurrentAngle.cos().mul( 0.08 ).mul( fireLife ) );
const fireZ = fireBaseZ.mul( fireSpread ).add( fireScatterZ ).add( fireCurrentAngle.sin().mul( 0.08 ).mul( fireLife ) );
const fireY = range( 1.0, 1.5 ).mul( fireLife ); // lower upward rising height
const firePos = vec3( fireX, fireY, fireZ );

// Perturb UV coordinates with 3D noise for organic, fluid-like shapes
const fireNoiseInput = vec3( uv().x.mul( 2.5 ), uv().y.mul( 2.5 ).sub( fireLife.mul( 2.0 ) ), fireOffset.mul( 10.0 ) );
const fireNoiseOffset = mx_noise_float( fireNoiseInput ).mul( 0.15 );
const fireDist = uv().sub( 0.5 ).add( fireNoiseOffset ).length();
const fireShape = smoothstep( 0.5, 0.0, fireDist );
const firePuff = fireShape.clamp();

// Fire material setup using SpriteNodeMaterial
const fireMaterial = new THREE.SpriteNodeMaterial();
fireMaterial.positionNode = firePos;

// Grow quickly from the base, fade out slowly at the top
const fireScaleEnvelope = smoothstep( float( 0.0 ), float( 0.1 ), fireLife ).mul( fireLife.oneMinus().pow( 0.5 ) );
fireMaterial.scaleNode = fireScale.mul( fireScaleEnvelope );

fireMaterial.colorNode = mix( color( 0xffaa00 ), color( 0xff3b00 ), fireLife ); // gold to hot red-orange
fireMaterial.opacityNode = firePuff.mul( fireLife.oneMinus().pow( 4.0 ) ).mul( .5 ); // smoother fade out
fireMaterial.transparent = true;
fireMaterial.depthWrite = false;
fireMaterial.blending = THREE.AdditiveBlending;

const fireParticles = new THREE.Sprite( fireMaterial );
fireParticles.count = fireCount;
fireParticles.renderOrder = 2;
fireParticles.frustumCulled = false;
scene.add( fireParticles );

// Smoke Particle Emitter (Rising Ash)
// Slower smoke speed range
const smokeRand = range( vec4( 0.0, 0.12, 0.0, 0.0 ), vec4( 1.0, 0.26, 1.0, 1.0 ) );
const smokeOffset = smokeRand.x;
const smokeSpeed = smokeRand.y;

// Map Z and W to match the circular base area
const smokeRadiusBase = smokeRand.z.mul( 0.35 );
const smokeAngleBase = smokeRand.w.mul( Math.PI * 2.0 );
const smokeBaseX = smokeAngleBase.cos().mul( smokeRadiusBase );
const smokeBaseZ = smokeAngleBase.sin().mul( smokeRadiusBase );

const smokeScale = range( 0.35, 0.8 );
const smokeLife = speedTime.mul( smokeSpeed ).add( smokeOffset ).fract();

// Calculate smoke position: rises twisting upward, dispersing/expanding outwards as it rises
const smokeCurrentAngle = smokeOffset.mul( Math.PI * 2.0 );
const smokeSpread = smokeLife.mix( float( 0.4 ), float( 2.8 ), smokeLife ); // wider upward expansion

// Add randomized dispersion offsets that grow with life to scatter particles as they rise
const smokeScatterX = hash( instanceIndex.add( 33.0 ) ).sub( 0.5 ).mul( 1.5 ).mul( smokeLife.pow( 1.5 ) );
const smokeScatterZ = hash( instanceIndex.add( 44.0 ) ).sub( 0.5 ).mul( 1.5 ).mul( smokeLife.pow( 1.5 ) );

const smokeX = smokeBaseX.mul( smokeSpread ).add( smokeScatterX ).add( smokeCurrentAngle.cos().mul( 0.3 ).mul( smokeSpread ) );
const smokeZ = smokeBaseZ.mul( smokeSpread ).add( smokeScatterZ ).add( smokeCurrentAngle.sin().mul( 0.3 ).mul( smokeSpread ) );
const smokeY = mix( range( 0.0, 0.1 ), range( 2.4, 4.8 ), smokeLife ); // starts right at the floor level
const smokePos = vec3( smokeX, smokeY, smokeZ );

// Deform smoke shape with 3D noise for wispy, textured smoke clouds (perturbed UV method)
const smokeUv = spherizeUV( uv(), 4.0 ).mul( 0.95 ).add( 0.025 );
const smokeNoiseInput = vec3( smokeUv.x.mul( 3.0 ), smokeUv.y.mul( 3.0 ).sub( smokeLife.mul( 1.8 ) ), smokeOffset.mul( 20.0 ) );
const smokeNoiseOffset = mx_noise_float( smokeNoiseInput ).mul( 0.18 );
const smokeDist = smokeUv.sub( 0.5 ).add( smokeNoiseOffset ).length();
const smokeShape = smoothstep( 0.5, 0.15, smokeDist );
const smokePuff = smokeShape.clamp();

const smokeMaterial = new THREE.SpriteNodeMaterial();
smokeMaterial.positionNode = smokePos;

// Smoke starts large and expands to 1.85x as it rises
const smokeScaleEnvelope = smokeLife.mix( float( 0.85 ), float( 1.85 ), smokeLife ).mul( smokeLife.oneMinus().pow( 0.5 ) );
smokeMaterial.scaleNode = smokeScale.mul( smokeScaleEnvelope );

// Volumetric Light Simulation with Falloff over distance/lifetime:
// - As the particle rises (higher smokeLife), the orange fire light strength fades to 0
const fireLightStrength = smoothstep( float( 0.8 ), float( 0.0 ), smokeLife );
const lightFromFlame = smoothstep( 1.0, 0.0, uv().y ).mul( fireLightStrength );
const lightFromAmbient = uv().y;
const smokeBaseColor = mix( color( 0x111111 ), color( 0xff5500 ).mul( 0.45 ), lightFromFlame );
const smokeLitColor = mix( smokeBaseColor, color( 0x2c3540 ).mul( 0.3 ), lightFromAmbient );

smokeMaterial.colorNode = smokeLitColor;

// Smoke starts gently with a fade-in at the bottom
const smokeFadeIn = smoothstep( float( 0.0 ), float( 0.25 ), smokeLife );
smokeMaterial.opacityNode = smokePuff.mul( smokeLife.oneMinus() ).mul( 0.32 ).mul( smokeFadeIn ); // semi-transparent
smokeMaterial.transparent = true;
smokeMaterial.depthWrite = false;
smokeMaterial.blending = THREE.NormalBlending;

const smokeParticles = new THREE.Sprite( smokeMaterial );
smokeParticles.count = smokeCount;
smokeParticles.renderOrder = 1;
smokeParticles.frustumCulled = false;
scene.add( smokeParticles );

// Spark Particle Emitter (Tiny Embers)
// Extra slow spark range (speed: 0.1 to 0.22, heightY: 0.6 to 1.2 spawning)
const sparkRand = range( vec4( 0.0, 0.10, 0.0, 0.0 ), vec4( 1.0, 0.22, 1.0, 1.0 ) );
const sparkOffset = sparkRand.x;
const sparkSpeed = sparkRand.y;

// Map Z and W components to a wider circular base of radius 0.65 to disperse them
const sparkRadiusBase = sparkRand.z.mul( 0.65 );
const sparkAngleBase = sparkRand.w.mul( Math.PI * 2.0 );
const sparkBaseX = sparkAngleBase.cos().mul( sparkRadiusBase );
const sparkBaseZ = sparkAngleBase.sin().mul( sparkRadiusBase );

const sparkScale = range( 0.01, 0.06 );
const sparkLife = speedTime.mul( sparkSpeed ).add( sparkOffset ).fract();

// Spark starts right at ground level (together with the fire) and rises to a higher altitude
const sparkY = mix( range( 0.0, 0.2 ), range( 2.2, 3.8 ), sparkLife );

// Sparks spawn in a narrower circle at the base and spread out significantly as they rise
const sparkSpread = sparkLife.mix( float( 0.35 ), float( 2.5 ), sparkLife );
const sparkBasePos = vec3( sparkBaseX.mul( sparkSpread ), sparkY, sparkBaseZ.mul( sparkSpread ) );

// Add static random dispersion offsets that grow with life to scatter sparks as they rise
const sparkScatterX = hash( instanceIndex.add( 88.0 ) ).sub( 0.5 ).mul( 1.5 ).mul( sparkLife.pow( 1.2 ) );
const sparkScatterZ = hash( instanceIndex.add( 99.0 ) ).sub( 0.5 ).mul( 1.5 ).mul( sparkLife.pow( 1.2 ) );

// Apply curlNoise displacement dynamically over time for fluid-like vortex sway (stronger multiplier for dispersion)
const sparkNoiseCoord = vec3(
	sparkOffset.mul( 5.0 ),
	sparkLife.mul( 0.6 ), // slow vertical progression along noise field
	speedTime.mul( 0.15 ) // slow field animation
);
const sparkNoiseOffset = curlNoise( sparkNoiseCoord ).mul( 0.35 ).mul( sparkLife.pow( 1.0 ) );
const sparkPos = sparkBasePos.add( vec3( sparkScatterX, float( 0.0 ), sparkScatterZ ) ).add( sparkNoiseOffset );

// pointed sparks: stretch UVs horizontally to compress spark into thin vertically elongated dashes
const sparkUv = uv().sub( vec2( 0.5, 0.5 ) ).mul( vec2( 3.5, 1.0 ) ).add( vec2( 0.5, 0.5 ) );

// High-fidelity circular glow using stretched UVs: yields sharp vertical needle streaks
const sparkDist = sparkUv.sub( 0.5 ).length();
const sparkGlow = sparkDist.mul( 2.0 ).oneMinus().clamp().pow( 3.0 );

// Varied intensities based on instance index to simulate different temperatures
const sparkIntensity = hash( instanceIndex.add( 77.0 ) ).mul( 5.0 ).add( 2.0 ); // 2.0 to 7.0

const sparkMaterial = new THREE.SpriteNodeMaterial();
sparkMaterial.positionNode = sparkPos;
sparkMaterial.scaleNode = sparkScale.mul( sparkLife.oneMinus().pow( 0.5 ) ); // shrink slowly
sparkMaterial.colorNode = color( 0xffaa00 ).mul( sparkIntensity ); // glowing gold with varied brightness

// Sparks fade in smoothly at the start of their lifetime
const sparkFadeIn = smoothstep( float( 0.0 ), float( 0.6 ), sparkLife );
sparkMaterial.opacityNode = sparkGlow.mul( sparkLife.oneMinus() ).mul( sparkFadeIn );
sparkMaterial.transparent = true;
sparkMaterial.depthWrite = false;
sparkMaterial.blending = THREE.AdditiveBlending;

const sparkParticles = new THREE.Sprite( sparkMaterial );
sparkParticles.count = sparkCount;
sparkParticles.renderOrder = 3;
sparkParticles.frustumCulled = false;
scene.add( sparkParticles );

// Point Light (Flickering Fire Glow)
const fireLight = new THREE.PointLight();
fireLight.distance = 6.0;
fireLight.position.set( 0, 0.8, 0 );

// Flicker intensity calculated purely via TSL using noise over time (ranges between 10.0 and 14.0)
const lightFlicker = mx_noise_float( vec3( speedTime.mul( 15.0 ), float( 0.0 ), float( 0.0 ) ) ).add( 1.0 ).mul( 0.5 );
const lightIntensity = mix( float( 10.0 ), float( 14.0 ), lightFlicker );

fireLight.colorNode = color( 0xff5500 ).mul( lightIntensity );
scene.add( fireLight );

// Adjust camera angle for a better view
camera.position.set( - 4, 0.4, - 1 );
```

## Remap

Remapping functions are used to convert values from an input range to a custom output range. This is incredibly useful for normalizing arbitrary data ranges (e.g. noise values, coordinates, or angles) into suitable inputs for color mixing, opacity envelopes, or procedural sizing factors.

<code name="remapExample" default="true">Remap Visualizer</code>

::: api remap( node, inLow, inHigh, outLow?, outHigh? ) : Node - Remaps a value from one range to another.
- **node**: `Node` - The input value to remap.
- **inLow**: `Node | float` - The lower bound of the input range.
- **inHigh**: `Node | float` - The upper bound of the input range.
- **outLow**: `Node | float` - The lower bound of the target output range. Defaults to `float( 0 )`.
- **outHigh**: `Node | float` - The upper bound of the target output range. Defaults to `float( 1 )`.
:::

::: api remapClamp( node, inLow, inHigh, outLow?, outHigh? ) : Node - Remaps a value from one range to another, with clamping.
- **node**: `Node` - The input value to remap.
- **inLow**: `Node | float` - The lower bound of the input range.
- **inHigh**: `Node | float` - The upper bound of the input range.
- **outLow**: `Node | float` - The lower bound of the target output range. Defaults to `float( 0 )`.
- **outHigh**: `Node | float` - The upper bound of the target output range. Defaults to `float( 1 )`.
:::

```tsl remapExample
import 'scenes/empty';
import { screenUV, color, float, mix, smoothstep, remap, remapClamp } from 'three/tsl';

// This example compares remapping methods across three horizontal bands:
// - Top: Original gradient (x coordinate from 0.0 to 1.0).
// - Middle: Unclamped remap. The gradient naturally extrapolates outside the input range.
// - Bottom: Clamped remap. The gradient cleanly clamps at the input boundaries.

// Define the remapping input range boundaries [0.2, 0.8]
const inLow = float( 0.2 );
const inHigh = float( 0.8 );

// Base gradient colors matching the theme: dark grey to accent blue
const colorStart = color( 0x222222 );
const colorEnd = color( 0x00aaff );

// Track 1: Original gradient (top 1/3)
const valOriginal = screenUV.x;
const colorOriginal = mix( colorStart, colorEnd, valOriginal );

// Track 2: Unclamped remap (middle 1/3)
const valRemap = remap( screenUV.x, inLow, inHigh, float( 0.0 ), float( 1.0 ) );
// Underflow and overflow naturally extrapolate outside [0.0, 1.0] range
const colorRemap = mix( colorStart, colorEnd, valRemap );

// Track 3: Clamped remap (bottom 1/3)
const valRemapClamp = remapClamp( screenUV.x, inLow, inHigh, float( 0.0 ), float( 1.0 ) );
// Underflow is clamped to 0.0 (colorStart), and overflow is clamped to 1.0 (colorEnd)
const colorRemapClamp = mix( colorStart, colorEnd, valRemapClamp );

// Segment the screen vertically into the three tracks (Original on top, Clamped at the bottom)
// Due to screen Y-coordinate mapping, Y < 0.33 is the top track, and Y >= 0.66 is the bottom track
const screenColor = screenUV.y.lessThan( 0.33 ).select(
	colorOriginal,
	screenUV.y.lessThan( 0.66 ).select( colorRemap, colorRemapClamp )
);

// Draw black horizontal dividers between the tracks
const divider1 = smoothstep( 0.0, 0.004, screenUV.y.sub( 0.33 ).abs() ).oneMinus();
const divider2 = smoothstep( 0.0, 0.004, screenUV.y.sub( 0.66 ).abs() ).oneMinus();
const dividers = divider1.add( divider2 );

// Composite dividers on top of the tracks
const finalColor = mix( screenColor, color( 0x000000 ), dividers );

renderPipeline.outputNode = finalColor;
```

## Packing

Packing and unpacking functions compress mathematical vectors, normals, and floating-point values into compact data formats and color spaces.

In modern rendering and deferred pipelines (MRT), packing reduces memory bandwidth and render target attachment count by packing high-dimensional data (such as normals and roughness) into standard 8-bit or 16-bit textures.

<code name="packingMRTExample" default="true">Cel-Shading Outline</code>

### Normal Vector Packing

::: api packNormalToRGB( node ) : vec3 - Packs a normalized 3D direction vector (in `[-1, 1]`) into an RGB color (in `[0, 1]`).
- **node**: `vec3` - The 3D normal or direction vector to pack.
:::

::: api unpackRGBToNormal( node ) : vec3 - Unpacks an RGB color (in `[0, 1]`) back into a normalized 3D direction vector (in `[-1, 1]`).
- **node**: `vec3` - The RGB color to unpack.
:::

::: api unpackNormal( xy ) : vec3 - Reconstructs a full 3D normal vector from 2D XY coordinates by projecting onto a hemisphere.
- **xy**: `vec2` - The X and Y coordinates in the `[-1, 1]` range.
:::

### Float & Vector Bit-Packing

::: api packSnorm2x16( value ) : uint - Packs two signed normalized floats into a single 32-bit unsigned integer. :::

::: api unpackSnorm2x16( value ) : vec2 - Unpacks a 32-bit unsigned integer into two signed normalized floats. :::

::: api packUnorm2x16( value ) : uint - Packs two unsigned normalized floats into a single 32-bit unsigned integer. :::

::: api unpackUnorm2x16( value ) : vec2 - Unpacks a 32-bit unsigned integer into two unsigned normalized floats. :::

::: api packHalf2x16( value ) : uint - Packs two 16-bit half-precision floats into a single 32-bit unsigned integer. :::

::: api unpackHalf2x16( value ) : vec2 - Unpacks a 32-bit unsigned integer into two 16-bit half-precision floats. :::

::: api packSnorm4x8( value ) : uint - Packs four signed 8-bit normalized floats into a 32-bit unsigned integer. :::

::: api unpackSnorm4x8( value ) : vec4 - Unpacks a 32-bit unsigned integer into four signed 8-bit normalized floats. :::

::: api packUnorm4x8( value ) : uint - Packs four unsigned 8-bit normalized floats into a 32-bit unsigned integer. :::

::: api unpackUnorm4x8( value ) : vec4 - Unpacks a 32-bit unsigned integer into four unsigned 8-bit normalized floats. :::

```tsl packingMRTExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { pass, mrt, output, normalView, packNormalToRGB, unpackRGBToNormal, screenUV, viewportSize, texture, color, vec2, vec4, float, max, abs, dot } from 'three/tsl';

// 1. Create a render pass that writes packed normals into an MRT G-Buffer
const scenePass = pass( scene, camera );

// Set the normal attachment texture type to 8-bit per channel (UnsignedByteType)
const normalTex = scenePass.getTexture( 'normal' );
normalTex.type = THREE.UnsignedByteType;

scenePass.setMRT( mrt( {
	output: output,
	normal: vec4( packNormalToRGB( normalView ), float( 1.0 ) )
} ) );

// 2. Retrieve the color and normal MRT attachments
const colorTexture = scenePass.getTextureNode( 'output' );
const normalTexture = texture( normalTex );

// 3. Sample the packed normal at the 4 cardinal neighboring pixels (Sobel kernel)
const px = vec2( 1.0 ).div( viewportSize ); // one texel size in UV space

const nC = unpackRGBToNormal( normalTexture.sample( screenUV ).rgb );
const nN = unpackRGBToNormal( normalTexture.sample( screenUV.add( vec2( 0, 1 ).mul( px ) ) ).rgb );
const nS = unpackRGBToNormal( normalTexture.sample( screenUV.add( vec2( 0, - 1 ).mul( px ) ) ).rgb );
const nE = unpackRGBToNormal( normalTexture.sample( screenUV.add( vec2( 1, 0 ).mul( px ) ) ).rgb );
const nW = unpackRGBToNormal( normalTexture.sample( screenUV.add( vec2( - 1, 0 ).mul( px ) ) ).rgb );

// 4. Detect normal discontinuities — large differences between neighbors signal edges
const edgeH = abs( dot( nC, nN ).oneMinus() ).add( abs( dot( nC, nS ).oneMinus() ) );
const edgeV = abs( dot( nC, nE ).oneMinus() ).add( abs( dot( nC, nW ).oneMinus() ) );
const edgeStrength = max( edgeH, edgeV ).clamp( 0.0, 1.0 );

// 5. Threshold the edge strength to create clean contour lines
const outlineThreshold = float( 0.15 );
const isEdge = edgeStrength.step( outlineThreshold ).oneMinus();

// 6. Apply cel-shading quantization to the base color inside the model
const brightness = colorTexture.r.add( colorTexture.g ).add( colorTexture.b ).div( 3.0 );
const celSteps = float( 4.0 );
const quantized = brightness.mul( celSteps ).floor().div( celSteps );
const celColor = colorTexture.mul( quantized.div( brightness.add( 0.001 ) ) );

// 7. Composite: draw black outline over cel-shaded color
const outlineColor = color( 0x000000 );
const finalOutput = celColor.mix( outlineColor, isEdge );

renderPipeline.outputNode = finalOutput;
```

## Debug

Debugging shader graphs involves inspecting intermediate mathematical values, checking variable generation, and analyzing compiled backend shader code (WGSL or GLSL).

TSL provides the built-in `debug()` utility for logging compilation state and isolating node expressions during the build process.

<code name="debugExample" default="true">Debug Node</code>

### Functions

::: api debug( node, callback? ) : DebugNode - Creates a debug node that logs the compiled shader code and highlights the current node expression during shader generation.
- **node**: `Node` - The node or expression to debug.
- **callback**: `Function` - (Optional) Custom callback function with signature `( builder, snippet ) => void`. If omitted, prints formatted shader code with surrounding context to the console.
:::

::: api .debug( callback? ) : DebugNode - Chainable method to attach debugging to any existing node or expression.
- **callback**: `Function` - (Optional) Custom callback function with signature `( builder, snippet ) => void`.
:::

### Code Inspection with `debug()`

When `.debug()` or `debug()` is attached to an expression, TSL intercepts shader generation during the build process:

1. It identifies the active shader stage (`vertex`, `fragment`, or `compute`).
2. It prints the generated shader flow lines up to that node in the console.
3. It clearly demarcates the current node's generated code snippet with `/* ... */ <snippet> /* ... */`.

```js
import { uv, sin, time, color } from 'three/tsl';

// Attach .debug() to inspect the generated code for the wave calculation
const wave = sin( uv().x.mul( 10.0 ).add( time ) ).debug();

material.colorNode = color( 0x00ffcc ).mul( wave );
```

#### Custom Callback

You can pass a custom callback to receive the active `NodeBuilder` instance and the generated snippet string:

```js
const node = uv().x.mul( 2.0 ).debug( ( builder, snippet ) => {

	console.log( `Stage: ${ builder.shaderStage }, Snippet: ${ snippet }` );

} );
```

```tsl debugExample
import 'scenes/shaderball';
import { uv, sin, time, color, float } from 'three/tsl';

// 1. Calculate an animated pulse wave
const wave = sin( uv().x.mul( 12.0 ).add( time.mul( 3.0 ) ) ).mul( 0.5 ).add( 0.5 );

// 2. Debug the wave calculation
// debug() or .debug() outputs the generated shader flow and highlights the node in the console below
const debuggedWave = wave.debug();

// 3. Apply color blending driven by the debugged wave
const colorBase = color( 0x050c1a );
const colorHighlight = color( 0x00f0ff );
const finalColor = colorBase.mix( colorHighlight, debuggedWave );

model.material.colorNode = finalColor;
model.material.roughness = float( 0.2 );
model.material.metalness = float( 0.85 );
```


# TSL: raymarching, transpiler, WGSL and GLSL

<!-- studio-kit: source docs/llms-full.txt lines 7169-7705 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes. Imports of `three/addons/…` were rewritten to `three/examples/jsm/…`.

<!-- studio-kit: added studio notes -->

## Extending Syntax

## Raymarching

In real-world applications, TSL enables developers to create entirely new syntaxes and custom abstractions to accommodate different graphics workflows. Rather than being restricted to a fixed shader language, you can construct custom DSLs (Domain-Specific Languages), modular utility functions, or dedicated shading models that align with the architectural needs of your project.

This flexibility allows shader logic to be composed dynamically like JavaScript components, making it possible to design clean APIs for complex math, custom material models, or post-processing pipelines.

### Raymarching as a TSL Extension

The `RaymarchingBox` utility is a practical example of how TSL's core syntax was extended to support a specialized volumetric rendering workflow. It abstracts the local ray calculation relative to a bounding volume (from `-0.5` to `0.5`), computes bounding-box intersections, and runs the step-by-step marching loop inside a custom utility.

By wrapping this complex pipeline, the workflow for creating volumetric materials is simplified into a callback interface where you only define what happens at each sample point along the ray.

<code name="raymarchingExample" default="true">Raymarching Box Example</code>

```tsl raymarchingExample
import 'scenes/empty';
import * as THREE from 'three';
import { Fn, vec4, vec3, time, If, smoothstep, exp, Break, modelWorldMatrixInverse, triNoise3D, pmremTexture, modelWorldMatrix } from 'three/tsl';
import { RaymarchingBox } from 'three/examples/jsm/tsl/utils/Raymarching.js';

// Volumetric cloud density calculator (simplified ellipsoid shape with warping and edge noise erosion)
const getCloudDensity = Fn( ( [ p ] ) => {

	// 1. Warp coordinate space to deform the geometric boundaries organically (Domain Warping)
	const warp = triNoise3D( p, 0.5, time.mul( 0.5 ) );
	const pWarped = p.add( vec3( warp ).sub( 0.5 ).mul( 0.4 ) );

	// 2. Base Ellipsoid Mask (wider than it is tall to look like a flat cumulus cloud)
	const baseMask = smoothstep( 0.48, 0.22, pWarped.mul( vec3( 1, 1.3, 1 ) ).length() );

	// 3. Volumetric details with slow wind drift
	const pNoise = pWarped.add( vec3( time.mul( 0.05 ), 0, time.mul( 0.02 ) ) );
	const noiseVal = triNoise3D( pNoise.mul( 1.2 ), 1.2, time.mul( 0.6 ) );

	// Erode only the edges of the cloud, keeping the center core solid
	const shape = baseMask.sub( noiseVal.mul( baseMask.pow( 2 ).oneMinus().mul( 0.48 ) ) );

	// Soft threshold to get beautiful rounded boundaries with smooth fade-out
	return smoothstep( - 0.02, 0.35, shape );

} );

const raymarchClouds = Fn( () => {

	const steps = 48;

	const finalColor = vec4( 0 );

	// Direct light source (constant direction from top-right-front, matching the reference image)
	const lightDir = vec3( 1, 1.2, 0.8 ).normalize();
	const localLightDir = modelWorldMatrixInverse.mul( vec4( lightDir, 0 ) ).xyz.normalize();

	// Direct light color matching the reference sun light
	const directLightColor = vec3( 0.5, 1.0, 1.4 );

	RaymarchingBox( steps, ( { positionRay, stepSize } ) => {

		const density = getCloudDensity( positionRay );

		If( density.greaterThan( 0.01 ), () => {

			// Shadow ray: sample density offset towards the light source in local space
			const shadowPos = positionRay.add( localLightDir.mul( 0.08 ) );
			const shadowDensity = getCloudDensity( shadowPos );

			// Dual-Lobe Beer's Law for realistic multiple scattering & light penetration
			const shadowVal = shadowDensity.mul( 10 );
			const transmittance = exp( shadowVal.negate() ).mul( 0.5 ).add( exp( shadowVal.mul( 0.1 ).negate() ).mul( 0.65 ) );

			// Calculate local normal based on positionRay relative to cloud center
			const normal = positionRay.normalize();

			// Transform normal to world space so environment directions align correctly with the sky
			const worldNormal = modelWorldMatrix.mul( vec4( normal, 0 ) ).xyz.normalize();

			// Sample ambient light dynamically in the direction of the world normal from the environment map (IBL)
			const ambientLightColor = pmremTexture( scene.environment, worldNormal, 0.9 ).rgb.mul( 1.5 );

			// Combine direct light and ambient sky contribution (offset positionRay.y by 0.5 to keep factors positive)
			const directLight = directLightColor.mul( transmittance );
			const ambientLight = ambientLightColor.mul( positionRay.y.add( 0.5 ) ).mul( density );
			const cloudColor = directLight.add( ambientLight );

			// Front-to-back blending with accumulated color (higher opacity for solid volume appearance)
			const alpha = density.mul( stepSize ).mul( 8 );
			const colSample = cloudColor.mul( alpha );

			finalColor.rgb.addAssign( finalColor.a.oneMinus().mul( colSample ) );
			finalColor.a.addAssign( finalColor.a.oneMinus().mul( alpha ) );

			// Early loop termination if cloud gets opaque
			If( finalColor.a.greaterThanEqual( 0.95 ), () => {

				Break();

			} );

		} );

	} );

	return finalColor;

} );

// Create custom cube geometry
const geometry = new THREE.BoxGeometry( 1, 1, 1 );

// Setup material with raymarched clouds, render the back side, and enable transparency
const material = new THREE.MeshBasicNodeMaterial();
material.colorNode = raymarchClouds();
material.side = THREE.BackSide;
material.transparent = true;

// Create mesh, scale, position, disable frustum culling, and add to empty scene
const mesh = new THREE.Mesh( geometry, material );
mesh.scale.set( 4, 3, 4 );
mesh.position.y = 1.6;
mesh.frustumCulled = false;
scene.add( mesh );
```

## Native

## Transpiler

The Three.js **Transpiler** is an AST-driven shader translation system that converts shader code between different shading languages. It allows developers to automatically translate legacy **GLSL** shaders into modern **TSL** (Three.js Shading Language) or native **WGSL** (WebGPU Shading Language).

<code name="glslTFnExample" default="true">glslTFn (Cross-Backend)</code>
<code name="manualTranspileExample">Manual Transpilation</code>

### Architecture

The transpiler relies on a modular architecture where a **Decoder** parses source code into an intermediate Abstract Syntax Tree (AST), the **Linker** resolves symbol dependencies, and an **Encoder** generates the target language:

| Language | Decoder | Encoder |
| :--- | :--- | :--- |
| **GLSL** | `GLSLDecoder` | - |
| **WGSL** | - | `WGSLEncoder` |
| **TSL** | - | `TSLEncoder` |

```js
import Transpiler from 'three/examples/jsm/transpiler/Transpiler.js';
import GLSLDecoder from 'three/examples/jsm/transpiler/GLSLDecoder.js';
import TSLEncoder from 'three/examples/jsm/transpiler/TSLEncoder.js';
import WGSLEncoder from 'three/examples/jsm/transpiler/WGSLEncoder.js';

const glslCode = `
	vec3 desaturate( vec3 color ) {
		vec3 lum = vec3( 0.299, 0.587, 0.114 );
		return vec3( dot( lum, color ) );
	}
`;

// Transpile GLSL to TSL JavaScript
const tslTranspiler = new Transpiler( new GLSLDecoder(), new TSLEncoder() );
const tslCode = tslTranspiler.parse( glslCode );

// Transpile GLSL to WGSL
const wgslTranspiler = new Transpiler( new GLSLDecoder(), new WGSLEncoder() );
const wgslCode = wgslTranspiler.parse( glslCode );
```

### Cross-Backend Functions: `glslTFn`

While `glslFn` runs natively on WebGL backends, WebGPU requires WGSL. By leveraging the second `builder` parameter inside a TSL `Fn()`, we can create **`glslTFn`**: a hybrid function node that detects the active renderer backend and dynamically transpiles GLSL to WGSL on WebGPU, while retaining native GLSL execution on WebGL.

```js
import Transpiler from 'three/examples/jsm/transpiler/Transpiler.js';
import GLSLDecoder from 'three/examples/jsm/transpiler/GLSLDecoder.js';
import WGSLEncoder from 'three/examples/jsm/transpiler/WGSLEncoder.js';
import { Fn, glslFn, wgslFn } from 'three/tsl';

export const glslTFn = ( code, includes = [] ) => {

	let compiledWGSLFn = null;
	let compiledGLSLFn = null;

	return Fn( ( params, builder ) => {

		// Detect active renderer backend
		if ( builder.renderer.backend.isWebGPUBackend ) {

			if ( compiledWGSLFn === null ) {

				const transpiler = new Transpiler( new GLSLDecoder(), new WGSLEncoder() );
				const wgslCode = transpiler.parse( code );

				compiledWGSLFn = wgslFn( wgslCode, includes );

			}

			return compiledWGSLFn( ...params );

		} else {

			if ( compiledGLSLFn === null ) {

				compiledGLSLFn = glslFn( code, includes );

			}

			return compiledGLSLFn( ...params );

		}

	} );

};
```

```tsl glslTFnExample
import 'scenes/shaderball';
import Transpiler from 'three/examples/jsm/transpiler/Transpiler.js';
import GLSLDecoder from 'three/examples/jsm/transpiler/GLSLDecoder.js';
import WGSLEncoder from 'three/examples/jsm/transpiler/WGSLEncoder.js';
import { Fn, glslFn, wgslFn, positionLocal, time } from 'three/tsl';

// Dynamic transpiling GLSL function helper
const glslTFn = ( code, includes = [] ) => {

	let compiledWGSLFn = null;
	let compiledGLSLFn = null;

	return Fn( ( params, builder ) => {

		if ( builder.renderer.backend.isWebGPUBackend ) {

			if ( compiledWGSLFn === null ) {

				const transpiler = new Transpiler( new GLSLDecoder(), new WGSLEncoder() );
				const wgslCode = transpiler.parse( code );

				compiledWGSLFn = wgslFn( wgslCode, includes );

			}

			return compiledWGSLFn( ...params );

		} else {

			if ( compiledGLSLFn === null ) {

				compiledGLSLFn = glslFn( code, includes );

			}

			return compiledGLSLFn( ...params );

		}

	} );

};

// Standard GLSL code running seamlessly on both WebGPU and WebGL
const verticalWaves = glslTFn( `
	vec3 verticalWaves( vec3 pos, float t ) {

		float wave = sin( pos.y * 12.0 + t * 3.0 ) * 0.5 + 0.5;

		return mix( vec3( 0.05, 0.8, 0.7 ), vec3( 0.95, 0.2, 0.4 ), wave );

	}
` );

model.material.colorNode = verticalWaves( { pos: positionLocal, t: time } );
```

```tsl manualTranspileExample
import 'scenes/shaderball';
import Transpiler from 'three/examples/jsm/transpiler/Transpiler.js';
import GLSLDecoder from 'three/examples/jsm/transpiler/GLSLDecoder.js';
import WGSLEncoder from 'three/examples/jsm/transpiler/WGSLEncoder.js';
import { wgslFn, positionLocal, time } from 'three/tsl';

// 1. Original GLSL shader code
const glslSource = `
	vec3 verticalWaves( vec3 pos, float t ) {

		float wave = sin( pos.y * 12.0 + t * 3.0 ) * 0.5 + 0.5;

		return mix( vec3( 0.05, 0.8, 0.7 ), vec3( 0.95, 0.2, 0.4 ), wave );

	}
`;

// 2. Transpile to WGSL using Transpiler
const transpiler = new Transpiler( new GLSLDecoder(), new WGSLEncoder() );
const wgslSource = transpiler.parse( glslSource );

// 3. Create native WGSL node
const verticalWavesWGSL = wgslFn( wgslSource );

model.material.colorNode = verticalWavesWGSL( { pos: positionLocal, t: time } );
```

## WGSL

**WebGPU Shading Language (WGSL)** is the native shader programming language of WebGPU. While TSL enables writing node-based shaders using pure JavaScript, Three.js also provides **`wgslFn`** to integrate raw native WGSL code directly into your TSL graphs.

Native functions declared with `wgslFn` behave like standard TSL nodes: they accept TSL expressions as inputs, output typed values, and can be composed with other native functions or node materials.

<code name="wgslBasicExample" default="true">Basic WGSL</code>
<code name="wgslIncludesExample">WGSL with Includes</code>
<code name="wgslTextureExample">WGSL Texture Sampling</code>

### Defining WGSL Functions

To define a native WGSL function, pass a standard WGSL function string to `wgslFn`. The function signature defines the input parameter names and types, as well as the return type.

::: api wgslFn( code, includes? ) : FunctionNode - Creates a native WGSL shader function node from a WGSL function definition.
- **code**: `string` - The WGSL function source code.
- **includes**: `Array<FunctionNode>` - (Optional) Array of dependency WGSL function nodes included in the generated shader. Defaults to `[]`.
:::

```js
import { wgslFn, positionLocal, time } from 'three/tsl';

// 1. Define a native WGSL function
const proceduralPattern = wgslFn( `
	fn proceduralPattern( pos: vec3<f32>, t: f32 ) -> vec3<f32> {

		let waves = sin( pos.x * 6.0 + t ) * cos( pos.y * 6.0 - t );
		let glow = sin( pos.z * 10.0 + t * 2.0 ) * 0.5 + 0.5;

		let r = sin( waves * 3.14159 ) * 0.5 + 0.5;
		let g = glow;
		let b = cos( waves * 3.14159 ) * 0.5 + 0.5;

		return vec3<f32>( r, g, b );

	}
` );

// 2. Call the function node with named parameters or positional arguments
material.colorNode = proceduralPattern( { pos: positionLocal, t: time } );
```

### Passing Parameters

WGSL functions can be called either with an object containing keys matching the function parameter names, or with positional arguments:

```js
// Named parameters (recommended for clarity)
material.colorNode = proceduralPattern( { pos: positionLocal, t: time } );

// Positional arguments
material.colorNode = proceduralPattern( positionLocal, time );
```

### Why Modular Functions?

| Aspect | Modular Functions (`wgslFn` / TSL) | Monolithic Shader Files |
| :--- | :--- | :--- |
| **Composability & Integration** | Effortlessly connects with other TSL nodes, materials, post-processing passes, and ecosystem extensions (such as `tsl-textures` or TypeGPU) with flexible parameter exchange. | Rigid structure; difficult to interface with other components or reuse without manual string manipulation and global uniforms. |
| **Maintainability** | Isolated single-responsibility functions make debugging, unit testing, and refactoring math simple without cascading side effects. | Fragile; updating logic risks breaking unrelated shader parts and requires maintaining large complex files. |
| **Automatic Imports** | Dependencies, helper functions, structs, and uniform bindings are automatically resolved and injected into the shader on demand as needed. | Requires manually maintaining `#include` directives, forward declarations, struct definitions, and strict declaration order. |
| **Tree Shaking** | Only imported and referenced functions are bundled into the application. | The entire shader file is bundled even if most logic is unused. |
| **Encapsulation** | Isolated local scope and explicit parameters; no name collisions. | Shared global namespace; frequent variable and uniform collisions. |

```tsl wgslBasicExample
import 'scenes/shaderball';
import { wgslFn, positionLocal, time } from 'three/tsl';

// Define a native WGSL function
const proceduralPattern = wgslFn( `
	fn proceduralPattern( pos: vec3<f32>, t: f32 ) -> vec3<f32> {

		let waves = sin( pos.x * 6.0 + t ) * cos( pos.y * 6.0 - t );
		let glow = sin( pos.z * 10.0 + t * 2.0 ) * 0.5 + 0.5;

		let r = sin( waves * 3.14159 ) * 0.5 + 0.5;
		let g = glow;
		let b = cos( waves * 3.14159 ) * 0.5 + 0.5;

		return vec3<f32>( r, g, b );

	}
` );

// Assign to material colorNode
model.material.colorNode = proceduralPattern( { pos: positionLocal, t: time } );
```

```tsl wgslIncludesExample
import 'scenes/shaderball';
import { wgslFn, positionLocal, time, color } from 'three/tsl';

// 1. Helper WGSL function: luminance calculation
const luminanceWGSL = wgslFn( `
	fn calcLuminance( rgb: vec3<f32> ) -> f32 {

		let weights = vec3<f32>( 0.299, 0.587, 0.114 );

		return dot( rgb, weights );

	}
` );

// 2. Main WGSL function that includes and calls the helper function
const duotoneWGSL = wgslFn( `
	fn duotone( pos: vec3<f32>, t: f32, colorA: vec3<f32>, colorB: vec3<f32> ) -> vec3<f32> {

		let rawPattern = sin( pos * 4.0 + vec3<f32>( t ) ) * 0.5 + 0.5;
		let lum = calcLuminance( rawPattern );

		return mix( colorA, colorB, lum );

	}
`, [ luminanceWGSL ] );

// 3. Invoke with named arguments
model.material.colorNode = duotoneWGSL( {
	pos: positionLocal,
	t: time,
	colorA: color( 0x0055ff ),
	colorB: color( 0xffaa00 )
} );
```

```tsl wgslTextureExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { wgslFn, texture, uv, color } from 'three/tsl';

const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// Native WGSL function receiving a texture and sampler
const sampleWGSL = wgslFn( `
	fn sampleAndTint( tex: texture_2d<f32>, texSampler: sampler, uvCoord: vec2<f32>, tintColor: vec3<f32> ) -> vec4<f32> {

		let sampled = textureSample( tex, texSampler, uvCoord * 2.0 );

		return vec4<f32>( sampled.rgb * tintColor, sampled.a );

	}
` );

const textureNode = texture( map );

model.material.colorNode = sampleWGSL( {
	tex: textureNode,
	texSampler: textureNode,
	uvCoord: uv(),
	tintColor: color( 0x00ff88 )
} );
```

## GLSL

**OpenGL Shading Language (GLSL)** is the traditional shading language of WebGL and OpenGL. Three.js provides **`glslFn`** to integrate existing or legacy GLSL function code directly into your TSL node graphs.

Using `glslFn`, you can easily reuse shader code from previous WebGL projects, Shadertoy snippets, or community libraries, allowing seamless interoperability and gradual migration to the new node system.

### Defining GLSL Functions

To define a native GLSL function, pass a standard GLSL function string to `glslFn`. The function signature defines the input parameter names and types, as well as the return type.

::: api glslFn( code, includes? ) : FunctionNode - Creates a native GLSL shader function node from a GLSL function definition.
- **code**: `string` - The GLSL function source code.
- **includes**: `Array<FunctionNode>` - (Optional) Array of dependency GLSL function nodes included in the generated shader. Defaults to `[]`.
:::

```js
import { glslFn, positionLocal, time } from 'three/tsl';

// 1. Define a native GLSL function
const proceduralGLSL = glslFn( `
	vec3 proceduralPattern( vec3 pos, float t ) {

		float waves = sin( pos.x * 6.0 + t ) * cos( pos.y * 6.0 - t );
		float glow = sin( pos.z * 10.0 + t * 2.0 ) * 0.5 + 0.5;

		float r = sin( waves * 3.14159 ) * 0.5 + 0.5;
		float g = glow;
		float b = cos( waves * 3.14159 ) * 0.5 + 0.5;

		return vec3( r, g, b );

	}
` );

// 2. Call the function node with named parameters or positional arguments
material.colorNode = proceduralGLSL( { pos: positionLocal, t: time } );
```

### Passing Parameters

GLSL functions can be called either with an object containing keys matching the function parameter names, or with positional arguments:

```js
// Named parameters (recommended for clarity)
material.colorNode = proceduralGLSL( { pos: positionLocal, t: time } );

// Positional arguments
material.colorNode = proceduralGLSL( positionLocal, time );
```

### Automatic Stage Resolution

In traditional GLSL shaders, passing data from vertex to fragment stages required manual plumbing: defining attributes, calculating projections in the vertex shader, declaring `varying` variables, and assigning values across stages.

In TSL, **Vertex Stage** and **Fragment Stage** are resolved automatically by the nodes themselves (`NodeBuilder`). When you reference nodes such as `positionWorld`, `normalView`, or `uv()` inside a fragment property (like `material.colorNode`), TSL automatically determines what geometry data must be fetched, generates the vertex calculations, and transparently routes the interpolated varyings to the fragment stage without requiring manual transportation.

### GLSL to TSL Mapping

| Vertex (GLSL) | Fragment (GLSL) | TSL Equivalent |
| :--- | :--- | :--- |
| `gl_Position` | - | `modelViewProjection` |
| `position` | `vPosition` | `positionLocal` / `positionWorld` |
| `normal` | `vNormal` | `normalLocal` / `normalWorld` |
| `uv` | `vUv` | `uv()` |
| `attribute <type> name` | `varying <type> name` | `attribute( 'name' )` |
| `modelMatrix` | - | `modelWorldMatrix` |
| `modelViewMatrix` | - | `modelViewMatrix` |
| `projectionMatrix` | - | `cameraProjectionMatrix` |
| `normalMatrix` | - | `modelNormalMatrix` |
| `varying = ...` | `vName` | `varying( node )` / `.toVarying()` |
| `position + offset` | - | `material.positionNode` |
| - | `gl_FragColor` | `material.colorNode` |
| `uniform <type> name` | `uniform <type> name` | `uniform( value )` |
| `uniform float time` | `uniform float time` | `time` |
| - | `cameraPosition` | `cameraPosition` |
| - | `texture2D( map, uv )` | `texture( map, uv() )` |
| - | `discard;` | `Discard()` / `.discard()` |
| - | `dFdx()`, `dFdy()` | `dFdx()`, `dFdy()` |




---


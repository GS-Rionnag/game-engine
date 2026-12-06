# TSL: update events and atomics

<!-- studio-kit: source docs/llms-full.txt lines 3019-3150 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Lifecycle

## Events

TSL nodes have active CPU-side lifecycles that can execute JavaScript callbacks at specific stages of the rendering pipeline.

Events allow you to synchronize GPU shader variables with CPU calculations, update uniforms per frame or per object, and orchestrate rendering states before or after objects, materials, and render pipelines execute.

Events are registered directly inside a TSL function `Fn()` using event functions (`OnFrameUpdate`, `OnMaterialUpdate`, `OnObjectUpdate`, etc.).

<code name="eventsExample" default="true">Centralized Material Updates</code>

::: api OnFrameUpdate( callback ) : EventNode - Executes a callback once per animation frame on the CPU.
- **callback**: `Function`
:::

::: api OnBeforeFrameUpdate( callback ) : EventNode - Executes a callback before frame node updates begin.
- **callback**: `Function`
:::

::: api OnMaterialUpdate( callback ) : EventNode - Executes a callback when the material is rendered.
- **callback**: `Function`
:::

::: api OnBeforeMaterialUpdate( callback ) : EventNode - Executes a callback before the material is updated.
- **callback**: `Function`
:::

::: api OnObjectUpdate( callback ) : EventNode - Executes a callback each time an individual object using the material is rendered.
- **callback**: `Function`
:::

::: api OnBeforeObjectUpdate( callback ) : EventNode - Executes a callback before each individual object is rendered.
- **callback**: `Function`
:::

::: api OnAfterObjectUpdate( callback ) : EventNode - Executes a callback after an individual object finishes rendering.
- **callback**: `Function`
:::

::: api OnBeforeRenderPipeline( callback ) : EventNode - Executes a callback before the post-processing render pipeline starts.
- **callback**: `Function`
:::

::: api OnAfterRenderPipeline( callback ) : EventNode - Executes a callback after the post-processing render pipeline completes.
- **callback**: `Function`
:::

```tsl eventsExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { uniform, Fn, OnMaterialUpdate, sin, cos, positionLocal, normalView, positionViewDirection } from 'three/tsl';

// Define a self-contained TSL shader function with encapsulated uniforms and lifecycle events
const energySphere = Fn( () => {

	// Declare uniforms inside the function
	const baseColor = uniform( new THREE.Color() );
	const glowColor = uniform( new THREE.Color() );
	const waveParams = uniform( new THREE.Vector3() ); // ( frequency, animation phase, swirl )
	const glowIntensity = uniform( 0.0 );

	// Update all material uniforms simultaneously on the CPU in a single callback
	OnMaterialUpdate( ( { time } ) => {

		const t = time * 0.7;

		// 1. Dynamic harmonic palette cycling across HSL color space
		baseColor.value.setHSL( ( t * 0.05 + 0.55 ) % 1.0, 0.9, 0.35 );
		glowColor.value.setHSL( ( t * 0.08 + 0.12 ) % 1.0, 1.0, 0.65 );

		// 2. Synchronize spatial frequency, animation phase, and ripple curvature
		waveParams.value.set(
			Math.sin( t * 1.3 ) * 3.0 + 9.0, // frequency
			t * 2.5, // phase
			Math.cos( t * 0.8 ) * 0.5 + 1.0 // swirl
		);

		// 3. Compute pulsating energy burst intensity
		glowIntensity.value = Math.pow( Math.sin( t * 2.2 ) * 0.5 + 0.5, 3.0 ) * 2.5 + 0.5;

	} );

	// 3D coordinate warping for dynamic energy bands
	const p = positionLocal.mul( waveParams.x );
	const ripple = sin( p.y.mul( waveParams.z ).add( waveParams.y ) )
		.add( cos( p.x.mul( 0.8 ).add( p.z.mul( waveParams.z ) ) ) )
		.mul( 0.5 )
		.add( 0.5 );

	// Crisp energy contour rings
	const bands = sin( ripple.mul( 12.0 ) ).pow( 4.0 );

	// Dynamic Fresnel rim lighting
	const fresnel = normalView.dot( positionViewDirection ).oneMinus().pow( 3.0 );

	// Composite multi-layered iridescent energy shading
	const core = ripple.mix( baseColor, glowColor );
	const energyGlow = glowColor.mul( bands.mul( glowIntensity ).add( fresnel.mul( 2.0 ) ) );

	return core.add( energyGlow );

} );

// Apply the reactive event shader to the material
model.material.colorNode = energySphere();
model.material.roughness = 0.2;
model.material.metalness = 0.9;
```

## Atomic

Atomic operations in TSL allow performing synchronization-safe read-modify-write operations on GPU memory. In WebGPU, atomic operations are performed on elements of storage buffers or workgroup memory declared as atomic variables.

To create an atomic storage buffer in TSL, you declare a `storage()` node and chain the `.toAtomic()` method on it.

Example:

```js
import * as THREE from 'three';
import { storage, atomicAdd } from 'three/tsl';

// 1. Create a storage buffer attribute (e.g., 1 unsigned integer for a counter)
const counterAttr = new THREE.StorageBufferAttribute( new Uint32Array( [ 0 ] ), 1 );

// 2. Define the storage buffer in TSL and mark it as atomic
const counter = storage( counterAttr, 'uint', 1 ).toAtomic();

// 3. Perform an atomic add operation in your shader (increments the counter and returns the previous value)
const previousValue = atomicAdd( counter.element( 0 ), 1 );
```


# TSL: attributes, textures, uniforms and storage

<!-- studio-kit: source docs/llms-full.txt lines 3151-3727 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Inputs

## Attributes

Attributes are inputs that are defined per-vertex or per-instance in the geometry of a mesh.

<code name="vertexIndexExample" default="true">Vertex index example</code>
<code name="attributesExample">Attributes example</code>

### Constants

::: api instanceIndex : `uint` - The index of the current instance. :::

::: api vertexIndex : `uint` - The index of a vertex within a mesh. :::

::: api drawIndex : `uint` - The draw index when using multi-draw. :::

### Functions

::: api attribute( name, type? )
- **name**: `string` - Name of the geometry attribute.
- **type**: `string` - (Optional) Explicit TSL type name. Defaults to `null`.
:::

::: api uv( index? )
- **index**: `number` - (Optional) The UV coordinate set index. Defaults to `0`.
:::

::: api vertexColor( index? )
- **index**: `number` - (Optional) The vertex color set index. Defaults to `0`.
:::

::: api batch( batchMesh )
- **batchMesh**: `BatchedMesh` - Creates a batch node for BatchedMesh.
:::

::: api instance( instancedMesh )
- **instancedMesh**: `InstancedMesh` - Creates an instance node for InstancedMesh.
:::

::: api referenceAttribute( name, type?, object? ) : ReferenceAttributeNode - Binds a buffer attribute stored as a property of the rendered object, such as `instanceMatrix` or `instanceColor`. Unlike `attribute()`, the buffer isn't part of the program: each object binds its own attribute, so objects can share the same shader. Matrices are bound as columns and storage buffer attributes as storage buffers.
- **name**: `string` - Name of the property that holds the buffer attribute.
- **type**: `string` - (Optional) Explicit TSL type name. Inferred from the attribute if not set.
- **object**: `Object` - (Optional) The object the property belongs to. Defaults to the rendered object.
:::

::: api morphColor( color ) : vec4 - Applies the color morph targets of the geometry to the given color. The result is computed in the vertex stage.
- **color**: `vec4` - The color to morph. Must be available in the vertex stage.
:::

```js
// Shared shader for all instanced meshes, each mesh binds its own buffers
const matrix = referenceAttribute( 'instanceMatrix', 'mat4' );
const color = referenceAttribute( 'instanceColor' );
```

```tsl attributesExample
import 'scenes/shaderball';
import { uv } from 'three/tsl';

// Map the UV coordinate attribute directly to colorNode
model.material.colorNode = uv();
```

```tsl vertexIndexExample
import 'scenes/shaderball';
import { vec3, vertexIndex, hash, positionLocal, time, color } from 'three/tsl';

// Oscillate explosion factor between 0.0 (assembled) and 1.0 (fully exploded)
const factor = time.mul( 0.8 ).sin().mul( 0.5 ).add( 0.5 );

// Group vertices by triangle (3 vertices per face) to move faces as rigid bodies
const faceIndex = vertexIndex.div( 3 );

// Generate a random explosion direction for each face using hash and faceIndex
const randomDir = vec3(
	hash( faceIndex.add( 11.0 ) ).sub( 0.5 ),
	hash( faceIndex.add( 22.0 ) ).sub( 0.5 ),
	hash( faceIndex.add( 33.0 ) ).sub( 0.5 )
).normalize();

// Randomize explosion speed for each face
const speed = hash( faceIndex ).add( 0.5 );

// Displace vertices outward (each face flies away as a flat triangle)
const displacement = randomDir.mul( factor.mul( speed ).mul( 1.5 ) );
model.material.positionNode = positionLocal.add( displacement );

// Transition color from blue (stable/cold) to orange (exploded/hot gas)
model.material.colorNode = factor.mix( color( 0x3b82f6 ), color( 0xffaa76 ) );
```

## Texture

Textures provide image data for surface colors, normal maps, roughness, height displacement, environment reflections, and lookup tables on the GPU.

In TSL, `texture( map, uv? )` samples a 2D texture with automatic filtering, mipmapping, and coordinate transformation.

<code name="textureExample" default="true">Animated Texture</code>

### Functions

::: api texture( value, uv? ) : vec4 - Samples a 2D texture with custom UV coordinates.
- **value**: `Texture | Node` - The Three.js texture instance or an existing texture node.
- **uv**: `vec2` - (Optional) Texture coordinate node to sample with. Defaults to `uv()`.
:::

::: api cubeTexture( value, uv? ) : vec4 - Samples a cube texture with a 3D direction vector.
- **value**: `CubeTexture | Node` - The cube texture instance.
- **uv**: `vec3` - (Optional) 3D sample direction vector. Defaults to `reflectVector`.
:::

::: api texture3D( value, uv? ) : vec4 - Samples a 3D volumetric texture.
- **value**: `Data3DTexture` - The 3D data texture instance.
- **uv**: `vec3` - (Optional) 3D coordinate vector.
:::

::: api textureLoad( value, uv? ) : vec4 - Fetches texel values directly from pixel coordinates without filtering or interpolation.
- **value**: `Texture | Node` - The texture instance or node.
- **uv**: `ivec2 | vec2` - (Optional) Integer or normalized pixel coordinates.
:::

::: api textureSize( texture, level? ) : uvec2 - Returns the width and height dimensions of a texture at a specified mip level.
- **texture**: `Texture | Node` - The texture whose dimensions to query.
- **level**: `int` - (Optional) The mip level to query. Defaults to `0`.
:::

::: api sampler( value ) : Node - Converts a texture into a GPU sampler.
- **value**: `Texture | Node` - The texture instance or node.
:::

### Methods

::: api .uv( uvNode ) : Node - Returns a sample of the texture using new UV coordinates.
- **uvNode**: `vec2`
:::

::: api .level( levelNode ) : Node - Explicitly selects the mipmap level for sampling.
- **levelNode**: `int`
:::

::: api .bias( biasNode ) : Node - Applies a level-of-detail bias to mipmap selection.
- **biasNode**: `float`
:::

::: api .size( level? ) : uvec2 - Returns the dimensions of the texture at the specified mip level.
- **level**: `int` - (Optional) The mip level to query. Defaults to `0`.
:::

::: api .sample( uvNode ) : vec4 - Samples the texture with filtering at the given UV coordinates.
- **uvNode**: `vec2`
:::

::: api .load( uvNode ) : vec4 - Loads the texel at the given pixel coordinates without filtering.
- **uvNode**: `ivec2`
:::

```tsl textureExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { texture, uv, vec2, time } from 'three/tsl';

// 1. Load a texture map
const loader = new THREE.TextureLoader();
const map = loader.load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// 2. Create an animated texture node with tiling and panning UVs
const animatedUV = uv().mul( 3.0 ).add( vec2( time.mul( 0.05 ), 0.0 ) );
const mapNode = texture( map, animatedUV );

// 3. Composite texture color with roughness modulation
model.material.colorNode = mapNode.rgb;
```

> IA: Avoid using `textureNode.uv( uv() )` to sample a texture with different coordinates; use `textureNode.sample( uv() )` instead. Calling `.uv()` mutates the texture node's UV property, whereas `.sample( customUV )` performs a dedicated sample operation at the given coordinates.

## Uniform

Uniforms are useful to update values of variables like colors, lighting, or transformations without having to recreate the shader program. They are the true variables from a GPU.

<code name="uniformEventUpdate" default="true">Uniform material update example</code>
<code name="uniformInlineUpdate">Uniform inline update example</code>

::: api uniform( value, type? )
- **value**: `boolean | number | Color | Vector2 | Vector3 | Vector4 | Matrix3 | Matrix4` - Dynamic value to initialize the uniform with.
- **type**: `string` - (Optional) Explicit TSL type name (e.g. `'float'`, `'vec3'`, etc.). Defaults to `null`.
:::

It is also possible to create update events on `uniforms`, which can be defined by the user:

::: api .onObjectUpdate( callback ) - It will be updated every time an object like `Mesh` is rendered with this `Node` in `Material`.
- **callback**: `Function`
:::

::: api .onRenderUpdate( callback ) - It will be updated once per render, common and shared materials, fog, tone mapping, etc.
- **callback**: `Function`
:::

::: api .onFrameUpdate( callback ) - It will be updated only once per frame, regardless of when `render-pass` the frame has, cases like `time` for example.
- **callback**: `Function`
:::

```tsl uniformEventUpdate
import 'scenes/shaderball';
import { uniform, Fn, OnMaterialUpdate } from 'three/tsl';

const main = Fn( () => {

	const ramp = uniform( 0 );

	OnMaterialUpdate( ( { time } ) => {

		// update uniform value
		ramp.value = Math.abs( Math.sin( time ) );

	} );

	return ramp;

} );

model.material.colorNode = main();
```

```tsl uniformInlineUpdate
import 'scenes/shaderball';
import { uniform, color } from 'three/tsl';

// Inline update using onFrameUpdate event
const ramp = uniform( 0 ).onFrameUpdate( ( { time } ) => time % 1.0 );

// Assign to colorNode
model.material.colorNode = ramp.mul( color( 0x1e90ff ) );
```

## Uniform Groups

Uniform groups allow grouping multiple uniforms into a single Uniform Buffer Object (UBO) on the GPU. This improves performance by reducing the number of individual uniform transfers.

<code name="predefinedUniformGroupExample" default="true">Predefined group example</code>
<code name="customUniformGroupExample">Custom group example</code>

::: api uniform.setGroup( group ) - Assigns the uniform to a specific uniform group.
- **group**: `UniformGroupNode` - The uniform group node (e.g. `objectGroup`, `renderGroup`, `frameGroup` or a custom group).
:::

By default, all uniforms belong to the predefined `objectGroup` (updated once per object). However, you can create custom uniform groups to control exactly when groups of related values are updated and uploaded to the GPU as a single block of memory (Uniform Buffer Object).

::: api uniformGroup( name ) - Creates a custom uniform group.
- **name**: `string` - The group name.
:::

::: api sharedUniformGroup( name ) - Creates a shared custom uniform group.
- **name**: `string` - The group name.
:::

#### Predefined Groups

- **`objectGroup`**: (Default) Updated once per object. Good for uniforms that vary between meshes.
- **`renderGroup`**: Shared group updated once per render call. Used for uniforms like lights, view/projection matrices, fog settings, and camera properties.
- **`frameGroup`**: Shared group updated once per frame. Used for uniforms that update once per frame, like global time or frame IDs.

```tsl predefinedUniformGroupExample
import 'scenes/shaderball';
import { uniform, color, renderGroup } from 'three/tsl';

// Create a uniform in the renderGroup (updated once per render call)
const myTimer = uniform( 0 ).setGroup( renderGroup ).onRenderUpdate( ( { time } ) => time );

// Use the render-grouped uniform to animate the color
model.material.colorNode = myTimer.sin().mul( color( 0x1e90ff ) );
```

```tsl customUniformGroupExample
import 'scenes/shaderball';
import { uniform, color, uniformGroup, Fn, OnMaterialUpdate } from 'three/tsl';

// 1. Create a custom uniform group
const configGroup = uniformGroup( 'config' );

// 2. Create uniforms and associate them with the group
const intensity = uniform( 1.0 ).setGroup( configGroup );
const tintColor = uniform( color( 0x1e90ff ) ).setGroup( configGroup );

model.material.colorNode = Fn( () => {

	// 3. Update the values dynamically and flag the group for update
	OnMaterialUpdate( ( { time } ) => {

		intensity.value = Math.abs( Math.sin( time ) );
		configGroup.needsUpdate = true; // Marks the entire group (UBO) to be uploaded to the GPU

	} );

	return tintColor.mul( intensity );

} )();
```

## Uniform Array

It is possible to use the same [Array](tsl-properties-and-types.md#array) logic for uniforms using Three.js native components or primitive values.

::: api uniformArray( values, type? )
- **values**: `Array` - Array of initial values (e.g. `Color`, `Vector3`, numbers, etc.).
- **type**: `string` - (Optional) Explicit TSL type name (e.g. `'color'`, `'vec3'`, etc.). Defaults to `null`.
:::

Example:

```js
const tintColors = uniformArray( [
	new Color( 1, 0, 0 ),
	new Color( 0, 1, 0 ),
	new Color( 0, 0, 1 )
] );

const redColor = tintColors.element( 0 );
```

```tsl
import 'scenes/shaderball';
import * as THREE from 'three';
import { uniformArray, int, time } from 'three/tsl';

// Define a uniform array of Colors using THREE.Color
const tintColors = uniformArray( [
	new THREE.Color( 1, 0, 0 ), // Red
	new THREE.Color( 0, 1, 0 ), // Green
	new THREE.Color( 0, 0, 1 ) // Blue
] );

// Dynamically select the element index based on time
const index = int( time.mul( 1.5 ).mod( 3 ) );

// Apply the selected color to the sphere
model.material.colorNode = tintColors.element( index );
```

## Storage

Storage buffers provide read/write GPU memory for compute shaders and vertex/fragment rendering pipelines.

Unlike standard uniforms, storage buffers can be modified directly on the GPU — enabling high-performance particle physics, GPGPU simulations, and procedural geometry operations without CPU roundtrips.

<code name="storageExample" default="true">Compute Storage Buffer</code>

### Functions

::: api storage( value, type?, count? ) : Node - Creates a storage buffer node for read/write GPU buffer access.
- **value**: `StorageBufferAttribute | StorageInstancedBufferAttribute | BufferAttribute` - The buffer data attribute.
- **type**: `string` - (Optional) TSL type name (e.g. `'float'`, `'vec3'`, `'mat4'`, or a Struct).
- **count**: `number` - (Optional) Number of elements in the buffer.
:::

::: api storageBarrier() : Node - Emits a memory barrier ensuring all pending storage reads and writes are synchronized across GPU invocations.
:::

### Methods

::: api .element( index ) : Node - Accesses an element in the storage buffer at the specified index.
- **index**: `int`
:::

::: api .toAttribute() : Node - Converts the storage buffer into an attribute node for vertex or instance rendering. :::

::: api .toReadOnly() : Node - Sets the storage buffer access mode to read-only. :::

::: api .toWriteOnly() : Node - Sets the storage buffer access mode to write-only. :::

::: api .toReadWrite() : Node - Sets the storage buffer access mode to read-write. :::

::: api .toAtomic() : Node - Configures the storage buffer for atomic operations. :::

```tsl storageExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { storage, Fn, instanceIndex, time, float, color, positionLocal, normalLocal } from 'three/tsl';

// 1. Create a storage buffer for dynamic vertex displacement
const count = 1024;
const bufferAttribute = new THREE.StorageBufferAttribute( count, 1 );
const displacementBuffer = storage( bufferAttribute, 'float', count );

// 2. Compute shader that writes harmonic wave oscillations into the storage buffer
const computeDisplacement = Fn( () => {

	const idx = float( instanceIndex );
	const wave1 = time.mul( 3.0 ).add( idx.mul( 0.05 ) ).sin().mul( 0.08 );
	const wave2 = time.mul( 1.7 ).sub( idx.mul( 0.08 ) ).cos().mul( 0.04 );

	displacementBuffer.element( instanceIndex ).assign( wave1.add( wave2 ) );

} )().compute( count );

// 3. Dispatch compute pass on each frame
export function update() {

	renderer.compute( computeDisplacement );

}

// 4. Sample the computed buffer to deform the shaderball surface
const disp = displacementBuffer.element( instanceIndex.mod( count ) );
model.material.positionNode = positionLocal.add( normalLocal.mul( disp ) );

// 5. Color the mesh based on displacement intensity
const heatColor = disp.mul( 10.0 ).add( 0.5 );
model.material.colorNode = heatColor.mix( color( 0x112244 ), color( 0x00ffcc ) );
```

#### Related
- [Storage Texture](#storage-texture)
- [Storage Array](#storage-array)
- [Compute Stage](tsl-shader-stages-and-compute.md#compute-stage)
- [Atomic](tsl-events-and-atomic.md#atomic)

## Storage Texture

Storage textures allow compute shaders to read and write pixel/texel data directly on the GPU.

They are ideal for procedural texture generation, image processing filters, fluid simulations, and GPGPU cellular automata.

<code name="storageTextureExample" default="true">Compute Storage Texture</code>

### Functions

::: api storageTexture( value, uv? ) : vec4 - Creates a storage texture node for read/write texel access.
- **value**: `StorageTexture` - The storage texture instance.
- **uv**: `uvec2 | vec2` - (Optional) Texel coordinates.
:::

::: api textureStore( texture, uv, value ) : Node - Writes a value to a storage texture at specified texel coordinates.
- **texture**: `StorageTexture | Node` - The storage texture instance or node.
- **uv**: `uvec2 | vec2` - Texel coordinate where the value will be stored.
- **value**: `vec4` - The color or data value to write.
:::

::: api storageTexture3D( value, uv? ) : vec4 - Creates a 3D volumetric storage texture node.
- **value**: `Storage3DTexture` - The 3D storage texture instance.
- **uv**: `uvec3 | vec3` - (Optional) 3D texel coordinates.
:::

### Methods

::: api .toWriteOnly() : Node - Sets the storage texture access mode to write-only. :::

::: api .toReadOnly() : Node - Sets the storage texture access mode to read-only. :::

::: api .toReadWrite() : Node - Sets the storage texture access mode to read-write. :::

::: api .setMipLevel( level ) : Node - Sets the mipmap level to write to.
- **level**: `int`
:::

```tsl storageTextureExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { Fn, instanceIndex, float, uvec2, vec2, vec3, vec4, texture, textureStore, time, color, mx_fractal_noise_float, mx_noise_vec3 } from 'three/tsl';

// 1. Create a 256x256 StorageTexture on the GPU
const width = 256, height = 256;
const storageTex = new THREE.StorageTexture( width, height );

// 2. Define a compute shader that writes seamless procedural noise into the storage texture
const computeTexture = Fn( () => {

	const posX = instanceIndex.mod( width );
	const posY = instanceIndex.div( width );
	const indexUV = uvec2( posX, posY );

	// Normalized texture coordinates
	const uvCoord = vec2( float( posX ).div( float( width ) ), float( posY ).div( float( height ) ) );

	// Seamless periodic torus mapping (eliminates all texture UV seams)
	const angleU = uvCoord.x.mul( Math.PI * 2.0 );
	const angleV = uvCoord.y.mul( Math.PI * 2.0 );

	const torusX = angleU.cos().mul( 1.5 ).add( angleV.cos().mul( 0.5 ) );
	const torusY = angleU.sin().mul( 1.5 ).add( angleV.cos().mul( 0.5 ) );
	const torusZ = angleV.sin().mul( 1.5 );

	// Animate noise domain with time
	const speed = time.mul( 0.3 );
	const noiseInput = vec3( torusX, torusY, torusZ.add( speed ) );

	// Domain warped organic fractal noise
	const warp = mx_noise_vec3( noiseInput ).mul( 0.35 );
	const n = mx_fractal_noise_float( noiseInput.add( warp ), 4 );

	// Color mapping: deep indigo -> vibrant cyan -> glowing gold
	const colA = color( 0x050818 );
	const colB = color( 0x00d4ff );
	const colC = color( 0xff9900 );

	const col = n.mix( colA, n.mul( 1.5 ).mix( colB, colC ) );

	textureStore( storageTex, indexUV, vec4( col, 1.0 ) ).toWriteOnly();

} )().compute( width * height );

// 3. Compute texture updates on each frame
export function update() {

	renderer.compute( computeTexture );

}

// 4. Sample the storage texture in the shaderball material
const texNode = texture( storageTex );
model.material.colorNode = texNode;
```

#### Related
- [Storage](#storage)
- [Texture](#texture)
- [Compute Stage](tsl-shader-stages-and-compute.md#compute-stage)

## Storage Array

It is possible to create arrays that can be used in compute shaders and storage operations.

Under the hood, `instancedArray` creates a `StorageInstancedBufferAttribute`:

::: api instancedArray( array, type )
- **array**: `TypedArray | Array` - Primitive values or typed arrays to initialize the buffer.
- **type**: `string` - TSL type name (e.g. `'float'`, `'vec3'`, etc.).
:::

Under the hood, `attributeArray` creates a `StorageBufferAttribute`:

::: api attributeArray( array, type )
- **array**: `TypedArray | Array` - Primitive values or typed arrays to initialize the buffer.
- **type**: `string` - TSL type name (e.g. `'float'`, `'vec3'`, etc.).
:::

Example:

```js
const myArray = attributeArray( new Float32Array( [ 0.05, 0.1, 0.15 ] ), 'float' );
```

```tsl
import 'scenes/shaderball';
import { attributeArray, positionLocal, normalLocal, time, int, vec3 } from 'three/tsl';

// Define a palette of 6 colors in a Float32Array (r, g, b components)
const colorPalette = attributeArray( new Float32Array( [
	0.95, 0.15, 0.15, // Hot Red
	0.95, 0.45, 0.00, // Vivid Orange
	0.95, 0.85, 0.00, // Neon Yellow
	0.05, 0.85, 0.45, // Teal Green
	0.05, 0.45, 0.95, // Bright Blue
	0.75, 0.05, 0.95 // Electric Purple
] ), 'vec3' );

// Calculate the 3D distance from the center of the preview sphere (0, 1, 0)
const sphereCenter = vec3( 0.0, 1.0, 0.0 );
const distance = positionLocal.sub( sphereCenter ).length().mul( 4.0 );

// Animate concentric rings expanding outwards over time
const scroll = distance.sub( time.mul( 1.5 ) ).fract();

// Index into the color palette based on the scroll factor
const index = int( scroll.mul( 5.9 ) );
const stripeColor = colorPalette.element( index );

// Generate physical concentric ridges matching the color wave
const wave = scroll.mul( 3.14159 ).sin().pow( 4.0 ).mul( 0.025 );
model.material.positionNode = positionLocal.add( normalLocal.mul( wave ) );

// Apply the scrolling palette colors to the shaderball material
model.material.colorNode = stripeColor;
```


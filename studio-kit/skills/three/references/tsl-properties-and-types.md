# TSL: properties, arrays and structs

<!-- studio-kit: source docs/llms-full.txt lines 2149-2385 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Properties

Properties serve as reference nodes in the shader graph. They can be created and accessed at any point during shader construction to assign or retrieve values dynamically.

In addition to custom properties, TSL provides built-in material properties that represent internal variables evaluated across the lighting and material pipeline.

<code name="propertyExample" default="true">Property example</code>

::: api property( type, name?, placeholderNode? ) : PropertyNode - Declares a reference property node in the shader scope.
- **type**: `string` - TSL type name (e.g. `'float'`, `'vec3'`, `'vec4'`).
- **name**: `string` - (Optional) Name of the property in the shader. Defaults to `null`.
- **placeholderNode**: `Node` - (Optional) Default fallback value node. Defaults to `null`.
:::

### Varying Property

The `varyingProperty()` function declares a varying property placeholder in the shader without initializing it immediately. This is useful when you need to write to the varying inside a custom TSL function.

<code name="varyingPropertyExample">Varying property example</code>

::: api varyingProperty( type, name?, placeholderNode? ) : PropertyNode - Declares a varying property placeholder for passing data from the vertex stage to the fragment stage.
- **type**: `string` - TSL type name (e.g. `'float'`, `'vec3'`, etc.).
- **name**: `string` - (Optional) Custom name for the varying variable. Defaults to `null`.
- **placeholderNode**: `Node` - (Optional) Default fallback value node. Defaults to `null`.
:::

### Built-in Material Properties

TSL includes pre-defined property nodes representing values computed during the material evaluation:

::: api output : vec4 - Final evaluated color output of the fragment shader. :::

::: api diffuseColor : vec4 - Base diffuse (albedo) color and opacity. :::

::: api roughness : float - Surface roughness factor. :::

::: api metalness : float - Surface metalness factor. :::

::: api emissive : vec3 - Emissive radiance color. :::

::: api specularColor : color - Specular reflection tint color. :::

::: api clearcoat : float - Clearcoat layer intensity. :::

::: api clearcoatRoughness : float - Clearcoat surface roughness. :::

::: api sheen : vec3 - Sheen color tint. :::

::: api sheenRoughness : float - Sheen roughness. :::

::: api iridescence : float - Iridescence intensity. :::

::: api diffuseRoughness : float - Diffuse roughness of the EON (Energy-Preserving Oren-Nayar) diffuse BRDF. :::

::: api transmission : float - Optical transmission (refraction) factor. :::

::: api thickness : float - Volume thickness for subsurface scattering and transmission. :::

::: api ior : float - Index of refraction. :::

::: api ambientOcclusion : float - Ambient occlusion factor (defaults to `1.0`). :::

### Using Properties with MRT

Built-in material properties are particularly powerful when combined with [MRT](tsl-render-pipeline.md#mrt) (Multiple Render Targets). Because properties like `output`, `diffuseColor`, `roughness`, `metalness`, and `emissive` are computed during material lighting execution, they can be captured directly into G-Buffer texture attachments for deferred rendering, post-processing effects (such as SSAO, SSR, SSGI, and Bloom), or custom compositing passes:

```js
import { mrt, output, diffuseColor, roughness, metalness, normalView } from 'three/tsl';

// G-Buffer pass: route material properties into dedicated render target textures
scenePass.setMRT( mrt( {
	output: output,
	albedo: diffuseColor.rgb,
	normal: normalView,
	roughness: roughness,
	metalness: metalness
} ) );
```

See the [MRT](tsl-render-pipeline.md#mrt) page for a complete guide on configuring and reading multi-target render passes.

```tsl propertyExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { diffuseColor, grayscale } from 'three/tsl';

// 1. Load texture and set it on the material map
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
model.material.map = map;

// 2. Read diffuseColor property and convert it to grayscale on outputNode
model.material.outputNode = grayscale( diffuseColor );
```

```tsl varyingPropertyExample
import 'scenes/shaderball';
import { Fn, varyingProperty, positionLocal, vertexStage, time, vec3 } from 'three/tsl';

// Declare a varying property placeholder
const myVarying = varyingProperty( 'vec3', 'vCustomColor' );

const mainVertex = Fn( () => {

	// Animate/offset position in the vertex stage
	const offsetPosition = positionLocal.add( vec3( 0, time.sin().mul( 0.2 ), 0 ) );

	// Assign the animated position to our varying property
	myVarying.assign( offsetPosition );

	return offsetPosition;

} );

// Link the vertex function to positionNode to execute it on the vertex stage
model.material.positionNode = vertexStage( mainVertex() );

// Read from the varying property in the fragment stage
model.material.colorNode = myVarying;
```

## Array

The `array()` function in TSL allows creating constant or dynamic value arrays; there are many ways to create arrays in TSL.

::: api array( array, type? ) : Node - Creates an array node.
- **array**: `Array` - Array of initial values (e.g. `Color`, `Vector3`, numbers, etc.).
- **type**: `string` - (Optional) TSL type name (e.g. `'float'`, `'vec3'`, etc.).
:::

To access the values you can use `a[ 1 ]` or `a.element( 1 )`. The difference is that `a[ 1 ]` only allows constant values, while `a.element( 1 )` allows the use of dynamic values such as `a.element( index )` where index is a node.

```js
const colors = array( [
	vec3( 1, 0, 0 ),
	vec3( 0, 1, 0 ),
	vec3( 0, 0, 1 )
] );

const greenColor = colors.element( 1 ); // vec3( 0, 1, 0 )
```

Define an array type explicitly:

```js
const a = array( [ 0, 1, 2 ], 'uint' );
const value = a.element( 1 ); // 1u
```

Array fixed size:

```js
const a = array( 'vec3', 2 ); // [ vec3( 0, 0, 0 ), vec3( 0, 0, 0 ) ]
```

Fill an array with a default value:

```js
const a = vec3( 0, 0, 1 ).toArray( 2 ); // [ vec3( 0, 0, 1 ), vec3( 0, 0, 1 ) ]
```

```tsl
import 'scenes/shaderball';
import { array, vec3, int, time } from 'three/tsl';

// Define a constant array of colors in TSL
const colors = array( [
	vec3( 1, 0, 0 ), // Red
	vec3( 0, 1, 0 ), // Green
	vec3( 0, 0, 1 ) // Blue
] );

// Dynamically cycle the index from 0 to 2 using time
const index = int( time.mul( 1.5 ).mod( 3 ) );

// Select the color from the array
const activeColor = colors.element( index );

model.material.colorNode = activeColor;
```

## Struct

Structs allow you to create custom data types with multiple members. They can be used to organize related data in shaders, define structures for attributes and uniforms.

::: api struct( membersLayout, name? ) : Function - Creates a struct type with the specified member layout.
- **membersLayout**: `object` - An object defining the fields and their type strings (e.g., `{ min: 'vec3', max: 'vec3' }`). Members can also be declared as objects to enable WebGPU atomic operations (e.g., `{ x: { type: 'int', atomic: true } }`).
- **name**: `string` - (Optional) The name of the struct type in the generated WGSL/GLSL shader source code. Defaults to `null`.
:::

::: api outputStruct( ...members ) : Node - Creates an output struct node for returning multiple values.
- **members**: `...Node` - The nodes to return as members of the output structure (commonly used in MRT).
:::

Example:

```js
import { struct, vec3 } from 'three/tsl';

// Define a custom struct
const BoundingBox = struct( { min: 'vec3', max: 'vec3' } );

// Create a new instance of the struct
const bb = BoundingBox( vec3( 0 ), vec3( 1 ) ); // style 1
const bb2 = BoundingBox( { min: vec3( 0 ), max: vec3( 1 ) } ); // style 2

// Access the struct members
const min = bb.get( 'min' );

// Assign a new value to a member
min.assign( vec3( - 1, - 1, - 1 ) );

// Define a custom struct with atomic fields
const Cell = struct( {
	x: { type: 'int', atomic: true },
	y: { type: 'int', atomic: true },
	mass: { type: 'int', atomic: true }
} );
```

<code name="structExample" default="true">Struct Showcase</code>

```tsl structExample
import 'scenes/shaderball';
import { struct, vec3 } from 'three/tsl';

// Define a custom struct type
const CustomColor = struct( { r: 'float', g: 'float', b: 'float' } );

// Instantiate the struct
const myColor = CustomColor( 0.1, 0.5, 0.9 );

// Retrieve the components and construct a vec3 color node
const finalColor = vec3( myColor.get( 'r' ), myColor.get( 'g' ), myColor.get( 'b' ) );

model.material.colorNode = finalColor;
```


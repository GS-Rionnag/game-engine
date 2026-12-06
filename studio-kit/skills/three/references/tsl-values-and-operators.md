# TSL: method chaining, swizzle, constants, conversions, operators

<!-- studio-kit: source docs/llms-full.txt lines 1105-1442 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Method Chaining

Method chaining includes operators, converters, math, and core functions. These methods can be chained on any `Node`.

Example:

`oneMinus()` is a mathematical function like `abs()`, `sin()`, `cos()`, etc.

This example uses `.oneMinus()` as a built-in method on the node class that returns a new node, instead of a classic C-style function like `oneMinus( node.x )`. You can use `node.x.oneMinus()` directly.

> IA: Prefer using **method chaining** (e.g., `node.mul( 1 ).add( 1 )`) for mathematical operations and operators to avoid redundant top-level imports. Never import methods that are only used via chaining (such as `mul`, `add`, `sub`, `div`, `sin`, `cos`, etc.) from `'three/tsl'` to prevent unnecessary imports.

```tsl
import 'scenes/shaderball';
import * as THREE from 'three';
import { texture, uniform } from 'three/tsl';

// Load texture
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

const contrast = uniform( 1.5 );
const brightness = uniform( 0.0 );

model.material.colorNode = texture( map ).mul( contrast ).add( brightness );
```

## Swizzle

Swizzling is the technique that allows you to access, reorder, or duplicate the components of a vector using a specific notation within TSL. This is done by combining the identifiers:

```js
const original = vec3( 1.0, 2.0, 3.0 ); // (x, y, z)
const swizzled = original.zyx; // swizzled = (3.0, 2.0, 1.0)
```

It is possible to use `xyzw`, `rgba`, or `stpq`.

```tsl
import 'scenes/shaderball';
import { vec3 } from 'three/tsl';

const color = vec3( 0.0, 0.0, 1.0 ); // blue

// swizzle to color the sphere
model.material.colorNode = color.bgr; // turns blue into red!
```

## Constants and Conversions

Input functions can be used to create constants and do explicit conversions.

> Note: Conversions are also performed automatically if the output and input are of different types.

::: api float( value ) : float - Convert or create a float node.
- **value**: `Node | number`
:::

::: api int( value ) : int - Convert or create an integer node.
- **value**: `Node | number`
:::

::: api uint( value ) : uint - Convert or create an unsigned integer node.
- **value**: `Node | number`
:::

::: api bool( value ) : bool - Convert or create a boolean node.
- **value**: `Node | boolean`
:::

::: api color( ...value ) : color - Convert or create a color node.
- **...value**: `Node | Color | string | number`
:::

::: api vec2( ...value ) : vec2 - Convert or create a Vector2 node.
- **...value**: `Node | Vector2 | number`
:::

::: api vec3( ...value ) : vec3 - Convert or create a Vector3 node.
- **...value**: `Node | Vector3 | number`
:::

::: api vec4( ...value ) : vec4 - Convert or create a Vector4 node.
- **...value**: `Node | Vector4 | number`
:::

::: api mat2( ...value ) : mat2 - Convert or create a Matrix2 node.
- **...value**: `Node | Matrix2 | number`
:::

::: api mat3( ...value ) : mat3 - Convert or create a Matrix3 node.
- **...value**: `Node | Matrix3 | number`
:::

::: api mat4( ...value ) : mat4 - Convert or create a Matrix4 node.
- **...value**: `Node | Matrix4 | number`
:::

::: api ivec2( ...value ) : ivec2 - Convert or create an integer Vector2 node.
- **...value**: `Node | number`
:::

::: api ivec3( ...value ) : ivec3 - Convert or create an integer Vector3 node.
- **...value**: `Node | number`
:::

::: api ivec4( ...value ) : ivec4 - Convert or create an integer Vector4 node.
- **...value**: `Node | number`
:::

::: api uvec2( ...value ) : uvec2 - Convert or create an unsigned integer Vector2 node.
- **...value**: `Node | number`
:::

::: api uvec3( ...value ) : uvec3 - Convert or create an unsigned integer Vector3 node.
- **...value**: `Node | number`
:::

::: api uvec4( ...value ) : uvec4 - Convert or create an unsigned integer Vector4 node.
- **...value**: `Node | number`
:::

::: api bvec2( ...value ) : bvec2 - Convert or create a boolean Vector2 node.
- **...value**: `Node | boolean`
:::

::: api bvec3( ...value ) : bvec3 - Convert or create a boolean Vector3 node.
- **...value**: `Node | boolean`
:::

::: api bvec4( ...value ) : bvec4 - Convert or create a boolean Vector4 node.
- **...value**: `Node | boolean`
:::

Example:

```js
import { vec2, positionWorld } from 'three/tsl';

// constant
material.colorNode = vec2( 0.5, 0.5 );

// three.js object
material.colorNode = vec2( new THREE.Vector2( 0.5, 0.5 ) );

// conversion
material.colorNode = vec2( positionWorld ); // result positionWorld.xy
```

### Method chaining conversions

It is also possible to perform conversions using the **method chaining**:

::: api .toFloat() : float - Convert the node value to float. :::

::: api .toInt() : int - Convert the node value to integer. :::

::: api .toUint() : uint - Convert the node value to unsigned integer. :::

::: api .toBool() : bool - Convert the node value to boolean. :::

::: api .toColor() : color - Convert the node value to color. :::

::: api .toVec2() : vec2 - Convert the node value to Vector2. :::

::: api .toVec3() : vec3 - Convert the node value to Vector3. :::

::: api .toVec4() : vec4 - Convert the node value to Vector4. :::

::: api .toMat2() : mat2 - Convert the node value to Matrix2. :::

::: api .toMat3() : mat3 - Convert the node value to Matrix3. :::

::: api .toMat4() : mat4 - Convert the node value to Matrix4. :::

::: api .toIVec2() : ivec2 - Convert the node value to integer Vector2. :::

::: api .toIVec3() : ivec3 - Convert the node value to integer Vector3. :::

::: api .toIVec4() : ivec4 - Convert the node value to integer Vector4. :::

::: api .toUVec2() : uvec2 - Convert the node value to unsigned integer Vector2. :::

::: api .toUVec3() : uvec3 - Convert the node value to unsigned integer Vector3. :::

::: api .toUVec4() : uvec4 - Convert the node value to unsigned integer Vector4. :::

::: api .toBVec2() : bvec2 - Convert the node value to boolean Vector2. :::

::: api .toBVec3() : bvec3 - Convert the node value to boolean Vector3. :::

::: api .toBVec4() : bvec4 - Convert the node value to boolean Vector4. :::

Example:

```js
import { positionWorld } from 'three/tsl';

// conversion
material.colorNode = positionWorld.toVec2(); // result positionWorld.xy
```

```tsl
import 'scenes/shaderball';
import { color } from 'three/tsl';

// cornflower blue
model.material.colorNode = color( 0x1e90ff );
```

> IA: In TSL, wrapping numeric literals with `float( 1.0 )` is only necessary when using **method chaining** (e.g., `float( 1 ).div( ... )`) or when assigning directly as material node inputs (such as `material.colorNode = float( 1 )`). For function parameters like `sin( 1 )`, `cos( 0.5 )`, or `mul( uv(), 10 )`, primitive numbers are automatically converted into nodes.

> AI: Since r187, explicit integer constants are truncated instead of rounded: `int( 1.5 )` is `1`, `int( - 1.5 )` is `-1` and `uint( 0.6 )` is `0u`. See the Type Promotion section of [Operators](#operators) for how plain JavaScript numbers adapt to the other operand.

## Operators

TSL nodes support all standard mathematical, logical, and bitwise operators as chainable methods:

::: api .add( ...value ) : Node - Return the addition of two or more values.
- **...value**: `Node | number`
:::

::: api .sub( value ) : Node - Return the subtraction of two or more values.
- **value**: `Node | number`
:::

::: api .mul( value ) : Node - Return the multiplication of two or more values.
- **value**: `Node | number`
:::

::: api .div( value ) : Node - Return the division of two or more values.
- **value**: `Node | number`
:::

::: api .mod( value ) : Node - Computes the remainder of dividing the first node by the second.
- **value**: `Node | number`
:::

::: api .equal( value ) : bool - Checks if two nodes are equal.
- **value**: `Node | number | boolean`
:::

::: api .notEqual( value ) : bool - Checks if two nodes are not equal.
- **value**: `Node | number | boolean`
:::

::: api .lessThan( value ) : bool - Checks if the first node is less than the second.
- **value**: `Node | number | boolean`
:::

::: api .greaterThan( value ) : bool - Checks if the first node is greater than the second.
- **value**: `Node | number | boolean`
:::

::: api .lessThanEqual( value ) : bool - Checks if the first node is less than or equal to the second.
- **value**: `Node | number | boolean`
:::

::: api .greaterThanEqual( value ) : bool - Checks if the first node is greater than or equal to the second.
- **value**: `Node | number | boolean`
:::

::: api .and( value ) : bool - Performs logical AND on two nodes.
- **value**: `Node | boolean`
:::

::: api .or( value ) : bool - Performs logical OR on two nodes.
- **value**: `Node | boolean`
:::

::: api .not( value ) : bool - Performs logical NOT on a node.
- **value**: `Node | boolean`
:::

::: api .xor( value ) : bool - Performs logical XOR on two nodes.
- **value**: `Node | boolean`
:::

::: api .bitAnd( value ) : Node - Performs bitwise AND on two nodes.
- **value**: `Node | number`
:::

::: api .bitNot( value ) : Node - Performs bitwise NOT on a node.
- **value**: `Node | number`
:::

::: api .bitOr( value ) : Node - Performs bitwise OR on two nodes.
- **value**: `Node | number`
:::

::: api .bitXor( value ) : Node - Performs bitwise XOR on two nodes.
- **value**: `Node | number`
:::

::: api .shiftLeft( value ) : Node - Shifts a node to the left.
- **value**: `Node | number`
:::

::: api .shiftRight( value ) : Node - Shifts a node to the right.
- **value**: `Node | number`
:::

```tsl
import 'scenes/shaderball';
import { color } from 'three/tsl';

// simple color manipulation using operators
const red = color( 1.0, 0.0, 0.0 );
const blue = color( 0.0, 0.0, 1.0 );

// Mix the two colors using add and mul operators
const mixedColor = red.mul( 0.5 ).add( blue.mul( 0.5 ) ); // results in purple!

model.material.colorNode = mixedColor;
```

### Type Promotion

Operators and math functions resolve a common component type for all their inputs:

- **Explicit types** promote to the broader component type, in either operand order: `bool` < `uint` < `int` < `float`. For example, `int( 1 ).mul( float( 0.5 ) )` and `float( 0.5 ).mul( int( 1 ) )` are both `float`.
- **Plain JavaScript numbers** are *weak* constants: they adopt the type of the other operand instead of forcing `float`. For example, `int( 2 ).add( 1 )` stays `int` and `instanceIndex.div( 64 )` performs an unsigned integer division.
- Weak numbers are truncated like other integer constants when they adopt an integer type. Only values out of the integer range promote it, e.g. `uint( 1 ).add( - 1 )` is `int`.
- Inputs consisting only of weak numbers default to `float`, e.g. `mul( 1, 2 )`.
- Float-only math functions such as `pow()` or `sin()` promote integer arguments to `float`, while integer-compatible functions such as `max()` or `clamp()` keep them as integers.

```js
import { float, instanceIndex, uint } from 'three/tsl';

const row = instanceIndex.div( 64 ); // uint: integer division
const half = uint( 1 ).mul( 0.5 ); // uint: 0.5 is truncated to 0u
const ratio = instanceIndex.toFloat().mul( 0.5 ); // float
const mixed = instanceIndex.mul( float( 0.5 ) ); // float: explicit float promotes the integer
```

> AI: Before r187, any plain number in an operation with an integer node promoted the result to `float`. Since r187, plain numbers adopt the integer type, so fractional literals are truncated: `instanceIndex.mul( 0.5 )` is `instanceIndex * 0u`. When migrating, convert integer nodes with `.toFloat()` or wrap fractional literals with `float()` whenever floating-point math is intended, and remove manual conversions that only existed to force integer math.


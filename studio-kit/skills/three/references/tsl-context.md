# TSL: context, setName, uniformFlow, override, isolate, sub-builds

<!-- studio-kit: source docs/llms-full.txt lines 6651-7168 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Context Flow

## Context

In TSL, `ContextNode` is a cascading configuration and environment system that flows downward through the node graph (Abstract Syntax Tree) during compilation.

It allows materials, render passes, and individual sub-graphs to inject configuration parameters, override global behaviors (such as UV coordinates, shadow sampling, or ambient occlusion), and assign custom variable names without modifying the underlying nodes.

<code name="contextExample" default="true">Context Showcase</code>

::: api context( nodeOrValue, value ) : ContextNode - Wraps a node with contextual dictionary data that flows downward to all child nodes during compilation.
- **nodeOrValue**: `Node | Object` - The target node to wrap, or the context dictionary object if creating a standalone context wrapper.
- **value**: `Object` - Key-value dictionary containing contextual parameters and hooks.
:::

::: api .context( value ) : ContextNode - Method chaining helper to wrap the current node expression with contextual data. :::

### Context Properties

::: api getUV : Function - Callback `( builder ) => Node` to override the UV coordinate used by all textures and UV-dependent nodes in the active sub-tree. :::

::: api getShadow : Function - Callback `( { light, shadowColorNode } ) => Node` to customize or filter shadow calculations across the contextual sub-tree. :::

::: api getAO : Function - Callback `( inputNode, { material } ) => Node` to customize or modulate ambient occlusion evaluation across the sub-tree. :::

::: api getAttribute : Function - Callback `( name, builder ) => Node | null` that provides the values of geometry attributes (e.g. `'uv'`, `'normal'`) in the sub-tree, like an override. Useful when vertices are pulled from storage buffers or the surface is reconstructed per fragment. Return the same node for the same attribute, or `null` to keep the geometry attribute. :::

::: api getTextureGradient : Function - Callback `( textureNode, builder ) => [ dUVdx, dUVdy ] | null` that provides analytic UV gradients for textures sampled with the default UV, without an explicit `level`, `bias` or `grad`. The texture matrix is applied to the gradients automatically. :::

### Context Hierarchy Cascade

Context configuration flows downward from the highest level of the rendering engine down to individual node expressions:

```mermaid
flowchart TD
    Renderer["<b>WebGPURenderer</b><br/><small><code>renderer.contextNode</code><br/>Global scene context</small>"]
    Pass["<b>RenderPipeline / PassNode</b><br/><small><code>pass.contextNode</code><br/>Per-pass context</small>"]
    Material["<b>NodeMaterial</b><br/><small><code>material.contextNode</code><br/>Material-wide context</small>"]
    SubGraph["<b>ContextNode / Sub-Graph</b><br/><small><code>node.context( { ... } )</code><br/>Scoped expression context</small>"]
    Target["<b>Target Nodes</b><br/><small>Inherit and evaluate within active context</small>"]

    Renderer --> Pass
    Pass --> Material
    Material --> SubGraph
    SubGraph --> Target
```

#### Overriding UVs for All Child Textures
Assigning `getUV` to `material.contextNode` or wrapping an expression automatically redirects texture sampling across the entire sub-tree:

```js
import * as THREE from 'three';
import { uv, vec2, time, texture } from 'three/tsl';

const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// Dynamic animated and scaled UV coordinates
const animatedUV = uv().mul( 3.0 ).add( vec2( time.mul( 0.2 ), 0.0 ) );

// All textures in this material automatically use animatedUV instead of standard uv()
material.contextNode = material.context( {
	getUV: () => animatedUV
} );

material.colorNode = texture( map );
```

```tsl contextExample
import 'scenes/shaderball';
import * as THREE from 'three';
import { uv, time, texture, vec2 } from 'three/tsl';

// Load texture map
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

// 1. Custom animated and scaled UV coordinates
const animatedUV = uv().mul( 3.0 ).add( vec2( time.mul( 0.2 ), 0.0 ) );

// 2. Wrap material context to redirect getUV for all textures across the material
model.material.contextNode = uv().context( {
	getUV: () => animatedUV
} );

// 3. Texture sampling automatically inherits the contextual animated UVs
model.material.colorNode = texture( map );
model.material.roughness = 0.2;
model.material.metalness = 0.5;
```

## setName

In TSL, **`setName()`** (and `.setName()`) assigns an explicit, readable identifier name to a node expression in the generated shader source code (WGSL or GLSL).

By default, `NodeBuilder` names intermediate variables with auto-incrementing identifiers (e.g. `nodeVar0`, `nodeVar1`, `nodeVar2`). Using `setName()` makes compiled shaders clean, self-documenting, and easy to inspect in browser developer tools (such as Chrome WebGPU DevTools, Spector.js, or RenderDoc).

<code name="setNameExample" default="true">Named Variables Showcase</code>

::: api setName( node, name ) : ContextNode - Assigns an explicit variable name to a node in the generated shader code.
- **node**: `Node` - The target node to assign an identifier name.
- **name**: `string` - The identifier name to emit in the compiled shader.
:::

::: api .setName( name ) : ContextNode - Method chaining helper to assign an explicit variable name to the current node expression. :::

### Generated Code Comparison

```js
import { uniform, color } from 'three/tsl';

// 1. Without setName: NodeBuilder generates generic uniform identifiers
const speedA = uniform( 2.0 );
// Emits uniform buffer member: nodeUniform0: f32

// 2. With setName: NodeBuilder emits clear, self-documenting uniform names
const speedB = uniform( 2.0 ).setName( 'waveSpeed' );
// Emits uniform buffer member: waveSpeed: f32

const glowColor = uniform( color( 0x00f0ff ) ).setName( 'glowColor' );
// Emits uniform buffer member: glowColor: vec3<f32>
```

> AI: `label()` was previously used for this purpose and is deprecated in favor of `setName()`.

```tsl setNameExample
import 'scenes/shaderball';
import { uniform, color, positionLocal, time } from 'three/tsl';

// Define explicit named uniforms for shader inspection
const speed = uniform( 2.0 ).setName( 'waveSpeed' );
const frequency = uniform( 10.0 ).setName( 'waveFrequency' );
const glowColor = uniform( color( 0x00f0ff ) ).setName( 'glowColor' );
const baseColor = uniform( color( 0x070b1a ) ).setName( 'baseColor' );

// Named intermediate calculation
const wave = positionLocal.y.mul( frequency ).add( time.mul( speed ) ).sin().abs().setName( 'wavePattern' );

model.material.colorNode = baseColor.add( glowColor.mul( wave ) );
model.material.roughness = 0.2;
model.material.metalness = 0.8;
model.material.emissiveNode = glowColor.mul( wave.pow( 2.0 ) );
```

## uniformFlow

In modern graphics APIs like **WebGPU (WGSL)**, operations that rely on implicit screen-space derivatives (such as `fwidth()`, `dFdx()`, `dFdy()`, or mipmapped texture sampling) require execution within **Uniform Control Flow**.

On the GPU, derivatives are calculated by comparing values between adjacent 2×2 fragment pixels (quads). When calculations with derivatives are placed inside a divergent conditional branch (where adjacent pixels take different execution paths), neighboring quad threads become desynchronized, causing corrupted derivatives and visual artifacts along the boundary.

`uniformFlow( node )` (or `.uniformFlow()`) forces `NodeBuilder` to evaluate all expressions in the root uniform scope across all threads *before* selecting the result.

<code name="uniformFlowExample" default="true">Uniform Flow Showcase</code>

::: api uniformFlow( node ) : ContextNode - Enforces that all child node dependencies execute strictly within uniform control-flow paths.
- **node**: `Node` - The node whose dependencies must evaluate in uniform control flow.
:::

::: api .uniformFlow() : ContextNode - Method chaining helper to enforce uniform control-flow execution on the current node expression. :::

### Example

Conditionals compile into dynamic `if/else` branching (evaluated locally). When inside a `uniformFlow()`, the code uses native `select()`, executing both branches instead of only one.

```js
// 1. Without uniformFlow(): emits dynamic if/else branching
const resultA = select( condition, valueA, valueB );

// 2. With uniformFlow(): evaluates both branches uniformly before selecting
const resultB = select( condition, valueA, valueB ).uniformFlow();
```

> Important: Because `uniformFlow()` evaluates both branches unconditionally to maintain quad thread synchronization, it can impact performance if the branches involve heavy math or expensive texture lookups.

```tsl uniformFlowExample
import 'scenes/plane';
import { uv, time, select, fwidth, color, float, fract } from 'three/tsl';

// 1. Dynamic animated division boundary across the plane
const splitPos = time.mul( 0.4 ).sin().mul( 0.3 ).add( 0.5 );
const condition = uv().x.greaterThan( splitPos );

// 2. Anti-aliased procedural stripe pattern that relies on fwidth() derivatives
const stripePattern = ( scale ) => {

	const coord = uv().mul( scale );
	const f = fract( coord.x );
	const fw = fwidth( coord.x ); // Screen-space derivative across neighbor pixels in 2x2 quad
	return f.div( fw.mul( 100.0 ) ).clamp( 0.0, 1.0 );

};

const patternA = stripePattern( float( 10.0 ) );
const patternB = stripePattern( float( 25.0 ) );

const cyan = color( 0x00f0ff ).mul( patternA );
const magenta = color( 0xff0055 ).mul( patternB );

// 3. select() with uniformFlow():
// - WITH uniformFlow(): quad threads evaluate derivatives synchronously in uniform scope (clean boundary)
// - WITHOUT uniformFlow(): quad threads diverge across the split, corrupting the derivative along the boundary seam
const finalColor = select( condition, cyan, magenta ).uniformFlow();

// 4. Assign to plane material
plane.material.colorNode = finalColor.debug();
```

## Builtin Context

TSL provides pre-built context helpers such as **`builtinAOContext()`** and **`builtinShadowContext()`** to quickly modify ambient occlusion and lighting shadow behavior across a material or node sub-graph without manually writing custom `getAO` or `getShadow` context handler objects.

::: api builtinAOContext( aoNode, node? ) : ContextNode - Intercepts `getAO` to modulate ambient occlusion for non-transparent materials by `aoNode`.
- **aoNode**: `Node` - The ambient occlusion node to multiply.
- **node**: `Node` - (Optional) Node expression to wrap with this AO context. Defaults to `null`.
:::

::: api .builtinAOContext( aoNode ) : ContextNode - Method chaining helper to wrap the current node expression with a built-in AO context. :::

::: api builtinShadowContext( shadowNode, light, node? ) : ContextNode - Intercepts `getShadow` to modulate the shadow color of a specific light by `shadowNode`.
- **shadowNode**: `Node` - The shadow modulation node.
- **light**: `Light` - The target light whose shadow should be modulated.
- **node**: `Node` - (Optional) Node expression to wrap with this shadow context. Defaults to `null`.
:::

::: api .builtinShadowContext( shadowNode, light ) : ContextNode - Method chaining helper to wrap the current node expression with a built-in shadow context. :::

### Example

```js
import { builtinAOContext } from 'three/tsl';

// Modulate global ambient occlusion and shadow for the material
myPass.contextNode = builtinAOContext( screenSpaceAO ).builtinShadowContext( screenSpaceShadow, dirLight );
```

## Override Node

In TSL, **`overrideNode`** (and `overrideNodes`) provides a mechanism to dynamically intercept and substitute specific target nodes within a node sub-graph, material, or pass during compilation.

This acts as dynamic dependency injection for shaders, allowing you to replace fundamental inputs (such as `positionLocal`, `positionView`, `normalView`, or `positionViewDirection`) without modifying or duplicating existing node graphs.

<code name="overridePosition" default="true">Override position</code>

::: api overrideNode( targetNode, callbackOrNode ) : OverrideContextNode - Overrides a single target node during compilation within a contextual flow.
- **targetNode**: `Node` - The target node to intercept and replace.
- **callbackOrNode**: `Function | Node` - A callback `(builder) => Node` returning the replacement, or the replacement `Node` directly.
:::

::: api overrideNodes( overrides, flowNode?, shaderStage? ) : OverrideContextNode - Overrides multiple target nodes simultaneously during compilation.
- **overrides**: `Array<[Node, Function | Node]> | Map<Node, Function | Node>` - Map or array of pairs mapping target nodes to their respective replacement callbacks or nodes.
- **flowNode**: `Node` - (Optional) The node whose context should be modified. Defaults to `null`.
- **shaderStage**: `string` - (Optional) The shader stage the overrides apply to (`'vertex'` or `'fragment'`). Defaults to `null` (all stages). With `'fragment'`, all varyings of the context are evaluated in the fragment stage, e.g. if the surface is reconstructed per fragment.
:::

```js
// Override a single node
material.contextNode = overrideNode( positionLocal, () => positionLocal.add( vec3( 1, 0, 0 ) ) );

// Override multiple nodes
material.contextNode = overrideNodes( [
	[ positionView, customPositionView ],
	[ normalView, customNormalView ]
] );
```

::: api .overrideNode( targetNode, callbackOrNode ) : OverrideContextNode - Method chaining helper to override a single target node for a specific node expression. :::

::: api .overrideNodes( overrides, shaderStage? ) : OverrideContextNode - Method chaining helper to override multiple target nodes for a specific node expression. :::

### Compilation Flow

When `OverrideContextNode` wraps a node expression, `NodeBuilder` intercepts references to the target node during compilation and evaluates the replacement node instead.

### Common Use Cases

#### 1. Material-Wide Input Substitution
Assigning an override to `material.contextNode` replaces the target node across all stages (vertex and fragment) of that material:

```js
// Displaces vertex positions and keeps fragment calculations in sync
material.contextNode = overrideNode( positionLocal, () => positionLocal.add( normalLocal.mul( wave ) ) );
```

#### 2. Deferred Rendering (G-Buffer Resolve)
In deferred rendering, standard lighting materials require view-space positions and normals. Instead of scene geometry, `overrideNodes()` redirects the material to sample G-Buffer MRT textures:

```js
// Resolve pass: standard lighting material evaluating from G-Buffer textures
resolveMaterial.contextNode = overrideNodes( [
	[ positionView, gBufferPositionView ],
	[ positionViewDirection, gBufferPositionView.negate().normalize() ],
	[ normalView, gBufferNormalView ]
] );
```

If the overrides only make sense per fragment, pass the shader stage so the vertex stage keeps the original nodes:

```js
// Overrides only apply in the fragment stage, varyings of the context are evaluated per fragment
resolveMaterial.contextNode = overrideNodes( [
	[ positionView, gBufferPositionView ],
	[ normalView, gBufferNormalView ]
], null, 'fragment' );
```

#### 3. Scoped Sub-Graph Substitution
Calling `.overrideNode()` on a specific node expression restricts the override strictly to that sub-tree:

<code name="subGraphOverride">Sub-graph override</code>

```js
// Base stripe sub-graph along the Y-axis (horizontal)
const stripe = positionLocal.y.mul( 14.0 ).sin().abs();

// Branch 1: Standard horizontal stripes
const branch1 = color( 0x00ffff ).mul( stripe ).isolate();

// Branch 2: Rotated 90° into vertical stripes via swizzling (.yxz)
const branch2 = color( 0xff8800 ).mul(
	stripe.overrideNode( positionLocal, () => positionLocal.yxz )
).isolate();

// Unify both branches into a cross-hatched grid
material.colorNode = branch1.add( branch2 );
```

> Note: To evaluate the exact same node multiple times under different contextual parameters in the same graph, use [.isolate()](#isolate) to prevent cache reuse.

```tsl overridePosition
import 'scenes/shaderball';
import { overrideNode, positionLocal, normalLocal, time, color } from 'three/tsl';

model.material.colorNode = color( 0x0077ff );
model.material.roughness = 0.5;
model.material.metalness = 0.0;

// Override positionLocal dynamically across the material context
model.material.contextNode = overrideNode( positionLocal, () => {

	// Safe to reference positionLocal inside the callback without infinite recursion
	const wave = positionLocal.y.mul( 10.0 ).add( time.mul( 3.0 ) ).sin().mul( 0.08 );

	return positionLocal.add( normalLocal.mul( wave ) );

} );
```

```tsl subGraphOverride
import 'scenes/shaderball';
import { color, positionLocal, time } from 'three/tsl';

// Base stripe pattern computed along the Y-axis (horizontal stripes)
const stripe = positionLocal.y.mul( 14.0 ).add( time.mul( 2.0 ) ).sin().abs();

// Branch 1: Evaluates stripe with standard positionLocal (Horizontal stripes)
const branch1 = color( 0x00ffff ).mul( stripe ).isolate();

// Branch 2: Swaps coordinates (.yxz) to rotate the pattern 90° into vertical stripes
const branch2 = color( 0xff8800 ).mul(
	stripe.overrideNode( positionLocal, () => positionLocal.yxz )
).isolate();

// Unify: Combines horizontal and vertical stripes into a glowing grid
model.material.colorNode = branch1.add( branch2 );
```

## Isolate

By default, TSL automatically caches node evaluations. If you use the same node in multiple places, TSL builds it once and reuses the result to avoid redundant GPU calculations.

However, if you want to evaluate the **same node** under different parameters (such as sampling a texture at different UV scales or offsets with `.context()`), the default caching will return the first evaluation and ignore your changes.

`isolate( node )` or `.isolate()` tells TSL to create an **isolated cache scope**, forcing the node to be evaluated fresh without reusing or overwriting existing cache data.

::: api isolate( node ) : IsolateNode - Creates an isolated cache wrapper for a node.
- **node**: `Node` - The node whose evaluation cache should be isolated.
:::

::: api .isolate() : IsolateNode - Method chaining helper to create an isolated cache wrapper.
:::

### Caching vs Isolate

```mermaid
flowchart TD
    Node["<b>Base Node</b><br/><small>Shared node graph</small>"]
    Call1["<b>1st Call</b><br/><small>Initial build & cached</small>"]
    Call2["<b>2nd Call</b><br/><small>Subsequent evaluation</small>"]
    Call2A["<code>node.context( ... )</code><br/><small>Reuses 1st cache</small>"]
    Call2B["<code>node.isolate().context( ... )</code><br/><small>Fresh isolated scope</small>"]

    Node --> Call1
    Call1 --> Call2
    Call2 -->|"Standard"| Call2A
    Call2 -->|"Isolated"| Call2B
```

### When to Use

Use `isolate()` whenever you need to recreate or re-evaluate a node's code flow under a different context. Because TSL caches and reuses previously built expressions by default, wrapping a node with `.isolate()` allows its entire sub-graph to be built fresh in a separate scope—enabling you to safely apply new contextual parameters.

```tsl
import 'scenes/shaderball';
import * as THREE from 'three';
import { texture, uv, vec2, time } from 'three/tsl';

// Load base texture map
const map = new THREE.TextureLoader().load( '../examples/textures/uv_grid_opengl.jpg' );
map.wrapS = THREE.RepeatWrapping;
map.wrapT = THREE.RepeatWrapping;

const textureNode = texture( map );

// Sample the same textureNode with different UV coordinates using .isolate()
const sampleLayer = ( scale, offset ) => {

	return textureNode.isolate().context( {
		getUV: () => uv().mul( scale ).add( offset )
	} );

};

// Base texture layer with slow horizontal drift
const baseLayer = sampleLayer( 1.0, vec2( time.mul( 0.05 ), 0.0 ) );

// Detail texture layer with 4x scaling and vertical drift
const detailLayer = sampleLayer( 4.0, vec2( 0.0, time.mul( 0.1 ) ) );

// Composite layers together on the shaderball material
const composite = baseLayer.rgb.mul( detailLayer.rgb.add( 0.3 ) );

model.material.colorNode = composite;
model.material.roughnessNode = detailLayer.r.mul( 0.4 );
```

## Sub-Builds

Calling `.once()` on a `Fn()` creates a **singleton function**: TSL evaluates it once and reuses the result across your shader graph.

**Sub-Builds** solve this by creating scoped compilation layers (like `'POSITION'` or `'NORMAL'`). Passing `.once( [ 'POSITION' ] )` tells TSL to maintain a separate cache for that specific stage instead of reusing a single global value.

::: api fn.once( subBuilds? ) : FunctionNode - Configures a TSL function, `fn`, to execute and cache its output node once per build, with optional isolated caching across specified sub-build layers.
- **subBuilds**: `Array<string>` - (Optional) Array of sub-build layer names (e.g. `[ 'NORMAL', 'VERTEX' ]`) under which the function is cached independently. Defaults to `null`.
:::

::: api subBuild( node, name, type? ) : SubBuildNode - Wraps a node to be built within an isolated sub-build scope (e.g. `'VERTEX'`, `'NORMAL'`, `'POSITION'`).
- **node**: `Node` - The target node to evaluate inside the sub-build layer.
- **name**: `string` - The name of the sub-build compilation layer.
- **type**: `string` - (Optional) The output type of the node. Defaults to `null`.
:::

::: api builder.getSubBuildProperty( property?, node? ) : string - Returns a sub-build prefixed property or varying identifier (e.g. `'POSITION_v_positionWorld'`).
- **property**: `string` - (Optional) The base property or varying name to prefix. Defaults to `''`.
- **node**: `Node` - (Optional) Target node used to resolve the closest sub-build scope. Defaults to `null`.
:::

### How `positionWorld` Works

Here is the core implementation of `positionWorld` in Three.js:

```js
export const positionWorld = /*@__PURE__*/ ( Fn( ( builder ) => {

	return modelWorldMatrix.mul( positionLocal ).xyz.toVarying( builder.getSubBuildProperty( 'v_positionWorld' ) );

}, 'vec3' ).once( [ 'POSITION' ] ) )();
```

When `positionWorld` is used in both `material.positionNode` and `material.colorNode`, TSL manages the compilation flow through sub-builds:

1. `material.positionNode`: Runs inside the `'POSITION'` sub-build. `positionWorld` evaluates in the vertex stage and caches it under `'POSITION'` as `'POSITION_v_positionWorld'`.
2. `material.colorNode`: Runs in the default fragment scope. Because `positionWorld` is only cached for `'POSITION'`, TSL evaluates it again for the fragment stage and outputs `'v_positionWorld'`.

```mermaid
flowchart TD
    FnCall["<b>positionWorld</b><br/><small><code>.once( [ 'POSITION' ] )</code></small>"]
    PosScope["<b>material.positionNode</b><br/><small>Vertex Stage<br/><code>POSITION_v_positionWorld</code></small>"]
    FragScope["<b>material.colorNode</b><br/><small>Fragment Stage<br/><code>v_positionWorld</code></small>"]

    FnCall -->|"Inside positionNode"| PosScope
    FnCall -->|"Inside colorNode"| FragScope
```

<code name="positionWorldSubBuildExample" default="true">Sub-Builds Showcase</code>

```tsl positionWorldSubBuildExample
import 'scenes/shaderball';
import { positionLocal, positionWorld, normalLocal, time, color } from 'three/tsl';

// 1. Modify vertex positions using world coordinates
const wave = positionWorld.y.mul( 6.0 ).add( time.mul( 2.5 ) ).sin().mul( 0.08 );
model.material.positionNode = positionLocal.add( normalLocal.mul( wave ) );

// 2. Color surface based on the resulting world coordinates in fragment stage
const waveFactor = positionWorld.y.mul( 6.0 ).add( time.mul( 2.5 ) ).sin().mul( 0.5 ).add( 0.5 );
const waveColor = color( 0x00aaff ).mix( color( 0xff0066 ), waveFactor );

model.material.colorNode = waveColor;
model.material.roughness = 0.2;
```

### Sub-Build API Reference

| API | Type | Description |
| :--- | :--- | :--- |
| `Fn( function ).once( subBuilds )` | Method | Caches function evaluation per shader build, partitioned by `subBuilds` array. |
| `subBuild( node, name, type )` | Node Function | Wraps a node to be evaluated within an isolated sub-build scope. |
| `builder.subBuildFn` | Property | Identifies the active sub-build layer name currently executing. |
| `builder.getSubBuildProperty( prop, node )` | Method | Returns a sub-build prefixed identifier (e.g. `'POSITION_v_positionWorld'`). |

#### Related
- [Isolate](#isolate)
- [Context](#context)
- [Function](tsl-functions.md#function)
- [Shader Stages](tsl-shader-stages-and-compute.md#shader-stages)


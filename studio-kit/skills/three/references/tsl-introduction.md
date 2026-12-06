# TSL: introduction, architecture and philosophy

<!-- studio-kit: source docs/llms-full.txt lines 269-883 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

# TSL (Three.js Shading Language) - Complete Reference

## Introduction

## Welcome

An Approach to Productive and Maintainable Shader Creation.

TSL (Three.js Shading Language) is the new shader standard for Three.js, built to support the rendering capabilities introduced by WebGPU. It allows shader logic to be written in JavaScript and structured through a flexible node-based system, enabling advanced rendering workflows, compute operations, improved GPU integration, and compatibility across different graphics backends.

- **Node-System Power**: Built entirely on top of Three.js's Node system, TSL creates a dynamic graph of operations. Going beyond a standard GPU program, nodes have direct control over the renderer itself, enabling CPU-side setup, dynamic render target allocations, and custom pipeline orchestration directly from the shading graph.

- **Improved Productivity**: Write modular, reusable shader functions, import them like regular JS modules, and enjoy full IDE autocomplete and instant feedback.

- **Easier Maintenance**: Instead of relying on fragile string concatenation, TSL provides structured node expressions that are easier to understand, reuse, and refactor. Its component-based architecture allows you to maintain, update, and modify individual parts of the shader and pipeline independently, avoiding variable and layout collisions.

- **Future-Proof Portability**: TSL is backend-agnostic, compiling automatically to WebGPU (WGSL) or WebGL (GLSL) behind the scenes, ensuring your visuals run everywhere.

<!-- studio-kit: removed the 'Projects Using TSL' and 'User Testimonials' blocks (YouTube/X links only; the studio has no network) -->

## Why TSL?

Creating shaders has always been an advanced step for most developers; many game developers have never created shader code from scratch. The shader graph solution adopted today by the industry has allowed developers more focused on dynamics to create the necessary graphic effects to meet the demands of their projects.

The aim of the project is to create an easy-to-use environment for shader creation. Even if for this we need to create complexity behind it, this happened initially with Renderer and now with the TSL.

Other benefits of TSL, besides simplifying shader creation, include remaining **renderer-agnostic**, while all the complexity of a material can be modularized and benefit from **tree shaking** without breaking during the process.

### Example

A **detail map** makes things look more real in games. It adds tiny details like cracks or bumps to surfaces. In this example we will scale uv to improve details when seen up close and multiply with a base texture.

#### Old

This is how we would achieve that using `.onBeforeCompile()`:

```js
const material = new THREE.MeshStandardMaterial();
material.map = colorMap;
material.onBeforeCompile = ( shader ) => {

	shader.uniforms.detailMap = { value: detailMap };

	let token = '#define STANDARD';

	let insert = /* glsl */`
		uniform sampler2D detailMap;
	`;

	shader.fragmentShader = shader.fragmentShader.replace( token, token + insert );

	token = '#include <map_fragment>';

	insert = /* glsl */`
		diffuseColor *= texture2D( detailMap, vMapUv * 10.0 );
	`;

	shader.fragmentShader = shader.fragmentShader.replace( token, token + insert );

};
```

Any simple change beyond this makes code increasingly complicated using `.onBeforeCompile()`. The result in the community is countless parametric materials that cannot interoperate and need to be updated periodically to remain operational, limiting the ability to create unique materials by reusing modular components.

#### New

With TSL the code would look like this:

```js
import { texture, uv } from 'three/tsl';

const detail = texture( detailMap, uv().mul( 10 ) );

const material = new THREE.MeshStandardNodeMaterial();
material.colorNode = texture( colorMap ).mul( detail );
```

TSL is also capable of encoding code into different outputs such as WGSL/GLSL - WebGPU/WebGL, in addition to optimizing the shader graph automatically and through code that can be inserted within each Node. This allows the developer to focus on productivity and leave the graphical management part to the Node System.

Another important feature of a graph shader is that we will no longer need to care about the sequence in which components are created, because the Node System will only declare and include it once.

Let's say that you import positionWorld into your code, even if another component uses it, the calculations performed to obtain positionWorld will only be performed once, as is the case with any other node such as: normalWorld, modelPosition, etc.

## Architecture

All TSL components extend from the `Node` class. A `Node` can communicate with other nodes, value conversions can be automatic or manual, and a `Node` can receive the output value expected by the parent `Node` and modify its own output snippet. It's possible to modularize them using tree shaking in the shader construction process. The `Node` has access to contextual information such as geometry, material, renderer, and graphics backend, which can influence the type and value of its output.

The main class responsible for creating the code and pipeline configuration is `NodeBuilder`. This class can be extended to any output programming language, so you can use TSL for a third language if you wish. Currently, `NodeBuilder` has two concrete implementations: `WGSLNodeBuilder` for WebGPU and `GLSLNodeBuilder` for WebGL2.

Beyond generating shader source code, `NodeBuilder` orchestrates GPU memory allocation and pipeline layouts: GPU buffers (uniform buffers, storage buffers, and attributes) can be dedicated per-object or shared across multiple materials and passes, avoiding redundant GPU memory allocations and state transitions.

### Compilation Process

The build process is based on three pillars: setup, analyze and generate.

```mermaid
flowchart TD
    subgraph TSL["TSL"]
        Graph["<b>Node Graph (AST)</b><br/><small>JavaScript Objects</small>"]
    end

    subgraph Material["Node Material"]
        Inputs["<b>Material Inputs</b><br/><small><code>colorNode, opacityNode, ...</code></small>"]
    end

    subgraph Phases["Node Builder (Target Backend)"]
        Setup["<b>Setup</b><br/><small><code>node.setup( builder )</code></small>"]
        Analyze["<b>Analyze</b><br/><small><code>node.analyze( builder )</code></small>"]
        Generate["<b>Generate</b><br/><small><code>node.generate( builder, output )</code></small>"]
        Setup --> Analyze --> Generate
    end

    subgraph Buffers["GPU Buffers"]
        BufferItems["<b>Uniforms & Storage Buffers</b><br/><small>Dedicated or Shared Buffers</small>"]
    end

    subgraph Bindings["GPU Bindings"]
        direction TB
        Attributes["<b>Attributes</b><br/><small><code>@location(0), @location(1)...</code></small>"]
        BindGroups["<b>Bind Groups</b><br/><small><code>@group(0), @group(1)...</code></small>"]
        Attributes --> BindGroups
    end

    subgraph Shaders["GPU Shaders"]
        direction TB
        ShaderItems["<b>WGSL / GLSL</b><br/><small>Vertex, Fragment, Compute</small>"]
    end

    subgraph Events["CPU Lifecycle"]
        direction TB
        LifeItems["<b>Execution Hooks</b><br/><small><code>updateBefore</code> &rarr; <code>update</code> &rarr; <code>updateAfter</code></small>"]
    end

    subgraph Operations["Runtime Operations"]
        direction TB
        Ops1["<b>Compute & Draw Calls</b><br/><small>Pre-passes, shadow maps, compute dispatches</small>"]
        Ops2["<b>Viewport Texture Sampling</b><br/><small>Capture viewport color / depth textures</small>"]
        Ops3["<b>Uniform & Buffer Updates</b><br/><small>Dynamic matrices, uniforms, buffer swaps</small>"]
        Ops4["<b>Custom Logic & Passes</b><br/><small>User callbacks, custom pipelines & readbacks</small>"]
        Ops1 --> Ops2 --> Ops3 --> Ops4
    end

    TSL --> Material
    Material --> Phases
    Phases --> Shaders
    Phases --> Buffers
    Buffers --> Bindings
    Phases --> Events
    Events --> Operations
```

### Node

The `Node` class is the fundamental abstraction representing every operation, value, texture sample, uniform, and expression within the TSL shading graph. Each node defines its own sub-graph, manages how it is compiled into backend shader code, and interfaces with the compilation pipeline through three primary stages:

::: api .setup( builder ) : Node - Use TSL to create customized logic for the node output, transforming expressions into child node connections. :::

::: api .analyze( builder, output ) : void - Analyzes the node graph to determine reference counts and assign cached variables for optimization. :::

::: api .generate( builder, output ) : string - Emits and returns the concrete shader code string snippet for the active graphics backend. :::

### Update Events & Lifecycle

Nodes can manage CPU-side operations and synchronize data with the GPU during the rendering loop through lifecycle hooks and execution frequency properties:

::: api .updateBeforeType : NodeUpdateType - The update frequency for `.updateBefore()`, executed before rendering begins. :::

::: api .updateType : NodeUpdateType - The update frequency ('frame', 'render', 'object') for `.update()`. :::

::: api .updateAfterType : NodeUpdateType - The update frequency for `.updateAfter()`, executed after rendering completes. :::

::: api .updateBefore( frame ) : void - Executed before rendering operations begin. Ideal for pre-pass setup, allocating dynamic storage buffers and render targets, or evaluating simulation states. :::

::: api .update( frame ) : void - Executed during object preparation right before drawing. Used to update node uniforms, animation matrices, or dynamic parameters. :::

::: api .updateAfter( frame ) : void - Executed after rendering operations have completed. Used for post-render cleanup, ping-pong buffer swaps, or GPU readbacks. :::

#### Update Frequencies

Constants defined in `NodeUpdateType` controlling the execution frequency of update properties:

::: api NodeUpdateType.NONE : string - The update method is disabled and will not be executed ('none'). :::

::: api NodeUpdateType.FRAME : string - Executed once per animation frame (per requestAnimationFrame tick) ('frame'). :::

::: api NodeUpdateType.RENDER : string - Executed once per renderer.render() call (useful for multi-pass rendering, shadow maps, and cubemaps) ('render'). :::

::: api NodeUpdateType.OBJECT : string - Executed once per individual Object3D drawn with the material or node ('object'). :::

### Serialization

Nodes support JSON-based serialization and deserialization, allowing entire node graphs, materials, and custom shader configurations to be saved to disk, shared across projects, or integrated with visual node editors:

::: api .serialize( json ) : object - Serializes the node structure and connections into a JSON object for storage, material exchange, or visual node editors. :::

::: api .deserialize( json ) : void - Restores the node state and connections from a serialized JSON representation. :::

## Component-Based

TSL (Three.js Shading Language) elevates shader development from a monolithic script model to a **Component-Based Architecture**, allowing developers to maintain and share individual parts of the shader and rendering pipeline independently, scalably, and without collisions.

### Architectural Approaches

| Aspect | Traditional Shaders (Direct GPU Code) | Node System (TSL Abstraction) |
| --- | --- | --- |
| **Structure** | Text-based programs (GLSL / WGSL source files) | Composable JavaScript node graph (AST) |
| **Workflow** | Direct imperative shader code (`main()`, explicit steps) | Declarative channel assignment (`colorNode`, `normalNode`, etc.) |
| **Pipeline Integration** | Focuses strictly on per-draw GPU execution | Extends to multi-pass orchestration, compute stages, and CPU hooks |
| **Scope & Sharing** | Uniforms and bindings are scoped to individual programs | Nodes and uniforms can be shared across materials, MRT, and post-processing |
| **Stage Interfacing** | Manual declaration and management of varyings across stages | Automatic varying allocation and stage routing (e.g. `.toVertexStage()`) |
| **Backend Target** | Written specifically for a single backend (e.g. GLSL or WGSL) | Backend-agnostic; compiles automatically to WGSL or GLSL |

### Imperative Code vs. Declarative Nodes

- **Direct Imperative Shaders (GLSL / WGSL)**:
  Developers write explicit, step-by-step instructions executed sequentially inside stage entry points like `void main()` or `@fragment fn main()`. Variables, varyings, texture sampling, and output registers (`gl_FragColor` / `@location(0)`) must be manually declared and wired:

  ```glsl
  // Uniforms and varyings must be manually declared and managed
  uniform vec3 uLightDirection;
  uniform vec3 uBaseColor;

  varying vec3 vNormal;

  // Imperative step-by-step instructions in entry point
  void main() {

  	vec3 normal = normalize( vNormal );
  	float diff = max( dot( normal, uLightDirection ), 0.0 );

  	gl_FragColor = vec4( uBaseColor * diff, 1.0 );

  }
  ```

- **Declarative Node System (TSL)**:
  Developers declare *what* each channel or material should compute by assigning composable nodes. `NodeBuilder` automatically resolves execution stages, routes varyings, deduplicates calculations into cached variables, and synthesizes the optimal GPU program:

  ```js
  import * as THREE from 'three';
  import { normalView, uniform } from 'three/tsl';

  // Declarative component assignment
  const lightDirection = uniform( new THREE.Vector3( 0.0, 1.0, 0.0 ) );
  const baseColor = uniform( new THREE.Color( 0x0066ff ) );

  const diff = normalView.dot( lightDirection ).max( 0.0 );

  material.colorNode = baseColor.mul( diff );
  ```

### Component-Based Design

In TSL, materials and rendering pipelines are built by composing independent node components:

- **Modular Maintenance**: Individual shading components (e.g. lighting, diffuse color, normal evaluation) are maintained independently, avoiding variable name collisions and layout conflicts.
- **Cross-Pipeline Sharing**: A single node or uniform instance can be connected simultaneously to surface materials, deferred MRT channels, post-processing passes `pass( scene, camera )`, and compute shaders.
- **Rendering Orchestration**: Nodes can interact with the broader pipeline by scheduling compute dispatches, requesting viewport textures `viewportSharedTexture`, and hooking into CPU lifecycle events (`updateBefore`, `update`, `updateAfter`).
- **Graph Compilation & Optimization**: `NodeBuilder` analyzes the dependency graph, deduplicates repeated expressions, and generates optimized, backend-specific GPU programs.

```mermaid
flowchart TD
    Position["<b>positionView</b>"]
    Normal["<b>normalView</b>"]
    Custom["<b>customNode</b>"]

    Scene["<b>Scene</b><br/><small><code>fogNode = fog( color, positionView.z.negate() )</code></small>"]
    Light["<b>Lighting & Shadows</b><br/><small><code>...normalView.dot( lightDirection )</code></small>"]
    Mat["<b>Material</b><br/><small><code>normalNode = normalView, colorNode = customNode</code></small>"]
    MRT["<b>Multiple Render Target</b><br/><small><code>mrt( { normal: normalView, custom: customNode } )</code></small>"]

    Pipeline["<b>Render Pipeline</b><br/><small><code>pass( scene, camera )</code></small>"]

    subgraph NodeBuilder["TSL NodeBuilder Engine"]
        direction LR
        AST["<b>AST Synthesis</b><br/><small>Unifies graph without string concatenation</small>"]
        Cache["<b>Single-Evaluation Cache</b><br/><small>Shared expressions evaluated only once</small>"]
        Wiring["<b>Auto-Wiring</b><br/><small>Resolves varyings, layout locations & uniforms</small>"]
        AST --> Cache --> Wiring
    end

    Shader["<b>Compiled Unified Shader</b><br/><small>Conflict-free<br/>WGSL / GLSL program</small>"]

    Scene ~~~ Light
    Light ~~~ Mat
    Mat ~~~ MRT

    Position --> Scene
    Position --> Light

    Normal --> Light
    Normal --> Mat
    Normal --> MRT

    Custom --> Mat
    Custom --> MRT

    Scene --> Pipeline
    Light --> Pipeline
    Mat --> Pipeline
    MRT --> Pipeline

    Pipeline --> NodeBuilder
    NodeBuilder -->|"Emit Shader"| Shader
```

## Seamless Integration

- Unified Code
  - Write shader logic directly in JS/TS, eliminating the need to manipulate strings.
  - Use the same TSL syntax across all GPU components:
     - Materials, Post-Processing, Compute (GPGPU), Particles, Lights, etc.
  - Create and manipulate render objects just like any other JavaScript logic inside a TSL function.
  - Advanced events to control a Node before and after the object is rendered.
- JS Ecosystem
  - Use native **import/export**, **NPM**, and integrate **JS/TS** components directly into your shader logic.
- Typing
  - Benefit from better type checking (**TypeScript** and **@three-types**), increasing code robustness.
<!-- studio-kit: removed GitHub link (no network) -->

## Shader-Graph Inspired

- Focus on Intent
  - Build materials by connecting nodes through: [position](tsl-accessors.md#position), [normal](tsl-accessors.md#normal), [screen](tsl-accessors.md#screen), [attribute](tsl-inputs.md#attributes), etc. 
  - More **declarative** ('what') rather than **imperative** ('how').
- Composition & High-Level Concepts
  - Work with high-level concepts for Node Material like [colorNode](tsl-node-material.md#node-material), [roughnessNode](tsl-node-material.md#node-material), [metalnessNode](tsl-node-material.md#node-material), [positionNode](tsl-node-material.md#node-material), etc. This preserves the integrity of the lighting model while allowing customizations, helping to avoid mistakes from incorrect setups.
- Keeping an eye on software exchange
  - Modern 3D authoring software uses Shader-Graph based material composition to exchange between other software. TSL already has its own MaterialX integration.
- Easier Migration
  - Many functions are directly inspired by GLSL to smooth the learning curve for those with prior experience.

## Rendering Manipulation

Control rendering steps and create new render-passes per individual TSL functions.

- Implementing complex effects is easy with nodes using a single function call, either in post-processing or in materials, allowing the node itself to manage the rendering process.
  - `gaussianBlur()`: A two-pass Gaussian blur node usable directly in materials or post-processing passes.
- Easy access to renderer buffers using TSL functions like: 
  - `viewportSharedTexture()`: Accesses what has already been rendered (beauty pass), preserving render order.
  - `viewportLinearDepth()`: Accesses the depth buffer that has already been rendered, preserving render order.
 - Integrated Compute Shaders
   - Perform calculations on buffers using compute stage directly during an object's rendering.
 - TSL allows dynamic manipulation of renderer functions, which makes it more customizable than intermediate languages that would have to use flags in fixed pipelines for this.
 - You just need to use the events of a Node for the renderer manipulations, without needing to modify the core.

## JavaScript Synergy

TSL is based on Nodes, so don’t worry about sharing your **functions** and **uniforms** across materials and post-processing.

```js
// Share the same uniform across various materials

const sharedColor = uniform( new THREE.Color() );

materialA.colorNode = sharedColor.div( 2 );
materialB.colorNode = sharedColor.mul( 0.5 );
materialC.colorNode = sharedColor.add( 0.5 );
```

#### Deferred Function: High level of customization, goodbye `#defines`

Access **material**, **geometry**, **object**, **camera**, **scene**, **renderer** and more directly from a TSL function. Function calls are evaluated when building the shader, allowing you to customize logic dynamically according to object setups.

```js
// Returns a uniform of the material's custom color if it exists

const customColor = Fn( ( { material, geometry, object } ) => {

	if ( material.userData.customColor !== undefined ) {

		return uniform( material.userData.customColor );

	}

	return vec3( 0 );

} );

//

material.colorNode = customColor();

```

#### Load a texture-based matrix inside a TSL function

This can be used for any other JS and Three.js ecosystem needs. You can manipulate your assets according to the needs of a function. This can work for creating buffers, attributes, uniforms and any other JavaScript operation.

```js
let bayer16Texture = null;

export const bayer16 = Fn( ( [ uv ] ) => {

	if ( bayer16Texture === null ) {

		const bayer16Base64 = 'data:image/png;base64,...==';

		bayer16Texture = new TextureLoader().load( bayer16Base64 );

	}

	return textureLoad( bayer16Texture, ivec2( uv ).mod( int( 16 ) ) );

} );

//

material.colorNode = bayer16( screenCoordinate );

```

#### TSL loves JavaScript

TSL syntax follows JavaScript style because they are the same thing, so if you come from GLSL you can explore new possibilities.

```js
// A simple example of Function closure

const mainTask = Fn( () => {

	const task2 = Fn( ( [ a, b ] ) => {

		return a.add( b ).mul( 0.5 );

	} );

	return task2( color( 0x00ff00 ), color( 0x0000ff ) );

} );

//

material.colorNode = mainTask();
```

#### Simplified rendering tree

Two-pass `gaussianBlur()` node usable seamlessly within materials or post-processing pipelines. 

```js
// Applies a double render-pass gaussianBlur and then a grayscale filter before the object with the material is rendered.

const myTexture = texture( map );

material.colorNode = grayscale( gaussianBlur( myTexture, 4 ) );
```

Accesses what has already been rendered, preserving render order for easy refraction effects, avoiding multiple render passes and manual sorting.

```js
// Rendering the background in grayscale.

material.colorNode = grayscale( viewportSharedTexture( screenUV ) );
material.transparent = true;
```

#### Extend the TSL

You no longer need to create a Material for each desired effect, instead create Nodes. A Node can have access to the Material and can be used in many ways. Extend TSL with custom Nodes to unlock creative workflows.

A great example of this is TSL-Textures (a third-party npm package, NOT available in the studio):

```tsl:embed
import 'scenes/shaderball';
import * as THREE from 'three';
import { caustics } from 'tsl-textures';

model.material.colorNode = caustics( {
	scale: 2,
	speed: 0,
	color: new THREE.Color( 0x1ca3ec ),
	seed: 0
} );
```

> AI: When writing custom node classes, extend `Node` directly. `TempNode` is deprecated since r187, since temporary variable caching is now handled by `Node` itself.

## TSL Extensions

> **Studio:** the packages in this section (`tsl-textures`, `vite-plugin-tsl-operator`, `@typegpu/three`/`typegpu`) are third-party npm packages or build plugins. The studio bundles only `three` and has no installs or network, so do not import them. The descriptions are kept for context; treat their examples as illustrations.
<!-- studio-kit: added unavailable-package note for TSL Extensions -->

### TSL Textures

<!-- studio-kit: removed GitHub link (no network) -->

A collection of Three.js Shading Language (TSL) textures – these are online real-time procedural generators of 3D textures.

```tsl:embed
import 'scenes/shaderball';
import * as THREE from 'three';
import { positionLocal, time } from 'three/tsl';
import { clouds } from 'tsl-textures';

const position = positionLocal.add( time.mul( 0.1 ) );

model.material.colorNode = clouds( {
	position,
	scale: 2,
	density: 0.5,
	opacity: 1,
	color: new THREE.Color( 0xffffff ),
	subcolor: new THREE.Color( 0xa0a0a0 ),
	seed: 0
} );

model.material.transparent = true;
model.material.side = THREE.DoubleSide;
model.material.opacityNode = clouds.opacity( {
	position,
	scale: 2,
	density: 0.5,
	opacity: 1,
	color: new THREE.Color( 0xffffff ),
	subcolor: new THREE.Color( 0xa0a0a0 ),
	seed: 0
} );

```

### Vite TSL Operator

<!-- studio-kit: removed GitHub link (no network) -->

Use normal JavaScript operators like `+`, `-`, `*`, `/`, `%`, `**`, `+=`, `>`, `&&`, and `!` directly inside Three.js TSL `Fn()` blocks.

`vite-plugin-tsl-operator` is a plug-and-play Vite plugin for Three.js Shading Language (TSL), WebGPU, and shader node projects. It rewrites readable operator syntax to TSL node methods during Vite transforms, so you can write shader logic naturally without hand-chaining `.add()`, `.mul()`, `.greaterThan()`, and friends.

```js
import { uniform, Fn } from 'three/tsl';

const myFn = Fn( () => {

	const alpha = uniform( 1 );
	const color = uniform( new THREE.Color() );

	let x = 1 - alpha * color.r;
	x = x * 4;

	return x;

} );

model.material.colorNode = myFn();
```

### TypeGPU

<!-- studio-kit: removed GitHub link (no network) -->

TypeGPU brings TypeScript type safety and a JavaScript-friendly syntax to WebGPU and TSL. Through the `@typegpu/three` package, you can write shaders with standard JS/TS constructs (such as `if`, `for`, and typed data structures) and seamlessly convert them to TSL nodes with `toTSL()`, or access TSL nodes inside TypeGPU using `fromTSL()`.

Just like TypeScript requires compilation, TypeGPU functions marked with `'use gpu'` rely on a build-time compiler/bundler plugin (such as `unplugin-typegpu` for Vite, Webpack, Rollup, or Babel) to transpile the code into GPU shaders.

```js
import * as THREE from 'three';
import * as t3 from '@typegpu/three';
import * as d from 'typegpu/data';
import { fract } from 'typegpu/std';

const material = new THREE.MeshBasicNodeMaterial();

material.colorNode = t3.toTSL( () => {

	'use gpu';

	const uv = t3.uv().$;

	if ( uv.x < 0.5 ) {

		return d.vec4f( fract( uv.mul( 4 ) ), 0, 1 );

	}

	return d.vec4f( 1, 0, 0, 1 );

} );
```

### TSL Sandbox

<!-- studio-kit: removed GitHub link (no network) -->

A collection of interactive experiments and shaders created by Bruno Simon (creator of Three.js Journey) as a playground to learn and demonstrate the capabilities of TSL (Three.js Shading Language) and WebGPU.
<!-- studio-kit: removed website link (no network) -->

## Target Audience

- Beginner users
  - You only need one line to create your first custom shader.
- Advanced users
  - Makes creating shaders simple yet powerful without artificial limits.
  - If you want high-level productivity without the constraints of rigid fixed pipelines, you'll love this.

<!-- studio-kit: removed YouTube link (no network) -->


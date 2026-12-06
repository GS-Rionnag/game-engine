# TSL: lights, light functions, shadows and projector light

<!-- studio-kit: source docs/llms-full.txt lines 4205-4548 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## Lighting

## Lights

In Three.js WebGPU and TSL, lighting is fully node-based. Scene lights (such as `DirectionalLight`, `PointLight`, `SpotLight`, `HemisphereLight`, `AmbientLight`, and `RectAreaLight`) are automatically converted into analytic light node graphs that evaluate direct and indirect lighting terms during shader compilation.

The lighting pipeline is orchestrated through two core components:
- **`LightsNode`**: Collects scene lights and calculates the total outgoing diffuse (`totalDiffuse`) and specular (`totalSpecular`) illumination.
- **`LightingContextNode`**: Provides runtime lighting context (`reflectedLight` with `directDiffuse`, `directSpecular`, `indirectDiffuse`, `indirectSpecular`) to the active `LightingModel` (Standard, Physical, Phong, Lambert, Toon).

You can decouple an individual material from global scene lights by assigning a custom `lights( [ ... ] )` node to `material.lightsNode`.

<code name="tslLightingSystem" default="true">TSL Lighting System</code>

::: api lights( lights? ) : LightsNode - Creates a lighting node that manages a specific set of lights and their shadow evaluations.
- **lights**: `Array<Light>` - (Optional) Array of Three.js light instances to include in the lighting group. Defaults to `[]`.
:::

::: api material.lightsNode : LightsNode - Property on NodeMaterial to override or isolate the lights illuminating the material. :::

::: api lightingContext( lightsNode, lightingModel? ) : LightingContextNode - Wraps lighting execution within a custom lights node and optional lighting model.
- **lightsNode**: `LightsNode` - The target lights node to evaluate.
- **lightingModel**: `LightingModel` - (Optional) Custom lighting model (e.g. Lambert, Phong, Standard, Physical, Toon). Defaults to `null`.
:::

```tsl tslLightingSystem
import 'scenes/shaderball';
import * as THREE from 'three';
import { lights, color } from 'three/tsl';

// 1. Create distinct scene lights
const keyLight = new THREE.PointLight( 0x00d4ff, 80, 10 );
const rimLight = new THREE.PointLight( 0xff0066, 120, 10 );

scene.add( keyLight );
scene.add( rimLight );

// 2. Isolate lighting on the model using a custom lights node
model.material.lightsNode = lights( [ keyLight, rimLight ] );

model.material.colorNode = color( 0xffffff );
model.material.roughness = 0.2;
model.material.metalness = 0.6;

// 3. Animate orbiting lights in world space
export function update() {

	const t = performance.now() * 0.0015;

	keyLight.position.set( Math.cos( t ) * 3.0, 2.0, Math.sin( t ) * 3.0 );
	rimLight.position.set( Math.cos( t + Math.PI ) * 3.5, 1.5, Math.sin( t + Math.PI ) * 3.5 );

}
```

### Lights API Reference

| API | Type | Description |
| :--- | :--- | :--- |
| `lights( lightsArray )` | Function | Creates a `LightsNode` containing a designated array of lights. |
| `material.lightsNode` | Property | Per-material override for scene light sources. |
| `lightingContext( lightsNode, model )` | Function | Wraps lighting computation within a custom lights node and lighting model. |
| `CustomLight.registerNode( CustomLightNode )` | Static Method | Registers the light node class that `WebGPURenderer` uses to shade a custom light type. |

> AI: `renderer.library.addLight()` and `getLightNodeClass()` are deprecated since r187. Register custom light nodes on the light class instead, e.g. `SunLight.registerNode( SunLightNode )`, where the node class extends `AnalyticLightNode`.

#### Related
- [Light Functions](#light-functions)
- [Shadows](#shadows)
- [Projector Light](#projector-light)
- [Material Inputs](tsl-material-inputs.md#material-inputs)

## Light Functions

TSL provides specialized accessor functions to query light transforms, matrices, view vectors, and shadow projection coordinates directly in shader graphs.

These functions return uniform nodes that update automatically when light objects move or rotate in the scene.

<code name="lightFunctionsExample" default="true">Light Functions</code>

::: api lightPosition( light ) : vec3 - Returns a uniform node representing the light source's position in world space.
- **light**: `Light` - The light instance to access.
:::

::: api lightTargetPosition( light ) : vec3 - Returns a uniform node for the target position of a directional or spot light in world space.
- **light**: `Light` - The light instance to access.
:::

::: api lightViewPosition( light ) : vec3 - Returns a uniform node representing the light source's position in camera view space.
- **light**: `Light` - The light instance to access.
:::

::: api lightTargetDirection( light ) : vec3 - Returns the normalized target direction vector of the light in camera view space.
- **light**: `Light` - The light instance to access.
:::

::: api lightShadowMatrix( light ) : mat4 - Returns the shadow projection matrix uniform node for the specified light.
- **light**: `Light` - The light source whose shadow matrix to retrieve.
:::

::: api lightProjectionUV( light, position? ) : vec3 - Computes projected UV coordinates from a light's shadow projection matrix for spotlights and projector effects.
- **light**: `Light` - The light source used for projection.
- **position**: `vec3` - (Optional) The world-space position to project. Defaults to `positionWorld`.
:::

```tsl lightFunctionsExample
import 'scenes/empty';
import * as THREE from 'three';
import { Fn, lightProjectionUV, color, time } from 'three/tsl';

// 1. Create a dynamic SpotLight in the empty scene
const spotLight = new THREE.SpotLight( 0xffffff, 80, 20, Math.PI / 4, 0.4 );
spotLight.position.set( 0, 5, 0 );
spotLight.target.position.set( 0, 0, 0 );
spotLight.castShadow = true;

scene.add( spotLight );
scene.add( spotLight.target );

// 2. Assign a procedural projected pattern to spotLight.colorNode using lightProjectionUV()
spotLight.colorNode = Fn( () => {

	const projUV = lightProjectionUV( spotLight );
	const dist = projUV.xy.sub( 0.5 ).length();
	const rings = dist.mul( 30.0 ).sub( time.mul( 3.0 ) ).sin().mul( 0.5 ).add( 0.5 );

	return color( 0x00d4ff ).mix( color( 0xff0066 ), rings );

} );

// 3. Add a central sphere mesh to receive the projected spotlight pattern
const geometry = new THREE.SphereGeometry( 0.8, 64, 64 );
const material = new THREE.MeshStandardNodeMaterial( { roughness: 0.2, metalness: 0.1 } );
const sphere = new THREE.Mesh( geometry, material );
sphere.position.set( 0, 1.2, 0 );
sphere.castShadow = true;
sphere.receiveShadow = true;
scene.add( sphere );
```

#### Related
- [Lights](#lights)
- [Shadows](#shadows)
- [Projector Light](#projector-light)
- [Position](tsl-accessors.md#position)
- [Camera](tsl-accessors.md#camera)

## Shadows

In Three.js WebGPU and TSL, shadows are fully node-based and integrated into the material and lighting evaluation pipeline.

Beyond standard shadow mapping, [Node Material](tsl-node-material.md#node-material) provides dedicated properties to fully customize shadow behavior: `material.castShadowNode` enables colored transmitted shadows, `material.receivedShadowNode` customizes attenuation and tinting on receiving surfaces, while `material.castShadowPositionNode` and `material.receivedShadowPositionNode` allow overriding vertex positions during shadow map generation and sampling.

<code name="castShadowNode" default="true">Cast Shadow Node</code>
<code name="displacedShadowPosition">Displaced Shadow Position</code>

::: api shadow( light, shadow? ) : ShadowNode - Creates a shadow node for directional or spot lights.
- **light**: `Light` - The shadow casting light.
- **shadow**: `LightShadow` - (Optional) The light shadow instance. Defaults to `light.shadow`.
:::

::: api pointShadow( light, shadow? ) : PointShadowNode - Creates an omnidirectional point shadow node.
- **light**: `PointLight` - The shadow casting point light.
- **shadow**: `LightShadow` - (Optional) The point light shadow instance.
:::

`shadowPositionWorld` represents the world-space position evaluated when sampling shadow maps. It defaults to `positionWorld`, but can be overridden per-material via `receivedShadowPositionNode` or inside custom shading contexts (e.g. volumetric raymarching) via `context.shadowPositionWorld`:

::: api shadowPositionWorld : vec3 - Accessor representing the world-space position evaluated during shadow map sampling and shadow passes. :::

```tsl castShadowNode
import 'scenes/plane';
import * as THREE from 'three';
import { texture, vec4 } from 'three/tsl';

// 1. Enable transmitted shadow maps on the renderer for colored translucent shadows
renderer.shadowMap.transmitted = true;

// 2. Add key spotlight with shadows
const spotLight = new THREE.SpotLight( 0xffffff, 250, 30, Math.PI / 4, 0.5, 2.0 );
spotLight.position.set( - 3, 6, 3 );
spotLight.target.position.set( 0, 0, 0 );
spotLight.castShadow = true;
spotLight.shadow.mapSize.set( 2048, 2048 );
spotLight.shadow.camera.near = 1;
spotLight.shadow.camera.far = 15;
spotLight.shadow.bias = - 0.001;
scene.add( spotLight );
scene.add( spotLight.target );

// 3. Load color map texture
const colorMap = new THREE.TextureLoader().load( '../examples/textures/colors.png' );
colorMap.wrapS = colorMap.wrapT = THREE.RepeatWrapping;
colorMap.colorSpace = THREE.SRGBColorSpace;

// 4. Configure plane material and enable shadow casting
plane.material = new THREE.MeshStandardNodeMaterial( {
	map: colorMap,
	roughness: 0.0,
	metalness: 0.0,
	side: THREE.DoubleSide,
	transparent: true,
	opacity: .2
} );
plane.castShadow = true;
plane.rotation.x = - Math.PI / 4;

// 5. Cast translucent colored shadow matching the texture
plane.material.castShadowNode = vec4( texture( colorMap ).rgb, 0.8 );

// 6. Mark floor material to recompile and receive shadows from the new light
floor.material.needsUpdate = true;
```

```tsl displacedShadowPosition
import 'scenes/shaderball';
import { Fn, positionLocal, normalLocal, sin, time, color } from 'three/tsl';

// 1. Procedural vertex displacement wave
const displacement = Fn( () => {

	const wave = sin( positionLocal.y.mul( 6.0 ).add( time.mul( 4.0 ) ) ).mul( 0.15 );
	return normalLocal.mul( wave );

} );

// 2. Apply displacement just to shadow map generation
const offset = displacement();

model.material.castShadowPositionNode = positionLocal.add( offset );

model.material.colorNode = color( 0x00ffaa );
model.material.roughness = 0.3;
model.material.metalness = 0.2;
```

## Projector Light

TSL allows you to extend not only materials and post-processing, but also lighting.

`ProjectorLight` is a specialized light source that projects in a rectangular frustum (similar to a slide or video projector) instead of a standard circular cone.

### Extending Lights with `colorNode`

By assigning a TSL function to `light.colorNode`, you can project custom procedural patterns (such as animated water caustics, gobos, or textures) directly into the light beam. TSL automatically calculates the projected coordinates (`projectorUV`) and passes them into your shader function:

```js
const projectorLight = new THREE.ProjectorLight();
projectorLight.colorNode = Fn( ( [ projectorUV ] ) => {

	return projectorUV;

} );
```

In this example, a procedural caustics shader is pre-rendered once per frame using an offscreen `rtt` (Render-to-Texture) node for optimal performance, and then projected across the 3D scene.

<code name="projectorLightExample" default="true">Projector Light Example</code>

```tsl projectorLightExample
import 'scenes/empty';
import * as THREE from 'three';
import { Fn, color, vec3, mat3, float, time, min, length, smoothstep, mx_noise_float, rtt, uv } from 'three/tsl';

// Reference: Shadertoy 3tlfR7 (adapted from David Hoskins)

const caustics = Fn( ( [ p, t ] ) => {

	const m = mat3(
		- 2.0, - 1.0, 2.0,
		3.0, - 2.0, 1.0,
		1.0, 2.0, 2.0
	);

	const n = mx_noise_float( p );
	const k = vec3( p, t );

	k.assign( k.mul( m ).mul( 0.5 ) );
	const l = length( float( 0.5 ).sub( k.add( n ).fract() ) );

	k.assign( k.mul( m ).mul( 0.4 ) );
	l.assign( min( l, length( float( 0.5 ).sub( k.add( n ).fract() ) ) ) );

	k.assign( k.mul( m ).mul( 0.3 ) );
	l.assign( min( l, length( float( 0.5 ).sub( k.add( n ).fract() ) ) ) );

	return l.pow( 7.0 ).mul( 25.0 );

} );

// 1. In this example, a procedural caustics shader is pre-rendered once per frame using
// an offscreen rtt (Render-to-Texture) node for optimal performance, and then projected across the 3D scene.
const causticMap = rtt( caustics( uv().sub( 0.5 ).mul( 6.0 ), time.mul( 0.4 ) ), 512, 512 );

// 2. Procedural water caustics projection sampling from RTT map
const projectorPattern = Fn( ( [ projectorUV ] ) => {

	const uvCoord = projectorUV.xy;

	// Sample pre-rendered caustic texture
	const caustic = causticMap.sample( uvCoord );

	// Soft rectangular aperture edge mask (vignette)
	const edgeMask = smoothstep( 0.5, 0.42, uvCoord.sub( 0.5 ).abs().x ).mul( smoothstep( 0.5, 0.42, uvCoord.sub( 0.5 ).abs().y ) );

	// Cyan aquatic light palette
	const lightColor = color( 0x5abcd8 ).mul( caustic );

	return lightColor.mul( edgeMask );

} );

// 3. Add sample 3D geometry to catch the projection and cast shadows
const objectMaterial = new THREE.MeshStandardNodeMaterial( { roughness: 0.3, metalness: 0.1, color: 0xffffff } );

const torusKnot = new THREE.Mesh( new THREE.TorusKnotGeometry( 0.7, 0.25, 128, 32 ), objectMaterial );
torusKnot.position.set( 0, 1.2, 0 );
torusKnot.castShadow = true;
torusKnot.receiveShadow = true;
scene.add( torusKnot );

// 4. Create ProjectorLight with custom colorNode and shadows
const projectorLight = new THREE.ProjectorLight( 0xffffff, 500 );
projectorLight.position.set( 3, 5, 3 );
projectorLight.target.position.set( 0, 0.5, 0 );
projectorLight.angle = Math.PI / 5;
projectorLight.penumbra = 0.4;
projectorLight.decay = 1.5;
projectorLight.distance = 0;

// Assign the TSL procedural projection shader
projectorLight.colorNode = projectorPattern;

// Configure projector shadows
projectorLight.castShadow = true;
projectorLight.shadow.mapSize.set( 1024, 1024 );
projectorLight.shadow.camera.near = 0.5;
projectorLight.shadow.camera.far = 15;
projectorLight.shadow.bias = - 0.001;

scene.add( projectorLight );
scene.add( projectorLight.target );
```

<!-- studio-kit: the Shadertoy URL in the first code comment above was replaced by its id (no network) -->


# TSL: MaterialX noise and helper functions

<!-- studio-kit: source docs/llms-full.txt lines 6386-6650 of three r187; edits are marked like this comment and listed in skills-lock.json -->

> **Studio notes.** Assets are `data:`/`blob:` and there is no network: texture/model paths such as `'../examples/textures/uv_grid_opengl.jpg'` or `'model.glb'` are illustrations from the docs site (see the studio preamble in [SKILL.md](../SKILL.md)). In ```` ```tsl ```` blocks `import 'scenes/…'`, `model`, `scene`, `camera`, `renderer`, `renderPipeline`, `defaultPass`, `plane`, `floor` and `export function update()` belong to the docs-site live viewer, not to three.js, and `<code name="…">` tags are docs-site demo buttons: build your own scene and call your own update. In those blocks `import * as THREE from 'three'` means the WebGPU build: in the studio write `import * as THREE from 'three/webgpu'` whenever you use `*NodeMaterial`, `WebGPURenderer`, `RenderPipeline`, `StorageTexture` or other node classes.

<!-- studio-kit: added studio notes -->

## MaterialX

## Noise

MaterialX procedural noise nodes provide GPU-native, resolution-independent texture and value generators based on the open standards developed by Industrial Light & Magic (ILM) and the Academy Software Foundation (ASWF).

In TSL, these noise nodes run directly on the GPU across both WebGPU and WebGL backends, enabling organic surfaces, dynamic terrain displacement, fluid visual effects, and animated patterns without needing any external texture image assets.

### Perlin Noise

<code name="perlinNoiseFloat" default="true">Perlin (Float)</code> <code name="perlinNoiseVec3">Perlin (vec3)</code>

::: api mx_noise_float( texcoord?, amplitude?, pivot? ) : float - Computes 2D/3D Perlin value noise returning a scalar float.
- **texcoord**: `vec2 | vec3` - Evaluation coordinate node. Defaults to `uv()`.
- **amplitude**: `float | number` - Amplitude scaling multiplier. Defaults to `1`.
- **pivot**: `float | number` - Value offset added to the result. Defaults to `0`.
:::

::: api mx_noise_vec3( texcoord?, amplitude?, pivot? ) : vec3 - Computes 2D/3D Perlin vector noise returning a 3D vector.
- **texcoord**: `vec2 | vec3` - Evaluation coordinate node. Defaults to `uv()`.
- **amplitude**: `float | number` - Amplitude scaling multiplier. Defaults to `1`.
- **pivot**: `float | number` - Value offset added to the result. Defaults to `0`.
:::

### Cell Noise

<code name="cellNoiseFloat">Cell (Float)</code> <code name="cellNoiseVec3">Cell (Color)</code>

::: api mx_cell_noise_float( texcoord? ) : float - Generates 2D/3D Voronoi cellular noise returning a scalar float per cell.
- **texcoord**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
:::

::: api mx_cell_noise_vec3( texcoord? ) : vec3 - Generates 2D/3D Voronoi cellular noise returning random RGB color per cell.
- **texcoord**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
:::

### Worley Noise

<code name="worleyNoiseF1">Worley (F1)</code> <code name="worleyNoiseBorders">Worley (Borders)</code> <code name="worleyNoiseVec2">Worley (vec2)</code> <code name="worleyNoiseVec3">Worley (vec3)</code>

::: api mx_worley_noise_float( texcoord?, jitter?, style? ) : float - Generates 3D Worley distance noise. `style = 0` calculates F1 distance, `style = 1` calculates F2 - F1 boundary distance.
- **texcoord**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
- **jitter**: `float | number` - Feature jitter randomness factor. Defaults to `1`.
- **style**: `int | number` - Distance style formula (`0` for F1, `1` for F2 - F1). Defaults to `0`.
:::

::: api mx_worley_noise_vec2( texcoord?, jitter? ) : vec2 - Computes Worley closest feature distances `vec2(F1, F2)`.
- **texcoord**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
- **jitter**: `float | number` - Jitter factor. Defaults to `1`.
:::

::: api mx_worley_noise_vec3( texcoord?, jitter?, metric? ) : vec3 - Computes Worley feature distances `vec3(F1, F2, F3)`.
- **texcoord**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
- **jitter**: `float | number` - Jitter factor. Defaults to `1`.
- **metric**: `int | number` - Distance metric mode (`0` Euclidean, `1` Manhattan, `2` Chebyshev). Defaults to `1`.
:::

### Fractal Noise (FBM)

<code name="fractalNoiseFloat">Fractal (Float)</code> <code name="fractalNoiseVec3">Fractal (vec3)</code>

::: api mx_fractal_noise_float( position?, octaves?, lacunarity?, diminish?, amplitude? ) : float - Computes scalar multi-octave Fractal Brownian Motion (FBM) noise.
- **position**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
- **octaves**: `int | number` - Number of octave layers. Defaults to `3`.
- **lacunarity**: `float | number` - Frequency multiplier between octaves. Defaults to `2`.
- **diminish**: `float | number` - Amplitude decay factor per octave. Defaults to `0.5`.
- **amplitude**: `float | number` - Output amplitude multiplier. Defaults to `1`.
:::

::: api mx_fractal_noise_vec3( position?, octaves?, lacunarity?, diminish?, amplitude? ) : vec3 - Computes 3D vector multi-octave Fractal noise.
- **position**: `vec2 | vec3` - Coordinate node. Defaults to `uv()`.
- **octaves**: `int | number` - Number of octave layers. Defaults to `3`.
- **lacunarity**: `float | number` - Frequency multiplier per octave. Defaults to `2`.
- **diminish**: `float | number` - Amplitude decay factor per octave. Defaults to `0.5`.
- **amplitude**: `float | number` - Output amplitude multiplier. Defaults to `1`.
:::

### Unified Noise

<code name="unifiedNoise3D">Unified (3D)</code>

::: api mx_unifiednoise3d( noiseType, texcoord?, freq?, offset?, jitter?, outmin?, outmax?, clampoutput?, octaves?, lacunarity?, diminish?, style? ) : Node - Unified 3D noise interface supporting `0: Perlin`, `1: Cell`, `2: Worley`, `3: Fractal`.
- **noiseType**: `int | number` - Noise algorithm (`0` to `3`).
- **texcoord**: `vec3` - Coordinate vector node. Defaults to `uv()`.
- **freq**: `vec3` - Spatial frequency vector. Defaults to `vec3(1, 1, 1)`.
- **offset**: `vec3` - Spatial animation offset. Defaults to `vec3(0, 0, 0)`.
- **jitter**: `float` - Worley jitter factor. Defaults to `1`.
- **outmin**: `float` - Minimum mapped output. Defaults to `0`.
- **outmax**: `float` - Maximum mapped output. Defaults to `1`.
- **clampoutput**: `bool` - Clamp output between `outmin` and `outmax`. Defaults to `false`.
- **octaves**: `int` - Octaves for fractal mode. Defaults to `1`.
- **lacunarity**: `float` - Lacunarity factor. Defaults to `2`.
- **diminish**: `float` - Diminish factor. Defaults to `0.5`.
- **style**: `int` - Worley noise style. Defaults to `0`.
:::

```tsl perlinNoiseFloat
import 'scenes/shaderball';
import { uv, mx_noise_float } from 'three/tsl';

model.material.colorNode = mx_noise_float( uv().mul( 100.0 ) );
```

```tsl perlinNoiseVec3
import 'scenes/shaderball';
import { uv, mx_noise_vec3 } from 'three/tsl';

model.material.colorNode = mx_noise_vec3( uv().mul( 100.0 ) );
```

```tsl cellNoiseFloat
import 'scenes/shaderball';
import { uv, mx_cell_noise_float } from 'three/tsl';

model.material.colorNode = mx_cell_noise_float( uv().mul( 100.0 ) );
```

```tsl cellNoiseVec3
import 'scenes/shaderball';
import { uv, mx_cell_noise_vec3 } from 'three/tsl';

model.material.colorNode = mx_cell_noise_vec3( uv().mul( 100.0 ) );
```

```tsl worleyNoiseF1
import 'scenes/shaderball';
import { uv, mx_worley_noise_float } from 'three/tsl';

model.material.colorNode = mx_worley_noise_float( uv().mul( 100.0 ), 1.0, 0 );
```

```tsl worleyNoiseBorders
import 'scenes/shaderball';
import { uv, mx_worley_noise_float } from 'three/tsl';

model.material.colorNode = mx_worley_noise_float( uv().mul( 100.0 ), 1.0, 1 );
```

```tsl worleyNoiseVec2
import 'scenes/shaderball';
import { uv, mx_worley_noise_vec2 } from 'three/tsl';

model.material.colorNode = mx_worley_noise_vec2( uv().mul( 100.0 ) );
```

```tsl worleyNoiseVec3
import 'scenes/shaderball';
import { uv, mx_worley_noise_vec3 } from 'three/tsl';

model.material.colorNode = mx_worley_noise_vec3( uv().mul( 100.0 ) );
```

```tsl fractalNoiseFloat
import 'scenes/shaderball';
import { uv, mx_fractal_noise_float } from 'three/tsl';

model.material.colorNode = mx_fractal_noise_float( uv().mul( 100.0 ), 4 );
```

```tsl fractalNoiseVec3
import 'scenes/shaderball';
import { uv, mx_fractal_noise_vec3 } from 'three/tsl';

model.material.colorNode = mx_fractal_noise_vec3( uv().mul( 100.0 ), 4 );
```

```tsl unifiedNoise3D
import 'scenes/shaderball';
import { positionLocal, int, vec3, mx_unifiednoise3d } from 'three/tsl';

model.material.colorNode = mx_unifiednoise3d( int( 0 ), positionLocal.mul( 20.0 ), vec3( 1, 1, 1 ) );
```

## Functions

MaterialX standard helper functions for procedural ramps, anti-aliased transitions, 2D and 3D spatial transformations, normal reconstruction, and math operations.

::: api mx_aastep( threshold, value ) : float - Anti-aliased step function using screen derivatives (`dFdx`, `dFdy`) to eliminate sub-pixel aliasing and jagged edges.
- **threshold**: `Node | float | number` - Step threshold boundary.
- **value**: `Node | float | number` - Input value evaluated against threshold.
:::

::: api mx_ramplr( valuel, valuer, texcoord? ) : Node - Linear horizontal ramp interpolating from `valuel` at `u=0` to `valuer` at `u=1`.
- **valuel**: `Node | Color | number` - Left value at `u = 0`.
- **valuer**: `Node | Color | number` - Right value at `u = 1`.
- **texcoord**: `vec2` - (Optional) UV coordinates. Defaults to `uv()`.
:::

::: api mx_ramptb( valueb, valuet, texcoord? ) : Node - Linear vertical ramp interpolating from `valueb` at `v=0` to `valuet` at `v=1`.
- **valueb**: `Node | Color | number` - Bottom value at `v = 0`.
- **valuet**: `Node | Color | number` - Top value at `v = 1`.
- **texcoord**: `vec2` - (Optional) UV coordinates. Defaults to `uv()`.
:::

::: api mx_ramp4( valuetl, valuetr, valuebl, valuebr, texcoord? ) : Node - Bilinear 4-corner ramp interpolating four corner values across UV space.
- **valuetl**: `Node | Color | number` - Top-Left value `(0, 1)`.
- **valuetr**: `Node | Color | number` - Top-Right value `(1, 1)`.
- **valuebl**: `Node | Color | number` - Bottom-Left value `(0, 0)`.
- **valuebr**: `Node | Color | number` - Bottom-Right value `(1, 0)`.
- **texcoord**: `vec2` - (Optional) UV coordinates. Defaults to `uv()`.
:::

::: api mx_splitlr( valuel, valuer, center?, texcoord? ) : Node - Anti-aliased horizontal step splitting `valuel` and `valuer` at `center`.
- **valuel**: `Node | Color | number` - Left value.
- **valuer**: `Node | Color | number` - Right value.
- **center**: `Node | float | number` - Split coordinate threshold. Defaults to `0.5`.
- **texcoord**: `vec2` - (Optional) UV coordinates. Defaults to `uv()`.
:::

::: api mx_splittb( valueb, valuet, center?, texcoord? ) : Node - Anti-aliased vertical step splitting `valueb` and `valuet` at `center`.
- **valueb**: `Node | Color | number` - Bottom value.
- **valuet**: `Node | Color | number` - Top value.
- **center**: `Node | float | number` - Split coordinate threshold. Defaults to `0.5`.
- **texcoord**: `vec2` - (Optional) UV coordinates. Defaults to `uv()`.
:::

::: api mx_transform_uv( uv_scale?, uv_offset?, uv_geo? ) : vec2 - Scales and offsets 2D UV texture coordinates.
- **uv_scale**: `Node | vec2 | number` - Scale factor. Defaults to `1`.
- **uv_offset**: `Node | vec2 | number` - Translation offset. Defaults to `0`.
- **uv_geo**: `vec2` - Base UV coordinates. Defaults to `uv()`.
:::

::: api mx_place2d( texcoord, pivot?, scale?, rotate?, offset?, operationorder? ) : vec2 - Full 2D texture coordinate placement matrix transformation.
- **texcoord**: `vec2` - Base UV coordinates.
- **pivot**: `vec2` - Center pivot point. Defaults to `vec2(0, 0)`.
- **scale**: `vec2` - Coordinate scale factors `(u, v)`. Defaults to `vec2(1, 1)`.
- **rotate**: `float | number` - Rotation angle in degrees. Defaults to `0`.
- **offset**: `vec2` - Translation offset vector. Defaults to `vec2(0, 0)`.
- **operationorder**: `int | number` - Transformation order: `0: SRT` (Scale, Rotate, Translate), `1: TRS` (Translate, Rotate, Scale). Defaults to `0`.
:::

::: api mx_rotate2d( input, amount? ) : vec2 - Rotates a 2D vector by `amount` degrees around the origin.
- **input**: `vec2` - Vector to rotate.
- **amount**: `float | number` - Rotation angle in degrees. Defaults to `0`.
:::

::: api mx_rotate3d( input, amount?, axis? ) : vec3 - Rotates a 3D vector around an arbitrary 3D axis by `amount` degrees using Rodrigues' rotation formula.
- **input**: `vec3` - 3D vector or position to rotate.
- **amount**: `float | number` - Rotation angle in degrees. Defaults to `0`.
- **axis**: `vec3` - Rotation axis vector (automatically normalized). Defaults to `vec3(0, 1, 0)`.
:::

::: api mx_heighttonormal( input, scale?, texcoord? ) : vec3 - Reconstructs tangent-space surface normal vectors from a scalar procedural height field using Sobel screen/UV partial derivatives.
- **input**: `Node | float` - Scalar height input node.
- **scale**: `float | number` - Bump/height strength scale factor. Defaults to `1`.
- **texcoord**: `vec2` - Texture coordinate node. Defaults to `uv()`.
:::

::: api mx_safepower( in1, in2? ) : Node - Computes `sign(in1) * |in1|^in2`, safely preserving sign without NaN errors on negative inputs.
- **in1**: `Node | float` - Base input value.
- **in2**: `Node | float | number` - Exponent. Defaults to `1`.
:::

::: api mx_contrast( input, amount?, pivot? ) : Node - Adjusts contrast around a midpoint pivot.
- **input**: `Node | float | vec3` - Input value or color.
- **amount**: `float | number` - Contrast multiplier factor. Defaults to `1`.
- **pivot**: `float | number` - Center pivot value. Defaults to `0.5`.
:::

::: api mx_smoothstep( inNode, low?, high? ) : Node - Hermite smoothstep interpolation with safe fallback to prevent zero-range division artifacts.
- **inNode**: `Node | float` - Input value.
- **low**: `Node | float | number` - Lower bound. Defaults to `0`.
- **high**: `Node | float | number` - Upper bound. Defaults to `1`.
:::


/* Draws a Swarm with three.js: one Points object, one ShaderMaterial, one draw call for every particle of every Dot.

   The geometry's attributes wrap the swarm's own output arrays (no copy); each frame only the used range is
   re-uploaded. Colours arrive as sRGB and are written as they are (no colour-space chunk), like CSS colours.

   Blending is premultiplied (ONE, ONE_MINUS_SRC_ALPHA) for both themes, so the theme is a uniform, never a program
   rebuild: on dark, a particle's halo writes colour with little alpha, which adds light (a glow); on light, particles
   are crisp, opaque-cored dots. The canvas is transparent and composites over the page. */
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from "three";
import type { Swarm } from "./swarm";

const VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aGrain;
uniform float uPx;
uniform float uDark;
uniform float uGlow;
varying vec3 vColor;
varying float vAlpha;
varying float vGrain;
varying float vSpan;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vGrain = aGrain;
  // The sprite is larger than the core: room for anti-aliasing (light) or the halo (dark).
  float span = aGrain > 4.5 ? 1.0 : mix(1.4, 1.0 + 2.2 * uGlow, uDark);
  vSpan = span;
  gl_PointSize = aAlpha <= 0.002 ? 0.0 : aSize * span * uPx;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uDark;
uniform float uGlow;
varying vec3 vColor;
varying float vAlpha;
varying float vGrain;
varying float vSpan;
void main() {
  // p: the core's radius is 1.
  vec2 p = (gl_PointCoord * 2.0 - 1.0) * vSpan;
  if (vGrain > 4.5) {
    // Floor shadow (light) or glow pool (dark): a flat soft ellipse.
    vec2 q = vec2(p.x, p.y * 3.4);
    float s = exp(-dot(q, q) * 2.4) * (1.0 - smoothstep(0.55, 1.0, length(p))) * vAlpha;
    gl_FragColor = vec4(vColor * s, s * mix(1.0, 0.2, uDark));
    return;
  }
  float d;
  if (vGrain < 0.5) d = length(p);
  else if (vGrain < 1.5) d = max(abs(p.x), abs(p.y)) * 1.1;
  else if (vGrain < 2.5) {
    vec2 a = abs(p);
    d = min(max(a.x * 2.4, a.y), max(a.y * 2.4, a.x));
  }
  else if (vGrain < 3.5) d = (abs(p.x) + abs(p.y)) * 0.85;
  else d = abs(length(p) - 0.7) * 3.0;
  float aa = max(fwidth(d), 0.001) * 1.1;
  float core = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
  float r2 = dot(p, p);
  float glow = uDark * uGlow * exp(-r2 * 0.75) * 0.6 * (1.0 - core);
  float light = core + glow;
  float alpha = core + glow * 0.3;
  gl_FragColor = vec4(vColor * light * vAlpha, alpha * vAlpha);
}
`;

type Attr = { name: string; size: number; get: (s: Swarm) => Float32Array };
const ATTRS: readonly Attr[] = [
  { name: "position", size: 3, get: (s) => s.pos },
  { name: "aColor", size: 3, get: (s) => s.color },
  { name: "aSize", size: 1, get: (s) => s.size },
  { name: "aAlpha", size: 1, get: (s) => s.alpha },
  { name: "aGrain", size: 1, get: (s) => s.grain },
];

export class SwarmRenderer {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new OrthographicCamera(0, 1, 0, 1, 0.1, 10);
  private geometry = new BufferGeometry();
  private material: ShaderMaterial;
  private points: Points;
  private version = -1;
  private width = 1;
  private height = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.camera.position.z = 1;
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uPx: { value: 1 }, uDark: { value: 0 }, uGlow: { value: 0.75 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
    });
    this.points = new Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  /** CSS px size of the drawing area and the device pixel ratio (capped at 2). */
  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const px = Math.min(2, Math.max(1, dpr));
    this.renderer.setPixelRatio(px);
    this.renderer.setSize(this.width, this.height, false);
    // y down, in CSS px: (0, 0) is the top-left corner.
    this.camera.left = 0;
    this.camera.right = this.width;
    this.camera.top = 0;
    this.camera.bottom = this.height;
    this.camera.updateProjectionMatrix();
    const uPx = this.material.uniforms.uPx;
    if (uPx) uPx.value = px;
  }

  render(swarm: Swarm): void {
    if (swarm.version !== this.version) {
      this.version = swarm.version;
      // New arrays (the swarm grew or shrank): the old attributes' GPU buffers go with the old geometry.
      if (this.geometry.getAttribute("position")) {
        this.geometry.dispose();
        this.geometry = new BufferGeometry();
        this.points.geometry = this.geometry;
      }
      for (const a of ATTRS) {
        const attr = new BufferAttribute(a.get(swarm), a.size);
        attr.setUsage(DynamicDrawUsage);
        this.geometry.setAttribute(a.name, attr);
      }
    }
    for (const a of ATTRS) {
      const attr = this.geometry.getAttribute(a.name) as BufferAttribute | undefined;
      if (!attr) continue;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, swarm.count * a.size);
      attr.needsUpdate = true;
    }
    this.geometry.setDrawRange(0, swarm.count);
    const u = this.material.uniforms;
    if (u.uDark) u.uDark.value = swarm.dark ? 1 : 0;
    if (u.uGlow) u.uGlow.value = swarm.style.glow;
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Frees the GPU resources. `loseContext` also gives the WebGL context back to the browser (it caps live contexts):
   * only on a true unmount, never when the same canvas gets a new renderer (a look change, StrictMode's re-run).
   */
  dispose(loseContext = false): void {
    this.geometry.dispose();
    this.material.dispose();
    if (loseContext) this.renderer.forceContextLoss();
    this.renderer.dispose();
  }
}

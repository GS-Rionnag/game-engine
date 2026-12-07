// Test stand-in for the parts of three.js the Three adapter touches (the Vitest alias for "three"; never shipped).
export class WebGLRenderer {
  readonly domElement = {};
  autoClear = true;
  loop: unknown = null;
  readonly xr = { setAnimationLoop(_cb: unknown): void {} };
  setPixelRatio(): void {}
  setSize(): void {}
  clear(): void {}
  clearDepth(): void {}
  render(): void {}
  setAnimationLoop(cb: unknown): void {
    this.loop = cb;
  }
}
export class Scene {}
export class PerspectiveCamera {}
export class OrthographicCamera {}

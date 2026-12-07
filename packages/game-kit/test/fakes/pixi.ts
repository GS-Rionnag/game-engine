// Test stand-in for the parts of PixiJS 8 the Pixi adapter touches (the Vitest alias for "pixi.js"; never shipped).
export class Ticker {
  static readonly shared = new Ticker();
  static readonly system = new Ticker();
  autoStart = true;
  started = false;
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.started = false;
  }
}

export class Container {
  readonly children: Container[] = [];
  visible = true;
  alpha = 1;
  addChild(c: Container): void {
    this.children.push(c);
  }
}
export class Text extends Container {}
export class BitmapText extends Container {}
export class HTMLText extends Container {}

export class Application {
  readonly stage = new Container();
  readonly canvas = {};
  readonly ticker = new Ticker();
  readonly renderer = { render(): void {} };
  async init(_options: unknown): Promise<void> {}
  start(): void {
    this.ticker.start();
  }
}

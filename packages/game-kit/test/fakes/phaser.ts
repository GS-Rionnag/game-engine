// Test stand-in for the parts of Phaser 4 the Phaser adapter touches (the Vitest alias for "phaser"; never shipped).
class TimeStep {
  running = true;
  readonly raf = { start: (): void => undefined };
  sleep(): void {
    this.running = false;
  }
  wake(): void {
    this.running = true;
  }
  start(): void {
    this.running = true;
  }
  step(): void {}
  stepLimitFPS(): void {}
}

class Scene {
  readonly children = { list: [] as unknown[] };
  game: Game | undefined;
}

class Game {
  readonly loop = new TimeStep();
  readonly updates: [number, number][] = [];
  renders = 0;
  readonly scene = {
    update: (time: number, delta: number): void => {
      this.updates.push([time, delta]);
    },
    render: (): void => {
      this.renders++;
    },
  };
  readonly renderer = { preRender(): void {}, postRender(): void {} };
  readonly events = { emit(): void {} };
  constructor(config: { scene: new () => Scene }) {
    const s = new config.scene();
    s.game = this;
    queueMicrotask(() => (s as unknown as { create(): void }).create());
  }
  step(): void {}
  headlessStep(): void {}
}

const Phaser = {
  AUTO: 0,
  Scene,
  Game,
  GameObjects: { Container: class {}, Text: class {}, BitmapText: class {} },
  Core: { Events: { PRE_RENDER: "prerender", POST_RENDER: "postrender" } },
  Math: { RND: { sow(): void {} } },
};
export default Phaser;

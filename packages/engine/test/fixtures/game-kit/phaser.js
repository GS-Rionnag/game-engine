// Fixture kit (synthetic): a fake "phaser" IIFE. Never the real engine.
(() => {
  "use strict";
  const kit = (globalThis.__CE_KIT__ ??= {});
  class Game {
    constructor(config) {
      this.config = config;
    }
  }
  kit["phaser"] = { VERSION: "fixture", Game };
})();

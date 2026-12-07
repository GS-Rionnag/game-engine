// Fixture kit (synthetic): a fake "planck" IIFE, optional for canvas games.
(() => {
  "use strict";
  const kit = (globalThis.__CE_KIT__ ??= {});
  kit["planck"] = { Vec2: (x, y) => ({ x, y }) };
})();

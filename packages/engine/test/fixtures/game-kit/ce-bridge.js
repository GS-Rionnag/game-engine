// Fixture kit (synthetic): the tester bridge stand-in. Loaded before game.js in test builds only.
(() => {
  "use strict";
  let registered = null;
  Object.defineProperty(globalThis, "__CE_REGISTER__", {
    value: (r) => {
      if (registered) throw new Error("registered twice");
      registered = r;
    },
  });
  Object.defineProperty(globalThis, "__CE_TEST__", {
    value: Object.freeze({ version: 1, registered: () => registered !== null }),
  });
})();

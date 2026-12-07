// Preloaded into the app's main process by studio-build.spec.ts (`electron -r <this file> <app>`): it records
// every BrowserWindow's `show` and `focus` from the very first window on. Electron's module is not ready while preload
// modules load, so it attaches on the next tick: after the app's main script ran, before `ready` (no window can
// exist yet). Anything else that loads it (not Electron's main process) skips it.
if (process.versions.electron && process.type === "browser") {
  const log = { shown: [], focused: [], windows: 0 };
  globalThis.__ceWindowWatch = log;
  process.nextTick(() => {
    const { app } = require("electron");
    app.on("browser-window-created", (_event, w) => {
      log.windows += 1;
      const id = `window ${w.id}`;
      w.on("show", () => log.shown.push(id));
      w.on("focus", () => log.focused.push(id));
    });
  });
}

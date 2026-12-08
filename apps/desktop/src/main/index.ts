import { access, mkdir, readdir, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { GetDatasetRequest, GetDatasetResponse, IpcChannels } from "@ce/contracts";
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  session,
  utilityProcess,
} from "electron";
import { PLAYER_FRAME_URL } from "../shared/player-protocol";
import { createAccountsWiring } from "./accounts-wiring";
import { createDatasetService } from "./dataset-service";
import { findForbiddenDebugSwitch } from "./debug-switches";
import { createEngineClient, type HostHandle } from "./engine-client";
import { GAME_ORIGIN, GAME_SCHEME, gameSchemeHandler, SHELL_URL } from "./game-scheme";
import { hiddenWindowOptions, isHidden } from "./hidden-mode";
import { hostEnv } from "./host-env";
import { resolveKitPaths } from "./kit-paths";
import { createPassageService } from "./passage-service";
import { createPlayBridge } from "./play-bridge";
import { PLAYER_HOST, PLAYER_SCHEME, playerCsp, resolvePlayerAsset } from "./player-scheme";
import {
  quitsWhenAllWindowsClosed,
  STUDIO_CLI_QUIT_GRACE_MS,
  studioCliQuitLine,
} from "./quit-policy";
import { createRenderPool, electronPool } from "./render-pool";
import { createSecretsStore, safeStorageCipher } from "./secrets";
import { createSettingsStore } from "./settings-store";
import { frameNavigationAllowed, originOf } from "./url-policy";
import { registerUsageIpc, sendUsageChanged } from "./usage-ipc";
import { createUsageService } from "./usage-service";
import { windowBackground } from "./window-theme";
import { resolveWorldsDir } from "./worlds-dir";

/** Production renderer is served from this privileged scheme so CSP can be sent as a real header. */
const APP_SCHEME = "ce-app";
const APP_HOST = "main";
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const PLAYER_ORIGIN = `${PLAYER_SCHEME}://${PLAYER_HOST}`;

const devServerUrl: string | undefined =
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "string" && MAIN_WINDOW_VITE_DEV_SERVER_URL !== ""
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : undefined;

const appOrigin = devServerUrl ? new URL(devServerUrl).origin : APP_ORIGIN;

function buildAppCsp(): string {
  const dev = devServerUrl ? new URL(devServerUrl) : undefined;
  const devHttp = dev ? ` ${dev.origin}` : "";
  const devWs = dev ? ` ws://${dev.host}` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${devHttp}`,
    `style-src 'self' 'unsafe-inline'${devHttp}`,
    "img-src 'self' data:",
    // The player frame, and the board's live game (R5: the latest play dist on `ce-game:`).
    `frame-src ${PLAYER_ORIGIN} ${GAME_ORIGIN}`,
    `connect-src 'self'${devHttp}${devWs}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const APP_CSP = buildAppCsp();
const PLAYER_CSP = playerCsp(appOrigin);
// A packaged build never exposes a debugger, even if the launcher passes the switch.
const forbiddenSwitch = app.isPackaged ? findForbiddenDebugSwitch(process.argv) : undefined;
if (forbiddenSwitch) {
  console.error(
    `Refusing to start: debugging switch ${forbiddenSwitch} is not allowed in a packaged build`,
  );
  app.exit(1);
}
const devDebug = process.env.CE_DEV_DEBUG === "1" && !app.isPackaged;

// Must run before `ready`.
if (devDebug) {
  // 9222 by default; `CE_DEV_DEBUG_PORT` moves it when another dev instance already holds 9222 (dev only).
  const port = /^[0-9]{4,5}$/.test(process.env.CE_DEV_DEBUG_PORT ?? "")
    ? (process.env.CE_DEV_DEBUG_PORT as string)
    : "9222";
  app.commandLine.appendSwitch("remote-debugging-port", port);
}

// Dev/test isolation (ignored in a packaged build): tests and e2e never touch the owner's profile.
// The userData override has to land before anything reads it (the settings and secrets stores below).
const testUserDataDir = app.isPackaged ? undefined : process.env.CE_USER_DATA_DIR;
if (testUserDataDir) app.setPath("userData", testUserDataDir);
const discoveryHome = (app.isPackaged ? undefined : process.env.CE_DISCOVERY_HOME) || os.homedir();

/*
 * The game frame scheme (R/Q C22, name frozen): `ce-game://game/<worldId>/<gameId>/<distKey>/<file>`. Privileged here,
 * before `ready`. Q1's `gameSchemeHandler` serves it: the render pool mounts it on its own partitions, and the main
 * window's session mounts it for the board's play dists (see `whenReady`).
 */

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  // Player frame: no CORS, no fetch API, no CSP bypass, no service workers.
  { scheme: PLAYER_SCHEME, privileges: { standard: true, secure: true } },
  // Game frames (test and play dists): the same posture as the player frame.
  { scheme: GAME_SCHEME, privileges: { standard: true, secure: true } },
]);

let mainWindow: BrowserWindow | null = null;

const worldsDir = resolveWorldsDir({
  packaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  override: process.env.CE_WORLDS_DIR,
});
const getPassage = createPassageService(worldsDir);
const datasets = createDatasetService(worldsDir);
const userDataDir = app.getPath("userData");
const settings = createSettingsStore(path.join(userDataDir, "settings.json"));
const cipher = safeStorageCipher();
const secrets = createSecretsStore(path.join(userDataDir, "secrets"), cipher);

// The game kit, the esbuild binary and the games folder: fixed resources when packaged, overridable in dev/tests.
const kitPaths = resolveKitPaths({
  packaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  userDataDir,
  flavor: __CE_KIT_FLAVOR__,
  env: process.env,
});
if (kitPaths === null) {
  console.error(
    `Game builds are disabled: this package was built with the ${__CE_KIT_FLAVOR__} test game kit.`,
  );
} else if (!app.isPackaged && __CE_KIT_FLAVOR__ === "fixture") {
  console.warn(
    "Using the synthetic FIXTURE game kit (stub engines): games build only as test fixtures. " +
      "For the real kit run `npm run kit:install && npm run kit:build`, then restart.",
  );
}

// The dev CLI (`npm run studio:make -- <script.json>`, R2 B20): one scripted build in the engine host, no window.
// Never in a packaged app: main ignores the switch, and host-env strips it (and its worlds folder) from the host.
const studioCli = app.isPackaged ? undefined : process.env.CE_STUDIO_CLI;

// One gated env for the host and the accounts store, so a packaged build never sees dev CLI overrides in either.
// With no kit paths the host gets no kit and no esbuild binary, so it never starts a build worker.
// The studio kit (our skills) is resources/studio-kit when packaged (Forge extraResource), the repo's in dev. Its lock
// and role map are baked into the host bundle; the files there are verified against them.
const engineEnv = hostEnv(process.env, {
  packaged: app.isPackaged,
  worldsDir,
  ...(kitPaths !== null ? { kit: kitPaths } : {}),
  studioKitDir: app.isPackaged
    ? path.join(process.resourcesPath, "studio-kit")
    : path.resolve(app.getAppPath(), "..", "..", "studio-kit"),
});

// The render pool (Q1): hidden game windows for the host's play sessions (proof, fuzz, testers, critics). It is never
// shown or focused; it dies with the engine host (the bridge's `hostExited`) and on quit.
const gamesRoot = kitPaths?.gamesDir ?? path.join(userDataDir, "games");
const pool = createRenderPool({
  electron: electronPool({ app, BrowserWindow, session }),
  gamesRoot,
  log: (line) => console.warn(`[pool] ${line}`),
});
/** The host's play messages run on the pool; results go back to whichever host is up (the engine client's). */
let postPlayResult: (message: unknown) => void = () => {};
const playBridge = createPlayBridge({
  pool,
  post: (m) => postPlayResult(m),
  log: (line) => console.warn(`[play] ${line}`),
});

function forkEngineHost(): HostHandle {
  const child = utilityProcess.fork(path.join(__dirname, "engine-host.cjs"), [], {
    serviceName: "engine-host",
    env: engineEnv,
  });
  return {
    postMessage: (message) => child.postMessage(message),
    kill: () => {
      child.kill();
    },
    onMessage: (cb) => {
      child.on("message", cb);
    },
    onExit: (cb) => {
      child.on("exit", cb);
    },
  };
}

const engine = createEngineClient({
  fork: forkEngineHost,
  play: playBridge,
  sendEvent: (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.engineEvent, event);
    }
  },
});

postPlayResult = (m) => engine.postToHost(m);

const accounts = createAccountsWiring({
  settings,
  secrets,
  secretsAvailable: () => cipher.isAvailable(),
  engine,
  fs: {
    readdir: (dir) => readdir(dir),
    exists: (p) =>
      access(p).then(
        () => true,
        () => false,
      ),
    readFile: (p) => readFile(p, "utf8"),
    realpath: (p) => realpath(p),
    mkdir: (dir, opts) => mkdir(dir, opts),
    rm: (target, opts) => rm(target, opts),
  },
  env: engineEnv,
  homedir: discoveryHome,
  userDataDir,
  getWindow: () => mainWindow,
  // Only ever runs on a user click (the accounts pickDir handler).
  pickDir: async () => {
    const options = { properties: ["openDirectory" as const] };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  },
});

// Probes through the engine host; polls only while the window is focused (see the focus wiring in
// createWindow). Pushes every change to the renderer, so the meter never has to poll.
const usage = createUsageService({
  engine,
  accounts: {
    list: () => accounts.store.list(),
    resolveAccountEnv: (id) => accounts.store.resolveAccountEnv(id),
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
  onChanged: (snapshot) => sendUsageChanged(() => mainWindow, snapshot),
});
// An account was added, edited, removed or signed in or out: drop what is gone and probe what changed.
// Forced, so a probe already running (with the old login) is followed by one that sees the change.
accounts.onChanged((id) => {
  void usage.refresh(id === undefined ? { force: true } : { accountId: id, force: true });
});

/** Only the main window's own top-level app frame may call the engine. */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return (
    mainWindow !== null &&
    event.sender === mainWindow.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    isAppUrl(event.senderFrame.url)
  );
}

function registerIpc(): void {
  const guarded =
    <A extends unknown[], R>(handler: (...args: A) => R) =>
    (event: IpcMainInvokeEvent, ...args: A): R => {
      if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender");
      return handler(...args);
    };
  ipcMain.handle(
    IpcChannels.startBuild,
    guarded((payload: unknown) => accounts.startBuild(payload)),
  );
  ipcMain.handle(
    IpcChannels.cancelBuild,
    guarded((payload: unknown) => engine.cancelBuild(payload)),
  );
  // Studio (R5): every customer decision goes to the host, which journals it with origin "host".
  ipcMain.handle(
    IpcChannels.answerRound,
    guarded((payload: unknown) => engine.answerRound(payload)),
  );
  ipcMain.handle(
    IpcChannels.approveBrief,
    guarded((payload: unknown) => engine.approveBrief(payload)),
  );
  ipcMain.handle(
    IpcChannels.crewControl,
    guarded((payload: unknown) => engine.crewControl(payload)),
  );
  ipcMain.handle(
    IpcChannels.readProjectFile,
    guarded((payload: unknown) => engine.readProjectFile(payload)),
  );
  ipcMain.handle(
    IpcChannels.listProjectFiles,
    guarded((payload: unknown) => engine.listProjectFiles(payload)),
  );
  ipcMain.handle(
    IpcChannels.sendMessage,
    guarded((payload: unknown) => engine.sendMessage(payload)),
  );
  ipcMain.handle(
    IpcChannels.getDataset,
    guarded(async (payload: unknown) => {
      const { worldId } = GetDatasetRequest.parse(payload);
      return GetDatasetResponse.parse(await datasets.get(worldId));
    }),
  );
  ipcMain.handle(
    IpcChannels.getPassage,
    guarded((payload: unknown) => getPassage(payload)),
  );
  ipcMain.handle(
    IpcChannels.getSettings,
    guarded(() => settings.get()),
  );
  ipcMain.handle(
    IpcChannels.setSettings,
    guarded((payload: unknown) => settings.set(payload)),
  );
  ipcMain.handle(
    IpcChannels.getStatus,
    guarded(() => engine.getStatus()),
  );
  accounts.registerIpc((channel, handler) => ipcMain.handle(channel, guarded(handler)));
  registerUsageIpc({
    handle: (channel, handler) => ipcMain.handle(channel, guarded(handler)),
    service: usage,
    now: () => Date.now(),
  });
}

let shuttingDown = false;
/** The studio CLI's engine host while it runs (Z-L1c). */
let cliHost: HostHandle | undefined;
let cliQuitting = false;
app.on("before-quit", (event) => {
  // Studio CLI: a quit (Ctrl+C, the OS) stops the build first, so the host still writes its summary line; if it
  // can't within the grace, main writes a "quit" summary itself. The host's exit then ends the app.
  if (studioCli !== undefined && cliHost !== undefined) {
    event.preventDefault();
    if (cliQuitting) return;
    cliQuitting = true;
    cliHost.postMessage({ kind: "shutdown" });
    setTimeout(() => {
      console.log(studioCliQuitLine("the app quit before the build ended"));
      pool.destroyAll();
      app.exit(1);
    }, STUDIO_CLI_QUIT_GRACE_MS).unref();
    return;
  }
  // Before the host goes away: a probe still running must not fork it again.
  usage.dispose();
  // No pool window outlives the app (nor waits for the host's shutdown).
  pool.destroyAll();
  if (shuttingDown || !engine.hasHost()) return;
  shuttingDown = true;
  event.preventDefault();
  void engine.shutdown().finally(() => app.quit());
});

function rendererDir(name: string): string {
  return path.join(__dirname, "..", "renderer", name);
}

function errorResponse(status: number, csp: string): Response {
  return new Response(null, {
    status,
    headers: { "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" },
  });
}

function registerAppProtocol(): void {
  const root = rendererDir(MAIN_WINDOW_VITE_NAME);
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      let url: URL;
      let relative: string;
      try {
        url = new URL(request.url);
        relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
      } catch {
        return errorResponse(400, APP_CSP);
      }
      if (url.host !== APP_HOST) return errorResponse(404, APP_CSP);
      const filePath = path.resolve(root, `.${relative}`);
      if (!filePath.startsWith(root + path.sep)) return errorResponse(404, APP_CSP);
      const upstream = await net.fetch(pathToFileURL(filePath).toString());
      if (!upstream.ok) return errorResponse(404, APP_CSP);
      const headers = new Headers(upstream.headers);
      headers.set("Content-Security-Policy", APP_CSP);
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch {
      // Missing file (net.fetch rejects) or any other failure; never leak details.
      return errorResponse(404, APP_CSP);
    }
  });
}

function registerPlayerProtocol(): void {
  const root = rendererDir("player_frame");
  protocol.handle(PLAYER_SCHEME, async (request) => {
    let status = 404;
    try {
      const asset = resolvePlayerAsset(request.url, request.method);
      if (!asset.ok) {
        status = asset.status;
        return errorResponse(asset.status, PLAYER_CSP);
      }
      // An allowlisted bare file name joined to a fixed directory: no traversal is possible.
      const body = request.method === "HEAD" ? null : await readFile(path.join(root, asset.file));
      status = 200;
      return new Response(body, {
        status,
        headers: {
          "Content-Type": asset.contentType,
          "Content-Security-Policy": PLAYER_CSP,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      status = 404;
      return errorResponse(404, PLAYER_CSP);
    } finally {
      if (devDebug) console.log(`[ce-player] ${status} ${request.method} ${request.url}`);
    }
  });
}

/** CSP per response URL: the app policy for app documents, the frame policy for ce-player. */
function cspFor(url: string): string | undefined {
  const origin = originOf(url);
  if (origin === appOrigin) return APP_CSP;
  if (origin === PLAYER_ORIGIN) return PLAYER_CSP;
  return undefined;
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.webRequest.onHeadersReceived((details, callback) => {
    const csp = cspFor(details.url);
    if (!csp) {
      callback({});
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(details.responseHeaders ?? {}).filter(
        ([name]) => name.toLowerCase() !== "content-security-policy",
      ),
    );
    callback({ responseHeaders: { ...headers, "Content-Security-Policy": [csp] } });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // HID / serial / USB devices and their pickers, screen capture, downloads: all denied.
  ses.setDevicePermissionHandler(() => false);
  ses.on("select-hid-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  ses.on("select-serial-port", (event, _ports, _wc, callback) => {
    event.preventDefault();
    callback("");
  });
  ses.on("select-usb-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  ses.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  ses.on("will-download", (event) => event.preventDefault());
}

function isAppUrl(raw: string): boolean {
  return originOf(raw) === appOrigin;
}

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  // Covers iframes too: a subframe may only load the player page or a game page (`ce-game://game/…`), directly inside
  // the app's own main frame; a pool window's shell (`ce-game://shell/`) may frame only a game page. The pool adds its
  // own stricter rules on its windows (no navigation after the first load).
  contents.on("will-frame-navigate", (details) => {
    const parent = details.frame?.parent ?? null;
    const allowed = frameNavigationAllowed(
      {
        isMainFrame: details.isMainFrame,
        url: details.url,
        parent: parent ? { url: parent.url, isTop: parent === contents.mainFrame } : null,
      },
      { isAppUrl, playerUrl: PLAYER_FRAME_URL, gameOrigin: GAME_ORIGIN, shellUrl: SHELL_URL },
    );
    if (!allowed) details.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
});

async function createWindow(): Promise<void> {
  // The persisted theme (or the OS, in "system") picks the window colour before anything paints.
  const { theme } = await settings.get();
  const hidden = isHidden(process.env);
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    ...(hidden ? hiddenWindowOptions(process.env) : {}),
    title: "Character Engine",
    show: false,
    backgroundColor: windowBackground(theme, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: !app.isPackaged,
      // Hidden windows are occluded; keep timers and animations running for CDP/Playwright captures.
      backgroundThrottling: !hidden,
      // The board's game makes no sound until the customer clicks inside it (R/Q G42).
      autoplayPolicy: "document-user-activation-required",
    },
  });
  mainWindow = window;
  // The meter polls only while this window has focus (a hidden window never does).
  window.on("focus", () => usage.setFocused(true));
  window.on("blur", () => usage.setFocused(false));
  if (!hidden) window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    usage.setFocused(false);
    if (mainWindow === window) mainWindow = null;
  });
  void window.loadURL(devServerUrl ?? `${APP_ORIGIN}/index.html`);
}

/** Keeps the native window colour (resize / overscroll areas) in step with the theme. */
function syncWindowBackground(): void {
  void settings.get().then(({ theme }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.setBackgroundColor(windowBackground(theme, nativeTheme.shouldUseDarkColors));
    }
  });
}
settings.onChange(syncWindowBackground);
nativeTheme.on("updated", syncWindowBackground);

if (forbiddenSwitch || !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || isHidden(process.env)) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    // Never in the studio CLI: its only windows are the play pool's, and the host's exit ends the app (Z-L1c).
    if (
      quitsWhenAllWindowsClosed({ platform: process.platform, studioCli: studioCli !== undefined })
    ) {
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });

  void app.whenReady().then(() => {
    hardenSession();
    if (studioCli) {
      // Dev CLI: no window, no IPC; the host runs the script and exits, and the app quits with its code.
      const h = forkEngineHost();
      cliHost = h;
      postPlayResult = (m) => h.postMessage(m);
      h.onMessage((raw) => playBridge.handle(raw));
      h.onExit((code) => {
        cliHost = undefined;
        playBridge.hostExited();
        app.exit(code);
      });
      return;
    }
    registerAppProtocol();
    registerPlayerProtocol();
    // The board's live game (C22): play dists on the main window's session, framed only by the app.
    if (kitPaths !== null) {
      protocol.handle(
        GAME_SCHEME,
        gameSchemeHandler(kitPaths.gamesDir, { frameAncestors: appOrigin }),
      );
    }
    registerIpc();
    // Not awaited: the window must not wait on discovery (it can spawn the CLI a few times).
    void accounts.ensureFirstRun();
    void createWindow();
    // Dev/test only: start the engine host now so its kit self-test runs (kit-host.ts; e2e kit.spec.ts).
    if (!app.isPackaged && process.env.CE_KIT_SELFTEST) void engine.getStatus().catch(() => {});
  });
}

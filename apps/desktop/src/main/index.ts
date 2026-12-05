import path from "node:path";
import { pathToFileURL } from "node:url";
import { IpcChannels } from "@ce/contracts";
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  net,
  protocol,
  session,
  utilityProcess,
} from "electron";
import { createEngineClient, type HostHandle } from "./engine-client";

/** Production renderer is served from this privileged scheme so CSP can be sent as a real header. */
const APP_SCHEME = "ce-app";
const APP_HOST = "main";
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const devServerUrl: string | undefined =
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "string" && MAIN_WINDOW_VITE_DEV_SERVER_URL !== ""
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : undefined;

const appOrigin = devServerUrl ? new URL(devServerUrl).origin : APP_ORIGIN;

function buildCsp(): string {
  const dev = devServerUrl ? new URL(devServerUrl) : undefined;
  const devHttp = dev ? ` ${dev.origin}` : "";
  const devWs = dev ? ` ws://${dev.host}` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${devHttp}`,
    `style-src 'self' 'unsafe-inline'${devHttp}`,
    "img-src 'self' data:",
    "frame-src ce-player:",
    `connect-src 'self'${devHttp}${devWs}`,
  ].join("; ");
}

const CSP = buildCsp();

// Must run before `ready`.
if (process.env.CE_DEV_DEBUG === "1" && !app.isPackaged) {
  app.commandLine.appendSwitch("remote-debugging-port", "9222");
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

let mainWindow: BrowserWindow | null = null;

function forkEngineHost(): HostHandle {
  const child = utilityProcess.fork(path.join(__dirname, "engine-host.cjs"), [], {
    serviceName: "engine-host",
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
  sendEvent: (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.engineEvent, event);
    }
  },
});

/** Only the main window's own app frame may call the engine. */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return (
    mainWindow !== null &&
    event.sender === mainWindow.webContents &&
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
    guarded((payload: unknown) => engine.startBuild(payload)),
  );
  ipcMain.handle(
    IpcChannels.cancelBuild,
    guarded((payload: unknown) => engine.cancelBuild(payload)),
  );
  ipcMain.handle(
    IpcChannels.getStatus,
    guarded(() => engine.getStatus()),
  );
}

let shuttingDown = false;
app.on("before-quit", (event) => {
  if (shuttingDown || !engine.hasHost()) return;
  shuttingDown = true;
  event.preventDefault();
  void engine.shutdown().finally(() => app.quit());
});

function rendererDir(): string {
  return path.join(__dirname, "..", "renderer", MAIN_WINDOW_VITE_NAME);
}

function registerAppProtocol(): void {
  const root = rendererDir();
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response("Not found", { status: 404 });
    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const filePath = path.resolve(root, `.${relative}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    const upstream = await net.fetch(pathToFileURL(filePath).toString());
    const headers = new Headers(upstream.headers);
    headers.set("Content-Security-Policy", CSP);
    return new Response(upstream.body, { status: upstream.status, headers });
  });
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [CSP] },
    });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

function isAppUrl(raw: string): boolean {
  try {
    return new URL(raw).origin === appOrigin;
  } catch {
    return false;
  }
}

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    title: "Character Engine",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(devServerUrl ?? `${APP_ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  void app.whenReady().then(() => {
    hardenSession();
    registerAppProtocol();
    registerIpc();
    createWindow();
  });
}

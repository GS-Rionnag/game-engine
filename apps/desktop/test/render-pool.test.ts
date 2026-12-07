import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gamePageUrl, SHELL_URL } from "../src/main/game-scheme";
import {
  createRenderPool,
  type ImageLike,
  type PoolElectron,
  type PoolWindowOptions,
  type ProcessSample,
  type SessionLike,
  type WindowLike,
} from "../src/main/render-pool";

const DIST = { worldId: "synthetic", gameId: "toy-20261207-abc123", distKey: "9".repeat(64) };
const VP = { width: 640, height: 360 };
const GAME_URL = gamePageUrl(DIST);

type Handler = (...a: never[]) => unknown;

class FakeEmitter {
  readonly handlers = new Map<string, Handler[]>();
  on(event: string, fn: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const h of this.handlers.get(event) ?? []) (h as (...a: unknown[]) => unknown)(...args);
  }
}

function image(width: number, height: number, bgra: number[] = [90, 0, 0, 255]): ImageLike {
  return {
    getSize: () => ({ width, height }),
    toBitmap: () => {
      const b = new Uint8Array(width * height * 4);
      for (let i = 0; i < b.length; i += 4) b.set(bgra, i);
      return b;
    },
    resize: (o) => image(o.width, Math.round((height * o.width) / width), bgra),
    toPNG: () => new Uint8Array([width & 0xff, width >> 8]),
  };
}

class FakeSession extends FakeEmitter {
  handled = new Map<string, (r: Request) => Promise<Response>>();
  onRequest: ((d: { url: string }, cb: (r: { cancel: boolean }) => void) => void) | null = null;
  permReq: ((wc: unknown, p: string, cb: (g: boolean) => void) => void) | null = null;
  permCheck: ((...a: unknown[]) => boolean) | null = null;
  device: ((...a: unknown[]) => boolean) | null = null;
  spell = true;
  cleared = 0;
  readonly protocol = {
    handle: (s: string, h: (r: Request) => Promise<Response>) => this.handled.set(s, h),
    unhandle: (s: string) => this.handled.delete(s),
  };
  readonly webRequest = {
    onBeforeRequest: (l: FakeSession["onRequest"]) => {
      this.onRequest = l;
    },
  };
  setPermissionRequestHandler(h: FakeSession["permReq"]) {
    this.permReq = h;
  }
  setPermissionCheckHandler(h: FakeSession["permCheck"]) {
    this.permCheck = h;
  }
  setDevicePermissionHandler(h: FakeSession["device"]) {
    this.device = h;
  }
  setSpellCheckerEnabled(b: boolean) {
    this.spell = b;
  }
  async clearStorageData() {
    this.cleared++;
  }
  async clearCache() {}
}

class FakeContents extends FakeEmitter {
  muted = false;
  throttled: boolean[] = [];
  openHandler: (() => { action: "deny" }) | undefined;
  frames: {
    url: string;
    osProcessId?: number;
    executeJavaScript: (c: string, g?: boolean) => Promise<unknown>;
  }[] = [];
  exec = vi.fn(async (_code: string) => JSON.stringify({ ok: true, v: 1 }) as unknown);
  capture = vi.fn(async (rect?: { width: number; height: number }) =>
    image(rect?.width ?? 640, rect?.height ?? 360),
  );
  readonly mainFrame = { frames: this.frames, osProcessId: 10 };
  setAudioMuted(m: boolean) {
    this.muted = m;
  }
  setBackgroundThrottling(on: boolean) {
    this.throttled.push(on);
  }
  setWindowOpenHandler(h: () => { action: "deny" }) {
    this.openHandler = h;
  }
  capturePage(rect?: { x: number; y: number; width: number; height: number }) {
    return this.capture(rect);
  }
}

class FakeWindow extends FakeEmitter implements WindowLike {
  readonly webContents = new FakeContents();
  destroyed = false;
  loaded: string[] = [];
  constructor(
    readonly options: PoolWindowOptions,
    private readonly load: "ok" | "hang" | "no-frame" = "ok",
  ) {
    super();
  }
  async loadURL(url: string) {
    this.loaded.push(url);
    if (this.load === "hang") return new Promise<void>(() => undefined);
    const prevented: string[] = [];
    const nav = (u: string, isMainFrame: boolean) =>
      this.webContents.emit("will-frame-navigate", {
        url: u,
        isMainFrame,
        preventDefault: () => prevented.push(u),
      });
    nav(url, true);
    nav(GAME_URL, false);
    if (prevented.length > 0) throw new Error("navigation prevented");
    if (this.load === "ok") {
      this.webContents.frames.push({
        url: GAME_URL,
        osProcessId: 11,
        executeJavaScript: (c) => this.webContents.exec(c),
      });
    }
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
}

function setup(
  o: {
    load?: "ok" | "hang" | "no-frame";
    timeouts?: Record<string, number>;
    metrics?: () => ProcessSample[];
  } = {},
) {
  const windows: FakeWindow[] = [];
  const sessions: { partition: string; ses: FakeSession }[] = [];
  const electron: PoolElectron = {
    createWindow: (opts) => {
      const w = new FakeWindow(opts, o.load);
      windows.push(w);
      return w;
    },
    fromPartition: (partition) => {
      const ses = new FakeSession();
      sessions.push({ partition, ses });
      return ses as unknown as SessionLike;
    },
    ...(o.metrics !== undefined ? { metrics: o.metrics } : {}),
  };
  const logs: string[] = [];
  const pool = createRenderPool({
    electron,
    gamesRoot: "C:/games",
    timeouts: { load: 200, call: 100, admitWait: 100, marker: 50, ...o.timeouts },
    log: (l) => logs.push(l),
  });
  return { pool, windows, sessions, logs };
}

describe("render pool: hardening", () => {
  it("creates hidden, unfocusable, off-screen, muted, sandboxed windows on non-persistent partitions", async () => {
    const { pool, windows, sessions } = setup();
    await pool.open(DIST, "tester", VP);
    const w = windows[0] as FakeWindow;
    expect(w.options).toMatchObject({
      show: false,
      focusable: false,
      skipTaskbar: true,
      x: -32000,
      y: -32000,
      width: 640,
      height: 360,
      useContentSize: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
        disableDialogs: true,
        backgroundThrottling: false,
      },
    });
    expect(w.options.webPreferences).not.toHaveProperty("preload");
    expect(w.options.webPreferences.session).toBe(sessions[0]?.ses);
    expect(w.webContents.muted).toBe(true);
    expect(w.loaded).toEqual([SHELL_URL]);
    expect(sessions[0]?.partition).toMatch(/^ce-play-[0-9]+-0-0$/);
    expect(sessions[0]?.partition.startsWith("persist:")).toBe(false);
    await pool.open(DIST, "tester", VP);
    expect(sessions[1]?.partition).not.toBe(sessions[0]?.partition);
  });

  it("denies permissions, devices, downloads and every request outside ce-game/blob/data", async () => {
    const { pool, sessions } = setup();
    await pool.open(DIST, "tester", VP);
    const ses = sessions[0]?.ses as FakeSession;
    const granted: boolean[] = [];
    ses.permReq?.(null, "media", (g) => granted.push(g));
    ses.permReq?.(null, "notifications", (g) => granted.push(g));
    expect(granted).toEqual([false, false]);
    expect(ses.permCheck?.()).toBe(false);
    expect(ses.device?.()).toBe(false);
    expect(ses.spell).toBe(false);
    const cancel = (url: string) => {
      let r: boolean | undefined;
      ses.onRequest?.({ url }, (x) => {
        r = x.cancel;
      });
      return r;
    };
    expect(cancel(GAME_URL)).toBe(false);
    expect(cancel("blob:ce-game://game/abc")).toBe(false);
    expect(cancel("data:image/png;base64,AAAA")).toBe(false);
    for (const u of [
      "https://example.com/",
      "http://127.0.0.1:9222/",
      "file:///C:/x",
      "ws://x",
      "ce-app://app/",
    ]) {
      expect(cancel(u)).toBe(true);
    }
    const dl = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    ses.emit("will-download", dl);
    expect(dl.prevented).toBe(true);
    expect(ses.handled.has("ce-game")).toBe(true);
    expect(pool.stats().denied).toMatchObject({ permissions: 2, requests: 5, downloads: 1 });
  });

  it("denies popups and every navigation after the initial shell → game load", async () => {
    const { pool, windows } = setup();
    await pool.open(DIST, "tester", VP);
    const wc = (windows[0] as FakeWindow).webContents;
    expect(wc.openHandler?.()).toEqual({ action: "deny" });
    const ev = (url: string, isMainFrame = false) => {
      let prevented = false;
      const e = {
        url,
        isMainFrame,
        preventDefault: () => {
          prevented = true;
        },
      };
      return { e, prevented: () => prevented };
    };
    for (const name of ["will-navigate", "will-redirect", "will-attach-webview"]) {
      const x = ev("https://example.com/");
      wc.emit(name, x.e);
      expect(x.prevented()).toBe(true);
    }
    // Even the game's own page URL may not load again once loaded.
    for (const [u, main] of [
      [GAME_URL, false],
      [SHELL_URL, true],
      ["https://example.com/", false],
    ] as const) {
      const x = ev(u, main);
      wc.emit("will-frame-navigate", x.e);
      expect(x.prevented()).toBe(true);
    }
    expect(pool.stats().denied.popups).toBe(1);
  });

  it("destroys a window that is ever shown or focused", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    (windows[0] as FakeWindow).emit("focus");
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    expect(pool.stats().shownOrFocused).toBe(1);
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "crashed" });
  });

  it("never calls show, showInactive or focus (source check)", () => {
    const files = [
      "src/main/render-pool.ts",
      "src/main/game-scheme.ts",
      "src/main/play-protocol.ts",
      "src/main/play-bridge.ts",
      "../../tools/play/smoke.cjs",
    ];
    for (const f of files) {
      const src = readFileSync(path.join(__dirname, "..", f), "utf8");
      expect(src, f).not.toMatch(/\.(show|showInactive|focus)\s*\(/);
    }
  });
});

describe("render pool: calls", () => {
  it("runs one call at a time and answers the frame's string", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    expect(await pool.call(id, { op: "frame" })).toBe(JSON.stringify({ ok: true, v: 1 }));
    const wc = (windows[0] as FakeWindow).webContents;
    expect(wc.exec.mock.calls[0]?.[0]).toContain("T.time.frame()");
    let release = () => {};
    wc.exec.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r("{}");
        }),
    );
    const first = pool.call(id, { op: "state" });
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "busy" });
    release();
    await first;
  });

  it("refuses non-strings and answers over 256 KiB without ending the window", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    const wc = (windows[0] as FakeWindow).webContents;
    wc.exec.mockResolvedValueOnce({ fake: true });
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "invalid" });
    wc.exec.mockResolvedValueOnce("x".repeat(256 * 1024 + 1));
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "too-large" });
    expect(await pool.call(id, { op: "state" })).toBe(JSON.stringify({ ok: true, v: 1 }));
  });

  it("destroys the window on a call timeout, a crash, or unresponsiveness; later calls answer crashed", async () => {
    const { pool, windows } = setup();
    const a = await pool.open(DIST, "tester", VP);
    (windows[0] as FakeWindow).webContents.exec.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    await expect(pool.call(a, { op: "state" })).rejects.toMatchObject({ code: "crashed" });
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    await expect(pool.call(a, { op: "state" })).rejects.toMatchObject({ code: "crashed" });

    const b = await pool.open(DIST, "tester", VP);
    (windows[1] as FakeWindow).webContents.exec.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const pending = pool.call(b, { op: "state" });
    (windows[1] as FakeWindow).webContents.emit("render-process-gone", {}, { reason: "crashed" });
    await expect(pending).rejects.toMatchObject({ code: "crashed" });
    expect((windows[1] as FakeWindow).destroyed).toBe(true);

    const c = await pool.open(DIST, "tester", VP);
    (windows[2] as FakeWindow).webContents.emit("unresponsive");
    await expect(pool.call(c, { op: "state" })).rejects.toMatchObject({ code: "crashed" });
    expect(pool.stats()).toMatchObject({ windows: 0, crashed: 3 });
  });

  it("fails an open whose page never loads or has no game frame, and frees the slot", async () => {
    for (const load of ["hang", "no-frame"] as const) {
      const { pool, windows } = setup({ load });
      await expect(pool.open(DIST, "proof", VP)).rejects.toMatchObject({ code: "crashed" });
      expect((windows[0] as FakeWindow).destroyed).toBe(true);
      expect(pool.stats().byGroup.proof).toBe(0);
    }
  });

  it("collects error-level console messages, capped, for the bridge", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    const wc = (windows[0] as FakeWindow).webContents;
    wc.emit("console-message", { level: "error", message: `Uncaught ${"x".repeat(1000)}` });
    wc.emit("console-message", { level: "info", message: "hello" });
    wc.emit("console-message", {}, 3, "old-style error");
    const errs = pool.takeErrors(id);
    expect(errs).toHaveLength(2);
    expect(errs[0]?.length).toBe(300);
    expect(errs[1]).toBe("old-style error");
    expect(pool.takeErrors(id)).toEqual([]);
  });

  it("captures after the marker shows the frame, scaled to at most 640 px wide", async () => {
    const { pool, windows } = setup({ timeouts: { marker: 1000 } });
    const id = await pool.open(DIST, "critic", { width: 1280, height: 720 });
    const wc = (windows[0] as FakeWindow).webContents;
    // Frame 300 = R 44, G 1, B 90 → BGRA [90, 1, 44, 255]; first a stale marker, then the right one.
    wc.capture
      .mockResolvedValueOnce(image(4, 4, [90, 0, 7, 255]))
      .mockResolvedValueOnce(image(4, 4, [90, 1, 44, 255]));
    const r = await pool.capture(id, 300);
    expect(r.markerOk).toBe(true);
    expect(wc.capture).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1280, height: 720 });
    expect(r.png).toEqual(new Uint8Array([640 & 0xff, 640 >> 8]));
    const late = await pool.capture(id, 301, { x: 10, y: 10, w: 100, h: 50 });
    expect(late.markerOk).toBe(false);
    expect(wc.capture).toHaveBeenLastCalledWith({ x: 10, y: 10, width: 100, height: 50 });
  });
});

describe("render pool: admission and lifecycle", () => {
  it("admits 3 tester/critic, 1 proof, 1 fuzz; a waiting open gets the next free slot or busy", async () => {
    const { pool } = setup({ timeouts: { admitWait: 300 } });
    const ids = await Promise.all([
      pool.open(DIST, "tester", VP),
      pool.open(DIST, "critic", VP),
      pool.open(DIST, "tester", VP),
      pool.open(DIST, "proof", VP),
      pool.open(DIST, "fuzz", VP),
    ]);
    expect(pool.stats().windows).toBe(5);
    const waiting = pool.open(DIST, "critic", VP);
    const proof = pool.open(DIST, "proof", VP);
    pool.close(ids[0] as string);
    await expect(waiting).resolves.toMatch(/^w-\d+$/);
    await expect(proof).rejects.toMatchObject({ code: "busy" });
    expect(pool.stats().byGroup).toEqual({ tester: 3, proof: 1, fuzz: 1 });
  });

  it("destroyAll destroys every window, refuses waiters, and the pool works again after", async () => {
    const { pool, windows, sessions } = setup({ timeouts: { admitWait: 5000 } });
    await pool.open(DIST, "proof", VP);
    const waiting = pool.open(DIST, "proof", VP);
    pool.destroyAll();
    await expect(waiting).rejects.toMatchObject({ code: "busy" });
    expect(windows.every((w) => w.destroyed)).toBe(true);
    expect(sessions[0]?.ses.handled.size).toBe(0);
    expect(sessions[0]?.ses.cleared).toBe(1);
    expect(pool.stats()).toMatchObject({ windows: 0, byGroup: { tester: 0, proof: 0, fuzz: 0 } });
    await expect(pool.open(DIST, "proof", VP)).resolves.toMatch(/^w-/);
  });

  it("closes a window after its idle time", async () => {
    const { pool, windows } = setup({ timeouts: { idle: 30 } });
    const id = await pool.open(DIST, "tester", VP);
    await new Promise((r) => setTimeout(r, 60));
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "closed" });
  });
});

describe("render pool: the owner's PC", () => {
  it("recycles a fixed set of partitions, cleared before reuse", async () => {
    const { pool, sessions } = setup();
    for (let i = 0; i < 20; i++) {
      const id = await pool.open(DIST, "tester", VP);
      pool.close(id);
    }
    const names = new Set(sessions.map((s) => s.partition));
    expect(names.size).toBeLessThanOrEqual(8);
    expect(pool.stats().partitions).toBe(names.size);
    // Every use but a partition's first came after a clear.
    const cleared = sessions.reduce((n, s) => n + s.ses.cleared, 0);
    expect(cleared).toBeGreaterThanOrEqual(20 - names.size);
    // A recycled session keeps one scheme handler at a time and its hardening.
    for (const s of sessions) expect(s.ses.handled.size).toBe(0);
    expect(sessions[0]?.ses.permCheck?.()).toBe(false);
  });

  it("throttles a window between calls and lifts it for each call", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    const wc = (windows[0] as FakeWindow).webContents;
    expect(wc.throttled).toEqual([true]);
    await pool.call(id, { op: "frame" });
    expect(wc.throttled).toEqual([true, false, true]);
  });

  it("ends a window whose shell and game-iframe processes together pass the memory cap", async () => {
    let mem: Record<number, number> = { 10: 600 * 1024, 11: 300 * 1024 };
    const metrics = () =>
      Object.entries(mem).map(([pid, kib]) => ({
        pid: Number(pid),
        memoryKiB: kib,
        cpuPercent: 0,
      }));
    const { pool, windows } = setup({ metrics, timeouts: { watch: 20 } });
    const gone: string[] = [];
    pool.onGone((id) => gone.push(id));
    const id = await pool.open(DIST, "tester", VP);
    await new Promise((r) => setTimeout(r, 60));
    expect(pool.memory()).toEqual({ [id]: 900 });
    expect((windows[0] as FakeWindow).destroyed).toBe(false);
    mem = { 10: 600 * 1024, 11: 600 * 1024 }; // only the iframe's share takes it over
    await new Promise((r) => setTimeout(r, 60));
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    expect(gone).toEqual([id]);
    expect(pool.stats().overMemory).toBe(1);
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "memory" });
  });

  it("ends a window that burns CPU while no call runs", async () => {
    const metrics = () => [
      { pid: 10, memoryKiB: 1, cpuPercent: 30 },
      { pid: 11, memoryKiB: 1, cpuPercent: 40 },
    ];
    const { pool, windows } = setup({ metrics, timeouts: { watch: 20 } });
    const id = await pool.open(DIST, "tester", VP);
    await new Promise((r) => setTimeout(r, 120));
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    expect(pool.stats().overCpu).toBe(1);
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "crashed" });
  });

  it("ends a window that enters HTML fullscreen", async () => {
    const { pool, windows } = setup();
    const id = await pool.open(DIST, "tester", VP);
    (windows[0] as FakeWindow).webContents.emit("enter-html-full-screen");
    expect((windows[0] as FakeWindow).destroyed).toBe(true);
    await expect(pool.call(id, { op: "state" })).rejects.toMatchObject({ code: "crashed" });
  });
});

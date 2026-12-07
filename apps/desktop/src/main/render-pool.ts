import type {
  BrowserWindowConstructorOptions,
  BrowserWindow as ElectronBrowserWindow,
  session as electronSession,
  ProcessMetric,
  WebPreferences,
} from "electron";
import {
  GAME_SCHEME,
  type GameDistRef,
  gamePageUrl,
  gameSchemeHandler,
  SHELL_ORIGIN,
  SHELL_URL,
} from "./game-scheme";
import {
  type CeOpWire,
  frameScript,
  PLAY_CALL_TIMEOUT_MS,
  PLAY_ERROR_CHARS,
  PLAY_ERRORS_MAX,
  PLAY_RESULT_MAX_CHARS,
  type PlayErrorCode,
  type PlayPurpose,
  type Viewport,
  type WindowId,
} from "./play-protocol";

/**
 * The render pool (Q1, R/Q plan C21): hidden windows that run untrusted game code for testers, critics, proof and fuzz.
 *
 * **Never visible, never focused.** Windows are created `show: false`, `focusable: false`, `skipTaskbar: true`, at an
 * off-screen `x/y = -32000`, painting while hidden (`paintWhenInitiallyHidden`, `backgroundThrottling: false`), muted.
 * Nothing here calls `show`, `showInactive` or `focus` (a test greps for them); a window that is shown or focused
 * anyway is destroyed at once. Captures use `stayHidden`.
 *
 * **Isolation.** Each window runs on a non-persistent partition (`ce-play-<n>`, never `persist:`) that no other live
 * window uses: a small fixed set of partitions is recycled, because Electron never frees a session; a partition's
 * storage and cache are cleared before it is used again. Windows are sandboxed, context-isolated, no preload, no
 * Node, no devtools, no dialogs. Its `ce-game:` handler serves only that window's dist (and its shell page). The
 * session cancels every request that is not `ce-game:`, `blob:` or `data:`, denies every permission request, check
 * and device, and cancels downloads. Popups are denied; main-frame navigation is always prevented; frame navigation
 * is allowed only for the initial shell → game load, and any new document after it ends the window. The game iframe
 * is `sandbox="allow-scripts"` only, so `alert`/`print`, fullscreen and pointer lock are refused in the renderer;
 * entering HTML fullscreen anyway ends the window.
 *
 * **Owner's PC first.** Between calls a window is background-throttled (timers ≤ 1 Hz; calls and captures lift it).
 * A watchdog polls the process metrics every 2 s and ends a window whose processes (the shell's and the game
 * iframe's) pass 1 GiB (`memory`), or that burns > 50 % of a core for 3 polls in a row while no call runs (`crashed`;
 * a Web Worker is not throttled).
 *
 * **Lifecycle.** A window serves one dist for one session, then is destroyed (never reused across games). A crash
 * (`render-process-gone`), `unresponsive`, a call over 5 s, or 10 idle minutes destroy it; later calls answer
 * `crashed` (or `memory`). `onGone` listeners hear every end. `destroyAll` runs when the engine host exits and on
 * app `before-quit` (R2/R5 wire both).
 *
 * **Admission.** ≤ 5 windows: 3 tester/critic, 1 proof, 1 fuzz. An open past the limit waits (FIFO, ≤ 60 s), then is
 * answered `busy`. One call in flight per window.
 */

// ── what the pool needs from Electron (structural, so tests can fake it) ─────────────────────────────────────────

export interface ImageLike {
  getSize(): { width: number; height: number };
  toBitmap(): Uint8Array;
  resize(o: { width: number; quality?: "good" | "better" | "best" }): ImageLike;
  toPNG(): Uint8Array;
}

interface FrameLike {
  readonly url: string;
  /** The OS process the frame renders in (a cross-origin iframe may have its own). */
  readonly osProcessId?: number;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}

type Listener = (...args: never[]) => void;

interface ContentsLike {
  setAudioMuted(muted: boolean): void;
  setBackgroundThrottling(allowed: boolean): void;
  setWindowOpenHandler(h: () => { action: "deny" }): void;
  on(event: string, listener: Listener): unknown;
  readonly mainFrame: { readonly frames: readonly FrameLike[]; readonly osProcessId?: number };
  capturePage(
    rect?: { x: number; y: number; width: number; height: number },
    opts?: { stayHidden?: boolean },
  ): Promise<ImageLike>;
}

export interface WindowLike {
  readonly webContents: ContentsLike;
  loadURL(url: string): Promise<void>;
  on(event: "show" | "focus", listener: () => void): unknown;
  isDestroyed(): boolean;
  destroy(): void;
}

export interface SessionLike {
  readonly protocol: {
    handle(scheme: string, handler: (req: Request) => Promise<Response>): void;
    unhandle(scheme: string): void;
  };
  readonly webRequest: {
    onBeforeRequest(
      listener: ((d: { url: string }, cb: (r: { cancel: boolean }) => void) => void) | null,
    ): void;
  };
  setPermissionRequestHandler(
    h: ((wc: unknown, permission: string, cb: (granted: boolean) => void) => void) | null,
  ): void;
  setPermissionCheckHandler(h: ((...a: unknown[]) => boolean) | null): void;
  setDevicePermissionHandler(h: ((...a: unknown[]) => boolean) | null): void;
  setSpellCheckerEnabled(enabled: boolean): void;
  on(event: string, listener: Listener): unknown;
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
}

/** One process's metrics: private memory in KiB and the CPU % (of one core) since the previous sample. */
export interface ProcessSample {
  pid: number;
  memoryKiB: number;
  cpuPercent: number;
}

/** Electron's window options with the pool's own session type. */
export type PoolWindowOptions = Omit<BrowserWindowConstructorOptions, "webPreferences"> & {
  webPreferences: Omit<WebPreferences, "session"> & { session: SessionLike };
};

export interface PoolElectron {
  createWindow(o: PoolWindowOptions): WindowLike;
  fromPartition(partition: string): SessionLike;
  /** Every app process (`app.getAppMetrics()`); the watchdog is off without it. */
  metrics?(): ProcessSample[];
}

/** The real Electron behind `PoolElectron` (main wires it, R5; the smoke uses it too). @public */
export function electronPool(e: {
  BrowserWindow: typeof ElectronBrowserWindow;
  session: typeof electronSession;
  app: { getAppMetrics(): ProcessMetric[] };
}): PoolElectron {
  return {
    createWindow: (o) =>
      new e.BrowserWindow(o as unknown as BrowserWindowConstructorOptions) as unknown as WindowLike,
    fromPartition: (p) => e.session.fromPartition(p, { cache: false }) as unknown as SessionLike,
    metrics: () =>
      e.app.getAppMetrics().map((m) => ({
        pid: m.pid,
        memoryKiB: m.memory.privateBytes ?? m.memory.workingSetSize,
        cpuPercent: m.cpu.percentCPUUsage,
      })),
  };
}

// ── limits ────────────────────────────────────────────────────────────────────────────────────────────────────────

type Group = "tester" | "proof" | "fuzz";
const groupOf = (p: PlayPurpose): Group => (p === "critic" ? "tester" : p);

const POOL_LIMITS: Readonly<Record<Group, number>> = { tester: 3, proof: 1, fuzz: 1 };

interface PoolTimeouts {
  call: number;
  load: number;
  admitWait: number;
  idle: number;
  marker: number;
  /** The watchdog's poll. */
  watch: number;
}

const POOL_TIMEOUTS: Readonly<PoolTimeouts> = {
  call: PLAY_CALL_TIMEOUT_MS,
  load: 20_000,
  admitWait: 60_000,
  idle: 10 * 60_000,
  marker: 4_000,
  watch: 2_000,
};

/** Per window, over its shell and game-iframe processes. */
const MEMORY_CAP_MIB = 1024;
const IDLE_CPU_PERCENT = 50;
const IDLE_CPU_POLLS = 3;
/** Recycled partitions: the 5 admitted windows plus slack for ones still being cleared. */
const PARTITIONS = 8;

/** Pictures wider than this are scaled down before encoding (S3 risk 9). */
const SHOT_MAX_WIDTH = 640;
const MARKER_BLUE = 90;
const MARKER_POLL_MS = 150;
const GONE_REMEMBERED = 1000;

export class PoolError extends Error {
  constructor(
    readonly code: PlayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PoolError";
  }
}

/** What the pool denied or saw, by count only (never URLs or content). @public */
export interface PoolStats {
  windows: number;
  byGroup: Record<Group, number>;
  opened: number;
  destroyed: number;
  crashed: number;
  /** Windows ended by the watchdog: over the memory cap, or busy-looping while idle. */
  overMemory: number;
  overCpu: number;
  /** Distinct partitions ever used (stays ≤ 8). */
  partitions: number;
  denied: {
    popups: number;
    navigations: number;
    permissions: number;
    requests: number;
    downloads: number;
  };
  /** Must stay 0: a window that was shown or focused (it is destroyed at once). */
  shownOrFocused: number;
}

// ── hardening (exported for tests) ────────────────────────────────────────────────────────────────────────────────

/** The pool's window options. Never visible, never focusable, off-screen, painting while hidden. */
function poolWindowOptions(ses: SessionLike, viewport: Viewport): PoolWindowOptions {
  return {
    show: false,
    focusable: false,
    skipTaskbar: true,
    x: -32000,
    y: -32000,
    width: viewport.width,
    height: viewport.height,
    useContentSize: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    enableLargerThanScreen: true,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      disableDialogs: true,
      backgroundThrottling: false,
      autoplayPolicy: "document-user-activation-required",
    },
  };
}

const ALLOWED_REQUEST = /^(ce-game|blob|data):/i;

/** Denies every permission, device and download, and cancels every request that is not `ce-game:`/`blob:`/`data:`. */
function hardenSession(ses: SessionLike, stats: PoolStats): void {
  ses.setPermissionRequestHandler((_wc, _permission, cb) => {
    stats.denied.permissions++;
    cb(false);
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
  ses.on("will-download", ((e: { preventDefault(): void }) => {
    stats.denied.downloads++;
    e.preventDefault();
  }) as Listener);
  ses.webRequest.onBeforeRequest((d, cb) => {
    const ok = ALLOWED_REQUEST.test(d.url);
    if (!ok) stats.denied.requests++;
    cb({ cancel: !ok });
  });
}

/** A console message's level and text, across Electron's old and new event shapes. */
function consoleError(args: unknown[]): string | undefined {
  const [e, lvl, msg] = args as [unknown, unknown, unknown];
  const ev = (typeof e === "object" && e !== null ? e : {}) as {
    level?: unknown;
    message?: unknown;
  };
  const level = typeof ev.level === "string" ? ev.level : lvl === 3 ? "error" : "other";
  if (level !== "error") return undefined;
  const text = typeof ev.message === "string" ? ev.message : typeof msg === "string" ? msg : "";
  return text.slice(0, PLAY_ERROR_CHARS);
}

// ── the pool ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RenderPool {
  open(dist: GameDistRef, purpose: PlayPurpose, viewport: Viewport): Promise<WindowId>;
  /** The frame's answer string (≤ 256 KiB). Throws `PoolError`. */
  call(id: WindowId, op: CeOpWire): Promise<string>;
  /** A PNG ≤ 640 px wide of the viewport (or `region`), after polling the committed-frame marker for `frame`. */
  capture(
    id: WindowId,
    frame: number,
    region?: { x: number; y: number; w: number; h: number },
  ): Promise<{ png: Uint8Array; markerOk: boolean }>;
  /** Page errors seen since the last call to this (capped). */
  takeErrors(id: WindowId): string[];
  close(id: WindowId): void;
  /** Destroys every window and refuses every waiting open (host exit, app quit). */
  destroyAll(): void;
  /** Called with a window's id when it ends, for any reason. Answers an unsubscribe. */
  onGone(listener: (id: WindowId) => void): () => void;
  /** Private memory per live window in MiB, its shell and game-iframe processes together. */
  memory(): Record<WindowId, number>;
  stats(): PoolStats;
}

export interface RenderPoolOptions {
  electron: PoolElectron;
  gamesRoot: string;
  timeouts?: Partial<PoolTimeouts>;
  /** Per-window memory cap (default 1024 MiB). */
  memoryCapMiB?: number;
  /** Kind-only log lines (never URLs, ids of other games, or content). */
  log?(line: string): void;
}

interface Rec {
  id: WindowId;
  group: Group;
  win: WindowLike;
  ses: SessionLike;
  slot: number;
  /** Polls in a row over the idle CPU limit. */
  hotPolls: number;
  viewport: Viewport;
  frame?: FrameLike;
  busy: boolean;
  dead: boolean;
  errors: string[];
  idle?: ReturnType<typeof setTimeout>;
  abort: AbortController;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Keeps the partitions of two pools in one app apart (tests, the smoke). */
let poolTag = 0;

/** `p`, or a `PoolError` when `ms` pass or `signal` aborts first. Never leaves a timer behind. */
function within<T>(p: Promise<T>, ms: number, signal: AbortSignal, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      done();
      reject(new PoolError("crashed", "the game window is gone"));
    };
    const timer = setTimeout(() => {
      done();
      reject(new PoolError("crashed", `${what} took longer than ${ms / 1000} s`));
    }, ms);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        done();
        resolve(v);
      },
      (e: unknown) => {
        done();
        reject(e);
      },
    );
  });
}

export function createRenderPool(o: RenderPoolOptions): RenderPool {
  const t: PoolTimeouts = { ...POOL_TIMEOUTS, ...o.timeouts };
  const log = (line: string) => {
    try {
      o.log?.(line);
    } catch {
      // never affects the pool
    }
  };
  const live = new Map<WindowId, Rec>();
  const gone = new Map<WindowId, PlayErrorCode>();
  const goneListeners = new Set<(id: WindowId) => void>();
  const used: Record<Group, number> = { tester: 0, proof: 0, fuzz: 0 };
  const waiting: { group: Group; admit(): void; refuse(): void }[] = [];
  let seq = 0;
  const capKiB = (o.memoryCapMiB ?? MEMORY_CAP_MIB) * 1024;
  const stats: PoolStats = {
    windows: 0,
    byGroup: used,
    opened: 0,
    destroyed: 0,
    crashed: 0,
    overMemory: 0,
    overCpu: 0,
    partitions: 0,
    denied: { popups: 0, navigations: 0, permissions: 0, requests: 0, downloads: 0 },
    shownOrFocused: 0,
  };

  // ── recycled partitions ──
  const tag = ++poolTag;
  const slots = Array.from({ length: PARTITIONS }, () => ({
    state: "free" as "free" | "used" | "clearing",
    ses: undefined as SessionLike | undefined,
    gen: 0,
  }));
  const slotWaiters: (() => void)[] = [];

  async function takeSlot(): Promise<{ slot: number; ses: SessionLike }> {
    for (;;) {
      const slot = slots.findIndex((s) => s.state === "free");
      const s = slots[slot];
      if (s !== undefined) {
        s.state = "used";
        if (s.ses === undefined) {
          s.ses = o.electron.fromPartition(`ce-play-${tag}-${slot}-${s.gen}`);
          hardenSession(s.ses, stats);
          stats.partitions++;
        }
        return { slot, ses: s.ses };
      }
      await new Promise<void>((r) => slotWaiters.push(r));
    }
  }

  /** Clears the partition, then frees it; a partition that will not clear is retired for a fresh one. */
  function releaseSlot(slot: number): void {
    const s = slots[slot];
    if (s === undefined || s.state !== "used") return;
    s.state = "clearing";
    const ses = s.ses;
    const cleared = ses
      ? within(
          Promise.all([ses.clearStorageData(), ses.clearCache()]),
          10_000,
          new AbortController().signal,
          "clearing a partition",
        )
      : Promise.resolve();
    cleared
      .catch(() => {
        s.ses = undefined;
        s.gen++;
      })
      .finally(() => {
        s.state = "free";
        slotWaiters.shift()?.();
      });
  }

  // ── the watchdog: memory and idle CPU, per window ──
  let watch: ReturnType<typeof setInterval> | undefined;

  function pidsOf(rec: Rec): Set<number> {
    const pids = new Set<number>();
    try {
      const main = rec.win.webContents.mainFrame.osProcessId;
      if (typeof main === "number" && main > 0) pids.add(main);
      const game = rec.frame?.osProcessId;
      if (typeof game === "number" && game > 0) pids.add(game);
    } catch {
      // a frame that is already gone has no process
    }
    return pids;
  }

  function samples(): Map<number, ProcessSample> | undefined {
    if (o.electron.metrics === undefined) return undefined;
    try {
      return new Map(o.electron.metrics().map((m) => [m.pid, m]));
    } catch {
      return undefined;
    }
  }

  function sumOf(rec: Rec, by: Map<number, ProcessSample>, k: "memoryKiB" | "cpuPercent"): number {
    let n = 0;
    for (const pid of pidsOf(rec)) n += by.get(pid)?.[k] ?? 0;
    return n;
  }

  function watchTick(): void {
    const by = samples();
    if (by === undefined) return;
    for (const rec of [...live.values()]) {
      if (rec.frame === undefined) continue; // still loading
      if (sumOf(rec, by, "memoryKiB") > capKiB) {
        stats.overMemory++;
        kill(rec, "memory", "over the memory cap");
        continue;
      }
      const hot = !rec.busy && sumOf(rec, by, "cpuPercent") > IDLE_CPU_PERCENT;
      rec.hotPolls = hot ? rec.hotPolls + 1 : 0;
      if (rec.hotPolls >= IDLE_CPU_POLLS) {
        stats.overCpu++;
        kill(rec, "crashed", "busy while idle");
      }
    }
  }

  function startWatch(): void {
    if (watch !== undefined || o.electron.metrics === undefined) return;
    watch = setInterval(watchTick, t.watch);
    (watch as { unref?: () => void }).unref?.();
  }

  function stopWatchIfIdle(): void {
    if (watch !== undefined && live.size === 0) {
      clearInterval(watch);
      watch = undefined;
    }
  }

  /** Background-throttles a window between calls (timers ≤ 1 Hz); calls and captures lift it. */
  function throttle(rec: Rec, on: boolean): void {
    if (rec.dead) return;
    try {
      rec.win.webContents.setBackgroundThrottling(on);
    } catch {
      // the contents are going away
    }
  }

  function admit(group: Group): Promise<void> {
    if (used[group] < POOL_LIMITS[group] && !waiting.some((w) => w.group === group)) {
      used[group]++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        group,
        admit: () => {
          clearTimeout(timer);
          used[group]++;
          resolve();
        },
        refuse: () => {
          clearTimeout(timer);
          reject(new PoolError("busy", "the render pool is shutting down"));
        },
      };
      const timer = setTimeout(() => {
        const i = waiting.indexOf(entry);
        if (i >= 0) waiting.splice(i, 1);
        reject(new PoolError("busy", "no free game window"));
      }, t.admitWait);
      waiting.push(entry);
    });
  }

  function release(group: Group): void {
    used[group] = Math.max(0, used[group] - 1);
    const i = waiting.findIndex((w) => w.group === group);
    if (i >= 0 && used[group] < POOL_LIMITS[group]) {
      const [next] = waiting.splice(i, 1);
      next?.admit();
    }
  }

  function remember(id: WindowId, code: PlayErrorCode): void {
    gone.set(id, code);
    if (gone.size > GONE_REMEMBERED) {
      const first = gone.keys().next().value;
      if (first !== undefined) gone.delete(first);
    }
  }

  function kill(rec: Rec, code: "crashed" | "closed" | "memory", why: string): void {
    if (rec.dead) return;
    rec.dead = true;
    rec.abort.abort();
    if (rec.idle !== undefined) clearTimeout(rec.idle);
    live.delete(rec.id);
    remember(rec.id, code);
    stats.windows = live.size;
    stats.destroyed++;
    if (code === "crashed") stats.crashed++;
    log(`play-pool: window ${code} (${why})`);
    try {
      if (!rec.win.isDestroyed()) rec.win.destroy();
    } catch {
      // already gone
    }
    try {
      rec.ses.protocol.unhandle(GAME_SCHEME);
    } catch {
      // the session may already be torn down
    }
    releaseSlot(rec.slot);
    release(rec.group);
    stopWatchIfIdle();
    for (const l of goneListeners) {
      try {
        l(rec.id);
      } catch {
        // a listener never affects the pool
      }
    }
  }

  function touch(rec: Rec): void {
    if (rec.idle !== undefined) clearTimeout(rec.idle);
    rec.idle = setTimeout(() => kill(rec, "closed", "idle"), t.idle);
  }

  function get(id: WindowId): Rec {
    const rec = live.get(id);
    if (rec === undefined || rec.dead) {
      const code = gone.get(id) ?? "closed";
      throw new PoolError(
        code,
        code === "crashed" ? "the game window is gone" : "no such game window",
      );
    }
    return rec;
  }

  /** Runs one call at a time on `rec`; a failure that is not the game's own ends the window. */
  async function exclusive<T>(rec: Rec, fn: () => Promise<T>): Promise<T> {
    if (rec.busy) throw new PoolError("busy", "one call at a time per window");
    rec.busy = true;
    rec.hotPolls = 0;
    touch(rec);
    throttle(rec, false);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof PoolError) {
        if (e.code === "crashed") kill(rec, "crashed", e.message);
        throw e;
      }
      // executeJavaScript/capturePage rejected: the frame or the renderer went away.
      kill(rec, "crashed", "the frame went away");
      throw new PoolError("crashed", "the game window is gone");
    } finally {
      rec.busy = false;
      throttle(rec, true);
    }
  }

  async function open(
    dist: GameDistRef,
    purpose: PlayPurpose,
    viewport: Viewport,
  ): Promise<WindowId> {
    const group = groupOf(purpose);
    await admit(group);
    const id: WindowId = `w-${++seq}`;
    let slot = -1;
    let ses: SessionLike;
    let win: WindowLike;
    try {
      ({ slot, ses } = await takeSlot());
      ses.protocol.handle(
        GAME_SCHEME,
        gameSchemeHandler(o.gamesRoot, {
          frameAncestors: SHELL_ORIGIN,
          only: dist,
          shell: viewport,
        }),
      );
      win = o.electron.createWindow(poolWindowOptions(ses, viewport));
    } catch (e) {
      if (slot >= 0) {
        try {
          slots[slot]?.ses?.protocol.unhandle(GAME_SCHEME);
        } catch {
          // not handled
        }
        releaseSlot(slot);
      }
      release(group);
      throw e;
    }
    const rec: Rec = {
      id,
      group,
      win,
      ses,
      slot,
      hotPolls: 0,
      viewport,
      busy: true,
      dead: false,
      errors: [],
      abort: new AbortController(),
    };
    live.set(id, rec);
    stats.windows = live.size;
    stats.opened++;

    const gameUrl = gamePageUrl(dist);
    let loaded = false;
    const wc = win.webContents;
    try {
      wc.setAudioMuted(true);
      wc.setWindowOpenHandler(() => {
        stats.denied.popups++;
        return { action: "deny" };
      });
      const prevent = ((e: { preventDefault(): void }) => {
        stats.denied.navigations++;
        e.preventDefault();
      }) as Listener;
      wc.on("will-navigate", prevent);
      wc.on("will-redirect", prevent);
      wc.on("will-attach-webview", prevent);
      wc.on("will-frame-navigate", ((d: {
        url: string;
        isMainFrame: boolean;
        preventDefault(): void;
      }) => {
        const initial = !loaded && (d.isMainFrame ? d.url === SHELL_URL : d.url === gameUrl);
        if (!initial) {
          stats.denied.navigations++;
          d.preventDefault();
        }
      }) as Listener);
      // Backstop: a navigation Chromium settles in the renderer (e.g. one the shell's CSP blocks, which commits an
      // error page) never reaches `will-frame-navigate`. Any new document after the load ends the window, so a
      // session never runs on a replaced page.
      wc.on("did-start-navigation", ((...args: unknown[]) => {
        if (!loaded) return;
        const d = (typeof args[0] === "object" && args[0] !== null ? args[0] : {}) as {
          isSameDocument?: unknown;
        };
        const sameDocument =
          typeof d.isSameDocument === "boolean" ? d.isSameDocument : args[2] === true;
        if (sameDocument) return;
        stats.denied.navigations++;
        kill(rec, "crashed", "the page navigated");
      }) as Listener);
      wc.on("render-process-gone", (() => kill(rec, "crashed", "render process gone")) as Listener);
      wc.on("unresponsive", (() => kill(rec, "crashed", "unresponsive")) as Listener);
      // The iframe sandbox refuses fullscreen; should a page get there anyway, it ends at once.
      wc.on("enter-html-full-screen", (() => kill(rec, "crashed", "fullscreen")) as Listener);
      wc.on("console-message", ((...args: unknown[]) => {
        const m = consoleError(args);
        if (m !== undefined && rec.errors.length < PLAY_ERRORS_MAX * 5) rec.errors.push(m);
      }) as Listener);
      const never = (what: string) => () => {
        stats.shownOrFocused++;
        kill(rec, "crashed", `the window was ${what}`);
      };
      win.on("show", never("shown"));
      win.on("focus", never("focused"));

      await within(win.loadURL(SHELL_URL), t.load, rec.abort.signal, "loading the game");
      const frame = wc.mainFrame.frames.find((f) => f.url === gameUrl);
      if (frame === undefined) throw new PoolError("crashed", "the game page did not load");
      rec.frame = frame;
      loaded = true;
      rec.busy = false;
      throttle(rec, true);
      touch(rec);
      startWatch();
      log(`play-pool: window opened (${purpose})`);
      return id;
    } catch (e) {
      kill(rec, "crashed", "open failed");
      throw e instanceof PoolError ? e : new PoolError("crashed", "the game page did not load");
    }
  }

  async function markerFrame(rec: Rec): Promise<number | undefined> {
    const img = await within(
      rec.win.webContents.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }),
      t.call,
      rec.abort.signal,
      "a capture",
    );
    const { width, height } = img.getSize();
    if (width < 1 || height < 1) return undefined;
    const bmp = img.toBitmap(); // BGRA
    const i = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    if (bmp[i] !== MARKER_BLUE) return undefined;
    return (bmp[i + 2] ?? 0) | ((bmp[i + 1] ?? 0) << 8);
  }

  return {
    open,

    async call(id, op) {
      const rec = get(id);
      return exclusive(rec, async () => {
        const frame = rec.frame;
        if (frame === undefined) throw new PoolError("crashed", "no game frame");
        const r = await within(
          frame.executeJavaScript(frameScript(op), false),
          t.call,
          rec.abort.signal,
          "a game call",
        );
        if (typeof r !== "string")
          throw new PoolError("invalid", "the frame answered a non-string");
        if (r.length > PLAY_RESULT_MAX_CHARS)
          throw new PoolError("too-large", "the answer passed 256 KiB");
        return r;
      });
    },

    async capture(id, frame, region) {
      const rec = get(id);
      return exclusive(rec, async () => {
        const deadline = Date.now() + t.marker;
        let markerOk = false;
        for (;;) {
          const m = await markerFrame(rec);
          if (m === (frame & 0xffff)) {
            markerOk = true;
            break;
          }
          if (Date.now() >= deadline) break;
          await sleep(MARKER_POLL_MS);
        }
        const rect =
          region === undefined
            ? { x: 0, y: 0, width: rec.viewport.width, height: rec.viewport.height }
            : { x: region.x, y: region.y, width: region.w, height: region.h };
        let img = await within(
          rec.win.webContents.capturePage(rect, { stayHidden: true }),
          t.call,
          rec.abort.signal,
          "a capture",
        );
        if (img.getSize().width > SHOT_MAX_WIDTH)
          img = img.resize({ width: SHOT_MAX_WIDTH, quality: "good" });
        return { png: img.toPNG(), markerOk };
      });
    },

    takeErrors(id) {
      const rec = live.get(id);
      if (rec === undefined) return [];
      return rec.errors.splice(0, PLAY_ERRORS_MAX);
    },

    close(id) {
      const rec = live.get(id);
      if (rec !== undefined) kill(rec, "closed", "closed");
    },

    destroyAll() {
      for (const w of waiting.splice(0)) w.refuse();
      for (const rec of [...live.values()]) kill(rec, "closed", "pool destroyed");
    },

    onGone(listener) {
      goneListeners.add(listener);
      return () => goneListeners.delete(listener);
    },

    memory() {
      const by = samples() ?? new Map<number, ProcessSample>();
      const out: Record<WindowId, number> = {};
      for (const rec of live.values()) {
        out[rec.id] = Math.round(sumOf(rec, by, "memoryKiB") / 1024);
      }
      return out;
    },

    stats: () => ({ ...stats, byGroup: { ...used }, denied: { ...stats.denied } }),
  };
}

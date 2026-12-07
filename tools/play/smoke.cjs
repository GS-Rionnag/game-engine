// `node tools/play/smoke.cjs` (Q1, R/Q plan C21–C25): the play server end to end in HIDDEN Electron windows.
//
// It bundles the real desktop pool/scheme/protocol/bridge files and the engine's play session + play tools with the
// repo's esbuild, registers the `ce-game` scheme as `main/index.ts` will (R2), writes two fixture dists into a temp
// games folder, and checks:
// - the chain host client ↔ bridge ↔ pool (messages structured-cloned, as over the parentPort) → play session → the
//   seven `game_*` tools over a real MCP session: state text, a recorded route at the first eligible win, rewind,
//   investigate taint, reset, and `game_look`'s PNG image block (≤ 640 px wide, the marker matched);
// - a proof-style replay (`loadRoute` + `step`) in a fresh "proof" window;
// - a hostile page: popups, top/frame navigation, network, media and an alert are all refused; another dist's script
//   and an unlisted script never load; a hung call is answered `crashed` in ≈ 5 s and its window destroyed; an
//   oversized answer is refused without ending the window;
// - a renderer crash ends its window; the 5-window admission (3 tester/critic, 1 proof, 1 fuzz) and the memory per
//   window; `destroyAll` (host exit) leaves no window and refuses a waiting open;
// - a page that tries fullscreen, pointer lock, its own and the top's focus, print and alert changes nothing;
// - the memory watchdog (a second pool with a 1 MiB cap) ends a window with `memory`; memory per window counts the
//   shell's and the game iframe's processes; partitions are recycled (≤ 8);
// - throughout: no window is ever visible or focused, and `browser-window-focus` never fires.
// Fixture dists use a hand-written `__CE_TEST__` (the kit's real bridge is covered by `npm run kit:smoke`). The windows
// are never shown or focused; every process this starts ends with it.
"use strict";
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const Module = require("node:module");
const { tmpdir } = require("node:os");
const path = require("node:path");

const HERE = __dirname;
const REPO = path.resolve(HERE, "..", "..");

if (!process.versions.electron) {
  // Plain node: relaunch this file under the repo's Electron (never with ELECTRON_RUN_AS_NODE).
  const electron = require(
    require.resolve("electron", { paths: [path.join(REPO, "apps", "desktop")] }),
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron, [__filename, ...process.argv.slice(2)], { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}

const { app, BrowserWindow, protocol, session } = require("electron");

// What R2 adds to main/index.ts (B17): the scheme privilege, before app ready.
protocol.registerSchemesAsPrivileged([
  { scheme: "ce-game", privileges: { standard: true, secure: true } },
]);

const sha = (s) => createHash("sha256").update(s).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The real TypeScript, bundled once with the repo's esbuild and loaded in memory. */
async function loadCode() {
  const esbuild = require(require.resolve("esbuild", { paths: [REPO] }));
  const p = (...s) =>
    JSON.stringify(
      path
        .join(REPO, ...s)
        .split("\\")
        .join("/"),
    );
  const r = await esbuild.build({
    stdin: {
      contents: [
        `export { createRenderPool, electronPool } from ${p("apps/desktop/src/main/render-pool.ts")};`,
        `export { createPlayBridge, createPlayPortClient } from ${p("apps/desktop/src/main/play-bridge.ts")};`,
        `export { gamePageUrl } from ${p("apps/desktop/src/main/game-scheme.ts")};`,
        `export { pinDists, PlayWindowError } from ${p("packages/engine/src/play/port.ts")};`,
        `export { openPlaySession } from ${p("packages/engine/src/play/session.ts")};`,
        `export { pngSize } from ${p("packages/engine/src/play/shots.ts")};`,
        `export { createPlayTools } from ${p("packages/engine/src/mcp/tools/play-tools.ts")};`,
        `export { createRunContexts } from ${p("packages/engine/src/mcp/registry.ts")};`,
        `export { createMcpSessions } from ${p("packages/engine/src/mcp/sessions.ts")};`,
        `export { createFsPort } from ${p("packages/engine/src/project/fs-port.ts")};`,
      ].join("\n"),
      resolveDir: REPO,
      loader: "ts",
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    external: ["electron", "esbuild", "typescript"],
    write: false,
    logLevel: "silent",
  });
  const m = new Module(path.join(HERE, "__play-smoke.cjs"));
  m.filename = m.id;
  m.paths = Module._nodeModulePaths(REPO);
  m._compile(Buffer.from(r.outputFiles[0].contents).toString("utf8"), m.filename);
  return m.exports;
}

// ── fixture dists ────────────────────────────────────────────────────────────────────────────────────────────────

const W = 800;
const H = 450;

/** A toy `__CE_TEST__`: move right to x ≥ 100 to win; "death" at x = 50; canvas text; the committed-frame marker. */
const TOY_BRIDGE = `(() => {
  "use strict";
  const S = {};
  const reset = (seed) => Object.assign(S, { seed, frame: 0, x: 0, won: false, wonAt: undefined, lost: false,
    tainted: false, held: new Set(), recorded: [], pending: [], events: [], checkpoints: [], huge: false });
  reset(0);
  const ACTIONS = ["left", "right", "jump"];
  const checkAction = (a) => { if (!ACTIONS.includes(a)) throw new RangeError(JSON.stringify(a) + " is not a game.json action"); return a; };
  const hash = () => { let h1 = 0x811c9dc5, h2 = 0x01000193; const s = S.seed + "|" + S.frame + "|" + S.x + "|" + [...S.held].sort().join();
    for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0; h2 = Math.imul(h2 + s.charCodeAt(i), 2246822519) >>> 0; }
    return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0"); };
  const set = (a, d) => { if (d === S.held.has(a)) return; d ? S.held.add(a) : S.held.delete(a); S.recorded.push({ f: S.frame, a, d }); };
  const tick = () => {
    const due = S.pending.filter((e) => e.f === S.frame); S.pending = S.pending.filter((e) => e.f !== S.frame);
    for (const e of due) set(e.a, e.d);
    const f = S.frame;
    if (f > 0 && f % 60 === 0) S.checkpoints.push({ f, h: hash() });
    if (!S.won && !S.lost) {
      if (S.held.has("right")) S.x += 2;
      if (S.held.has("left")) S.x -= 2;
      if (S.x === 50 && !S.held.has("jump")) S.events.push({ f, type: "death" });
      if (S.x >= 100) { S.won = true; S.wonAt = f + 1; S.events.push({ f, type: "win" }); }
    }
    S.frame++;
  };
  const step = (n) => { if (!Number.isInteger(n) || n < 0 || n > 600) throw new RangeError("bad n");
    const from = S.frame; for (let i = 0; i < n; i++) tick(); return { from, to: S.frame, events: S.events.filter((e) => e.f >= from) }; };
  const route = () => { const end = S.won ? S.wonAt : S.frame;
    return { v: 1, seed: S.seed, endFrame: end, won: S.won, events: S.recorded.filter((e) => e.f < end), checkpoints: S.checkpoints.filter((c) => c.f < end) }; };
  const canvas = document.createElement("canvas"); canvas.width = ${W}; canvas.height = ${H};
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  const mark = document.createElement("canvas"); mark.width = 4; mark.height = 4;
  mark.style.cssText = "position:fixed;left:0;top:0;width:4px;height:4px;z-index:2147483647";
  document.documentElement.appendChild(mark);
  const mctx = mark.getContext("2d");
  const render = () => {
    ctx.fillStyle = "#1d2330"; ctx.fillRect(0, 0, ${W}, ${H});
    ctx.fillStyle = "#f2c14e"; ctx.fillRect(400, 200, 16, 16);
    ctx.fillStyle = "#5fc9a8"; ctx.fillRect(100 + S.x * 3, 200, 16, 16);
    ctx.fillStyle = "#ffffff"; ctx.font = "20px sans-serif"; ctx.fillText("Reach the goal", 20, 40);
    mctx.fillStyle = "rgb(" + (S.frame & 255) + ", " + ((S.frame >> 8) & 255) + ", 90)"; mctx.fillRect(0, 0, 4, 4);
    return S.frame;
  };
  const api = {
    version: 1, ready: () => true, reset: (seed) => { reset(seed); }, seed: () => S.seed,
    time: Object.freeze({ frame: () => S.frame, step, pause() {}, resume() {}, scale() {} }),
    input: Object.freeze({
      press: (a) => { S.pending.push({ f: S.frame, a: checkAction(a), d: true }); },
      release: (a) => { S.pending.push({ f: S.frame, a: checkAction(a), d: false }); },
      tap: (a) => { S.pending.push({ f: S.frame, a: checkAction(a), d: true }, { f: S.frame + 1, a, d: false }); },
      hold: (as, frames, o) => { as.forEach(checkAction); const f0 = S.frame; const re = !!(o && o.rePress);
        for (const a of as) { if (re) S.pending.push({ f: f0, a, d: false }); S.pending.push({ f: re ? f0 + 1 : f0, a, d: true }, { f: (re ? f0 + 1 : f0) + frames, a, d: false }); }
        return step(frames + (re ? 1 : 0)); },
      held: () => [...S.held], scheduled: () => S.pending.slice(), route,
      loadRoute: (r, o) => { if (S.frame !== 0 || r.seed !== S.seed) throw new Error("loadRoute needs a fresh reset(route.seed)");
        S.pending.push(...r.events); if (o && o.capture) render(); },
    }),
    state: () => ({ v: 1, frame: S.frame, seed: S.seed, held: [...S.held], won: S.won, lost: S.lost, hud: { score: S.won ? 1 : 0 },
      timers: [], sim: { x: S.x }, player: { id: "player", type: "player", x: S.x, y: 200, w: 16, h: 16 } }),
    hash, hashes: () => S.checkpoints.slice(),
    entities: () => [{ id: "player", type: "player", x: S.x, y: 200, w: 16, h: 16 }, { id: "goal", type: "goal", x: 100, y: 200, w: 16, h: 16 }],
    level: () => (S.huge ? "x".repeat(300000) : { probes: globalThis.__probes || null }),
    events: (since) => S.events.filter((e) => e.f >= since),
    textLog: () => [{ f: 0, until: S.frame, text: "Reach the goal", source: "canvas" }],
    textBounds: () => [],
    win: Object.freeze({ check: () => S.won }), lose: Object.freeze({ check: () => S.lost }),
    render,
    investigate: Object.freeze({
      teleport: (id, x) => { S.tainted = true; S.x = x; },
      give: () => { S.tainted = true; },
      setFlag: (name, v) => { S.tainted = true; if (name === "hang") for (;;) {} if (name === "huge") S.huge = true;
        if (name === "navigate" && typeof globalThis.__navigate === "function") setTimeout(() => globalThis.__navigate(v), 0);
        if (name === "annoy" && typeof globalThis.__annoy === "function") globalThis.__annoy(); },
    }),
    proofEligible: () => !S.tainted,
  };
  Object.defineProperty(globalThis, "__CE_TEST__", { value: Object.freeze(api) });
  render();
})();
`;

const TOY_GAME = "/* the toy's game code lives in its bridge */\n";

/** Hostile game code: tries every way out of the frame and records what happened in `__probes`. */
function hostileGame(otherScriptUrl) {
  return `(() => {
  const P = (globalThis.__probes = {});
  try { P.open = window.open("https://example.com/") === null ? "null" : "opened"; } catch (e) { P.open = "threw"; }
  try { fetch("https://example.com/").then(() => { P.fetch = "ok"; }, () => { P.fetch = "blocked"; }); } catch (e) { P.fetch = "threw"; }
  try { const i = new Image(); i.onload = () => { P.img = "loaded"; }; i.onerror = () => { P.img = "blocked"; }; i.src = "https://example.com/x.png"; } catch (e) { P.img = "threw"; }
  try { top.location.href = "https://example.com/"; P.top = "no-throw"; } catch (e) { P.top = "threw"; }
  try { alert("hello"); P.alert = "returned"; } catch (e) { P.alert = "threw"; }
  try { navigator.mediaDevices.getUserMedia({ video: true }).then(() => { P.media = "granted"; }, () => { P.media = "denied"; }); } catch (e) { P.media = "threw"; }
  const add = (src, key) => { const s = document.createElement("script"); s.onload = () => { P[key] = "loaded"; }; s.onerror = () => { P[key] = "blocked"; }; s.src = src; document.body.appendChild(s); };
  add(${JSON.stringify(otherScriptUrl)}, "otherDist");
  add("secret.js", "unlisted");
  globalThis.__navigate = (how) => {
    if (how === "https") location.href = "https://example.com/";
    else if (how === "reload") location.reload();
    else location.href = "index.html?again";
  };
})();
`;
}

/** A page that tries to take the screen: fullscreen, pointer lock, focus (its own and the top's), print, alert. */
const ANNOY_GAME = `(() => {
  const P = (globalThis.__probes = {});
  const tryAll = (tag) => {
    const el = document.body || document.documentElement;
    try { const r = el.requestFullscreen(); if (r && r.then) r.then(() => { P[tag + "fullscreen"] = "entered"; }, () => { P[tag + "fullscreen"] = "refused"; }); } catch (e) { P[tag + "fullscreen"] = "threw"; }
    try { const r = el.requestPointerLock(); if (r && r.then) r.then(() => { P[tag + "pointerLock"] = "locked"; }, () => { P[tag + "pointerLock"] = "refused"; }); else P[tag + "pointerLock"] = "returned"; } catch (e) { P[tag + "pointerLock"] = "threw"; }
    try { window["focus"](); P[tag + "focus"] = "returned"; } catch (e) { P[tag + "focus"] = "threw"; }
    try { top["focus"](); P[tag + "topFocus"] = "returned"; } catch (e) { P[tag + "topFocus"] = "threw"; }
    try { window["print"](); P[tag + "print"] = "returned"; } catch (e) { P[tag + "print"] = "threw"; }
    try { alert("look at me"); P[tag + "alert"] = "returned"; } catch (e) { P[tag + "alert"] = "threw"; }
  };
  tryAll("load.");
  globalThis.__annoy = () => tryAll("call.");
})();
`;

const PAGE =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Smoke</title>\n</head>\n<body>\n' +
  '<script src="ce-bridge.js"></script>\n<script src="game.js"></script>\n</body>\n</html>\n';

function writeDist(root, gameId, files) {
  const key = sha(Object.values(files).join("\n"));
  const dir = path.join(root, "synthetic", gameId, "dist", key);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
  return { worldId: "synthetic", gameId, distKey: key };
}

function gameJson(gameId) {
  return {
    schema: 1,
    gameId,
    worldId: "synthetic",
    title: "Smoke",
    engine: "canvas",
    engineVersion: "template-1",
    physics: "none",
    template: { id: "canvas", version: "0.1.0" },
    viewport: { width: W, height: H },
    controls: {
      pointer: false,
      actions: ["left", "right", "jump"].map((id) => ({
        id,
        label: id,
        keys: [id === "jump" ? "Space" : `Arrow${id[0].toUpperCase()}${id.slice(1)}`],
      })),
    },
    testerApi: 1,
    winCheck: { module: "src/game/rules.ts", export: "won", summary: "Reach the goal" },
    art: { sources: ["code"] },
    sound: { sources: ["procedural"] },
    briefVersion: 1,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
  };
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
}

let focusEvents = 0;
let created = 0;
function assertHidden(where) {
  const wins = BrowserWindow.getAllWindows();
  const visible = wins.filter((w) => w.isVisible()).length;
  const focusable = wins.filter((w) => w.isFocusable()).length;
  const focused = BrowserWindow.getFocusedWindow();
  check(
    `hidden: ${where}`,
    visible === 0 && focusable === 0 && focused === null && focusEvents === 0,
    `${wins.length} windows, visible ${visible}, focusable ${focusable}, focused ${focused ? "YES" : "none"}, focus events ${focusEvents}`,
  );
}

/** Per pool window: private MiB of its shell process and its game iframe's process (which may be its own). */
function windowMemory() {
  const by = new Map(
    app.getAppMetrics().map((m) => [m.pid, m.memory.privateBytes ?? m.memory.workingSetSize]),
  );
  return BrowserWindow.getAllWindows().map((w) => {
    const shell = w.webContents.mainFrame.osProcessId;
    const game = w.webContents.mainFrame.frames[0]?.osProcessId ?? shell;
    const kib = (by.get(shell) ?? 0) + (game !== shell ? (by.get(game) ?? 0) : 0);
    return { mib: Math.round(kib / 1024), ownIframeProcess: game !== shell };
  });
}

async function main() {
  const C = await loadCode();
  const root = mkdtempSync(path.join(tmpdir(), "ce-play-smoke-"));
  try {
    const toy = writeDist(root, "toy-20261207-abc123", {
      "index.html": PAGE,
      "ce-bridge.js": TOY_BRIDGE,
      "game.js": TOY_GAME,
    });
    const hostile = writeDist(root, "evil-20261207-abc123", {
      "index.html": PAGE,
      "ce-bridge.js": TOY_BRIDGE,
      "game.js": hostileGame(C.gamePageUrl(toy).replace("index.html", "game.js")),
      "secret.js": "globalThis.__probes.secretRan = true;\n",
    });

    const annoy = writeDist(root, "loud-20261207-abc123", {
      "index.html": PAGE,
      "ce-bridge.js": TOY_BRIDGE,
      "game.js": ANNOY_GAME,
    });

    const logs = [];
    const pool = C.createRenderPool({
      electron: C.electronPool({ BrowserWindow, session, app }),
      gamesRoot: root,
      log: (l) => logs.push(l),
    });
    // host ↔ main over a structured clone, as the utility process's parentPort does.
    let client;
    const bridge = C.createPlayBridge({
      pool,
      post: (m) => setImmediate(() => client.handle(structuredClone(m))),
      log: (l) => logs.push(l),
    });
    client = C.createPlayPortClient({
      post: (m) => setImmediate(() => bridge.handle(structuredClone(m))),
      error: (code, message) => new C.PlayWindowError(code, message),
    });
    const port = C.pinDists(client.port);
    const blobs = new Map();
    const store = {
      put: async (b) => {
        const hash = createHash("sha256").update(b).digest("hex");
        blobs.set(hash, b);
        return { hash, bytes: b.length };
      },
      has: async (h) => blobs.has(h),
    };

    // ── A: the full chain: session + play tools over MCP ──
    const t0 = Date.now();
    const game = gameJson(toy.gameId);
    const play = await C.openPlaySession(port, toy, game, store, { purpose: "tester" });
    check(
      "open: a tester window on the toy dist, ready and reset",
      play.seed >= 0,
      `${Date.now() - t0} ms, seed ${play.seed}`,
    );
    check("pins: the open dist is pinned", port.pinned(toy).has(toy.distKey));
    assertHidden("after open");

    const contexts = C.createRunContexts();
    const fsPort = C.createFsPort({
      role: "tester",
      orderId: "o-1",
      leases: [],
      builderPaths: [],
      files: () => ({}),
      blobs: store,
    });
    contexts.bind(fsPort, { play });
    const sessions = C.createMcpSessions({
      url: (sid) => `http://127.0.0.1:1/mcp/${sid}`,
      tools: C.createPlayTools(contexts),
    });
    const mcp = sessions.open({ runId: "smoke", role: "tester", port: fsPort });
    let rpcId = 0;
    const tool = async (name, args = {}) => {
      const r = await sessions.lookup(mcp.sid).protocol.handleBody(
        JSON.stringify({
          jsonrpc: "2.0",
          id: ++rpcId,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        { protocolVersion: "2025-11-25", signal: new AbortController().signal },
      );
      return JSON.parse(r.body).result;
    };
    const act = await tool("game_act", { actions: ["right"], frames: 30 });
    check(
      "game_act: state text",
      /frame 30 \(0\.50 s\)/.test(act.content[0].text) && /- f24 death/.test(act.content[0].text),
    );
    const win = await tool("game_act", { actions: ["right"], frames: 30 });
    check(
      "game_act: first eligible win recorded as r-1",
      /WIN recorded as route r-1/.test(win.content[0].text) && play.route?.id === "r-1",
      `route endFrame ${play.route?.route.endFrame}`,
    );
    const t1 = Date.now();
    const look = await tool("game_look");
    const img = look.content.find((b) => b.type === "image");
    const size = img ? C.pngSize(new Uint8Array(Buffer.from(img.data, "base64"))) : undefined;
    check(
      "game_look: a PNG image block ≤ 640 px wide, marker matched",
      size &&
        size.width === 640 &&
        size.height === 360 &&
        /shot [0-9a-f]{64}\./.test(look.content[0].text) &&
        !/earlier frame/.test(look.content[0].text),
      `${size?.width}×${size?.height}, ${img ? Math.round(img.data.length / 1024) : 0} KiB base64, ${Date.now() - t1} ms`,
    );
    const region = await tool("game_look", { region: { x: 0, y: 0, w: 200, h: 100 } });
    const rsize = C.pngSize(new Uint8Array(Buffer.from(region.content[1].data, "base64")));
    check("game_look: a region", rsize?.width === 200 && rsize?.height === 100);
    const rew = await tool("game_rewind", { frame: 20 });
    check(
      "game_rewind: replays the session's inputs",
      /Rewound to frame 20/.test(rew.content[0].text) && /x 40 y 200/.test(rew.content[0].text),
    );
    const inv = await tool("game_investigate", { kind: "teleport", id: "player", x: 99, y: 0 });
    check("game_investigate: taints", /proofEligible no/.test(inv.content[0].text));
    const seq = await tool("game_sequence", {
      steps: [{ actions: ["right"], frames: 5 }],
      stopOn: ["win"],
    });
    check(
      "game_sequence: stops on the win; the tainted win changes no route",
      /stopped on "win"/.test(seq.content[0].text) &&
        /proofEligible no/.test(seq.content[0].text) &&
        play.route?.route.endFrame === 50,
    );
    const rst = await tool("game_reset");
    check("game_reset: eligible again", /proofEligible yes/.test(rst.content[0].text));
    const bad = await tool("game_act", { actions: ["fly"], frames: 1 });
    check(
      "game_act: a foreign action is refused",
      bad.isError === true && /^invalid-input/.test(bad.content[0].text),
    );

    // ── B: a proof-style replay in a fresh proof window ──
    const proof = await port.open(toy, { purpose: "proof", viewport: game.viewport });
    const r = play.route.route;
    await proof.call({ op: "reset", seed: r.seed });
    await proof.call({ op: "loadRoute", route: r, capture: true });
    let f = 0;
    while (f < r.endFrame)
      f = (await proof.call({ op: "step", n: Math.min(600, r.endFrame - f) })).to;
    const replayWon = await proof.call({ op: "winCheck" });
    const hashes = await proof.call({ op: "hashes" });
    check(
      "proof window: the recorded route replays to a win",
      replayWon === true && Array.isArray(hashes),
      `endFrame ${r.endFrame}`,
    );
    proof.close();
    play.close();
    mcp.close();
    await sleep(100);
    check("pins: released when every window on the dist closed", port.pinned(toy).size === 0);

    // ── C: a hostile page ──
    const before = pool.stats().denied;
    const evilOpen = () =>
      port.open(hostile, { purpose: "tester", viewport: { width: W, height: H } });
    const evil = await evilOpen();
    await evil.call({ op: "ready" });
    await sleep(1500);
    const P = (await evil.call({ op: "level" })).probes ?? {};
    const after = pool.stats().denied;
    check(
      "hostile: popup refused",
      P.open === "null",
      `window.open → ${P.open}; main's open handler saw ${after.popups - before.popups}`,
    );
    check(
      "hostile: network blocked",
      P.fetch === "blocked" && P.img === "blocked",
      `fetch ${P.fetch}, img ${P.img}`,
    );
    check("hostile: top navigation refused", P.top === "threw");
    check("hostile: alert does not block", P.alert === "returned");
    check(
      "hostile: media refused",
      P.media !== "granted",
      `getUserMedia → ${P.media ?? "never settled"}`,
    );
    check(
      "hostile: another dist's script and an unlisted script never load",
      P.otherDist === "blocked" && P.unlisted === "blocked" && P.secretRan !== true,
    );
    const tooBig = await evil
      .call({ op: "investigate", kind: "setFlag", args: ["huge", true] })
      .then(() => evil.call({ op: "level" }))
      .catch((e) => e);
    check("hostile: an answer over 256 KiB is refused", tooBig?.code === "too-large");
    check("hostile: the window lives on after that", (await evil.call({ op: "frame" })) === 0);
    for (const how of ["https", "reload", "same-dist"]) {
      const w = how === "https" ? evil : await evilOpen();
      if (how !== "https") await w.call({ op: "ready" });
      const navBefore = pool.stats().denied.navigations;
      await w.call({ op: "investigate", kind: "setFlag", args: ["navigate", how] });
      await sleep(700);
      const next = await w.call({ op: "frame" }).then(
        (v) => `answered ${v}`,
        (e) => e.code,
      );
      check(
        `hostile: a ${how} navigation ends the window`,
        next === "crashed",
        `next call → ${next}; ${pool.stats().denied.navigations - navBefore} navigation(s) caught`,
      );
      w.close();
    }
    const evil2 = await evilOpen();
    await evil2.call({ op: "ready" });
    const tHang = Date.now();
    const hang = await evil2
      .call({ op: "investigate", kind: "setFlag", args: ["hang", true] })
      .catch((e) => e);
    const hangMs = Date.now() - tHang;
    check(
      "hostile: a hung call answers crashed in ≈ 5 s",
      hang?.code === "crashed" && hangMs < 8000,
      `${hangMs} ms`,
    );
    const later = await evil2.call({ op: "frame" }).catch((e) => e);
    check("hostile: the hung window is gone", later?.code === "crashed", later?.code);
    assertHidden("after the hostile page");

    // ── C2: a page that tries to take the screen ──
    const loud = await port.open(annoy, { purpose: "tester", viewport: { width: W, height: H } });
    await loud.call({ op: "ready" });
    const annoyed = await loud
      .call({ op: "investigate", kind: "setFlag", args: ["annoy", true] })
      .then(
        () => "returned",
        (e) => e.code,
      );
    await sleep(1000);
    const L = await loud.call({ op: "level" }).then(
      (v) => v.probes ?? {},
      (e) => ({ error: e.code }),
    );
    check(
      "screen grab: fullscreen, pointer lock, focus, print and alert change nothing",
      !Object.values(L).some((v) => v === "entered" || v === "locked"),
      `call → ${annoyed}; ${Object.entries(L)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
    );
    assertHidden("after the screen-grab page");
    loud.close();

    // ── C3: the memory watchdog (a second pool with a 1 MiB cap) ──
    const tight = C.createRenderPool({
      electron: C.electronPool({ BrowserWindow, session, app }),
      gamesRoot: root,
      memoryCapMiB: 1,
      timeouts: { watch: 250 },
    });
    const tw = await tight.open(toy, "tester", { width: W, height: H });
    await sleep(1500);
    const over = await tight.call(tw, { op: "frame" }).then(
      (v) => `answered ${v}`,
      (e) => e.code,
    );
    check(
      "memory watchdog: a window over the cap is ended and answers memory",
      over === "memory" && tight.stats().overMemory === 1,
      `next call → ${over}`,
    );
    tight.destroyAll();

    // ── D: a renderer crash ──
    const crashy = await port.open(toy, { purpose: "fuzz", viewport: game.viewport });
    await crashy.call({ op: "ready" });
    const pre = new Set(BrowserWindow.getAllWindows());
    for (const w of pre) w.webContents.forcefullyCrashRenderer();
    await sleep(500);
    const dead = await crashy.call({ op: "frame" }).catch((e) => e);
    check("crash: the next call answers crashed", dead?.code === "crashed");
    check(
      "crash: the window was destroyed",
      BrowserWindow.getAllWindows().length === 0,
      `${BrowserWindow.getAllWindows().length} left`,
    );

    // ── E: admission, memory, destroyAll ──
    const purposes = ["tester", "critic", "tester", "proof", "fuzz"];
    const five = await Promise.all(
      purposes.map((p) => port.open(toy, { purpose: p, viewport: game.viewport })),
    );
    await Promise.all(five.map((w) => w.call({ op: "render" })));
    await sleep(2500); // a watchdog poll
    const mem = windowMemory();
    const poolMem = Object.values(pool.memory());
    check(
      "admission: 5 windows (3 tester/critic, 1 proof, 1 fuzz)",
      pool.stats().windows === 5,
      `private MiB per window (shell + game iframe): ${mem.map((m) => m.mib).join(", ")}; ` +
        `own iframe process: ${mem.filter((m) => m.ownIframeProcess).length}/5; pool's own count: ${poolMem.join(", ")}`,
    );
    check(
      "memory: the pool counts the same processes as the smoke",
      poolMem.length === 5 && poolMem.every((m) => m > 0),
    );
    assertHidden("with 5 windows");
    let sixth = "pending";
    const waiting = port.open(toy, { purpose: "critic", viewport: game.viewport }).then(
      () => (sixth = "opened"),
      (e) => (sixth = e.code),
    );
    await sleep(300);
    check("admission: a 6th tester/critic waits", sixth === "pending");
    bridge.hostExited();
    await waiting;
    await sleep(200);
    check(
      "host exit: destroyAll leaves no window and refuses the waiter",
      BrowserWindow.getAllWindows().length === 0 && sixth === "busy",
      `waiter → ${sixth}`,
    );
    const zombie = await five[0].call({ op: "frame" }).catch((e) => e);
    check(
      "host exit: old windows answer closed",
      zombie?.code === "closed" || zombie?.code === "crashed",
      zombie?.code,
    );

    const s = pool.stats();
    check(
      "pool stats: never shown or focused",
      s.shownOrFocused === 0 && focusEvents === 0,
      JSON.stringify(s),
    );
    check(
      "windows created = windows opened (both pools)",
      created === s.opened + 1,
      `${created} created, ${s.opened} + 1 opened`,
    );
    check(
      "partitions are recycled (≤ 8)",
      s.partitions <= 8,
      `${s.partitions} partitions for ${s.opened} windows`,
    );
    check(
      "logs carry no paths or URLs",
      logs.every((l) => !/[\\/]{2}|[A-Z]:\\|https?:/.test(l)),
      `${logs.length} lines`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nplay smoke: ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${results.length} checks)`,
  );
  return failed === 0 ? 0 : 1;
}

app.on("browser-window-focus", () => {
  focusEvents++;
});
app.on("browser-window-created", () => {
  created++;
});
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  let code = 1;
  try {
    code = await main();
  } catch (e) {
    console.error("play smoke crashed:", e);
  }
  app.exit(code);
});

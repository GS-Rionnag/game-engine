// `npm run kit:smoke` (Phase W+T §1.31, WO12.T23): the real kit, end to end, in a HIDDEN Electron window.
//
// For every template (canvas, phaser, pixi, three) it builds a test and a play dist with the engine's own build
// pipeline (guard + esbuild + tsc + lint, against apps/desktop/build-assets/game-kit verified by the pins), serves it
// from a `standard, secure` game scheme under the S1 CSP (a response header) inside `<iframe sandbox="allow-scripts">`
// (the S2 §5 harness), and checks:
// - boot with 0 errors, 0 CSP violations (page events and console) and 0 http(s)/ws requests;
// - pixels: the template's ground, goal and box colours, and in test builds the committed-frame marker;
// - `__CE_TEST__` present in test builds only;
// - replay: a played route replayed and capture-replayed gives the same final hash and checkpoints;
// - text: the world name drawn by the template, and a raw `fillText` name, reach the text log;
// - render cost: ms per sim frame of the proof capture pass, against plain stepping;
// - the frame-bypass probe: replace `documentElement`, add an iframe through innerHTML, draw with the child realm's
//   `fillText` → the run must be tainted (`proofEligible()` false) and the child's text must not be logged.
// The window is never shown or focused; every process it starts ends with it. Run: `node tools/game-kit/smoke.cjs`.
"use strict";
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const HERE = __dirname;
const REPO = path.resolve(HERE, "..", "..");
const KIT_DIR = path.join(REPO, "apps", "desktop", "build-assets", "game-kit");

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

const APP = "ce-smoke-app";
const GAME = "ce-smoke-game";
const GAME_ORIGIN = `${GAME}://game`;
/** The S1 game-frame CSP, from the engine (`gameFrameCsp`: the same constant the player scheme serves). */
let CSP = "";
/** Every template, plus Phaser with Arcade physics: its body poses are in every hash, so equal replays prove the
 * fixed step (§1.29). */
const CASES = [
  { name: "canvas", engine: "canvas" },
  { name: "phaser", engine: "phaser" },
  { name: "phaser-arcade", engine: "phaser", physics: "arcade", modes: ["test"] },
  { name: "pixi", engine: "pixi" },
  { name: "three", engine: "three" },
];
const VERSIONS = { canvas: "template-1", phaser: "4.2.1", pixi: "8.23.0", three: "0.187.0" };
const NAME = "Mira Vell";
const SEED = 7;
const W = 640;
const H = 360;
const COLORS = { ground: [0x1d, 0x23, 0x30], goal: [0xf2, 0xc1, 0x4e], box: [0x5f, 0xc9, 0xa8] };

protocol.registerSchemesAsPrivileged([
  { scheme: APP, privileges: { standard: true, secure: true } },
  { scheme: GAME, privileges: { standard: true, secure: true } },
]);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

const sha = (b) => createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The engine's build pipeline (TypeScript sources), bundled once with the kit's esbuild and loaded in memory. */
async function loadEngine() {
  const esbuild = require(path.join(HERE, "node_modules", "esbuild"));
  const src = (...p) =>
    JSON.stringify(
      path
        .join(REPO, "packages", "engine", "src", "build", ...p)
        .split("\\")
        .join("/"),
    );
  const r = await esbuild.build({
    stdin: {
      contents: [
        `export { loadKit } from ${src("kit.ts")};`,
        `export { esbuildLoader, esbuildPin } from ${src("esbuild-service.ts")};`,
        `export { localBuildTools, runBuild } from ${src("build-check.ts")};`,
        `export { createTypechecker } from ${src("typecheck.ts")};`,
        `export { renderWorldModule } from ${src("world-module.ts")};`,
        `export { gameFrameCsp } from ${src("dist.ts")};`,
      ].join("\n"),
      resolveDir: REPO,
      loader: "ts",
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["esbuild", "typescript", "electron"],
    write: false,
    logLevel: "silent",
    tsconfigRaw: "{}",
  });
  const m = new Module(path.join(HERE, "__smoke-engine.cjs"));
  m.filename = m.id;
  m.paths = Module._nodeModulePaths(HERE);
  m._compile(Buffer.from(r.outputFiles[0].contents).toString("utf8"), m.filename);
  return m.exports;
}

function gameJson(engine, templateVersion, physics = "none") {
  return {
    schema: 1,
    gameId: `smoke-${engine}-20261206-abc123`,
    worldId: "synthetic",
    title: `Smoke ${engine}`,
    engine,
    engineVersion: VERSIONS[engine],
    physics,
    template: { id: engine, version: templateVersion },
    viewport: { width: W, height: H },
    controls: {
      pointer: false,
      actions: ["left", "right", "up", "down"].map((id) => ({
        id,
        label: id[0].toUpperCase() + id.slice(1),
        keys: [`Arrow${id[0].toUpperCase()}${id.slice(1)}`],
      })),
    },
    testerApi: 1,
    winCheck: { module: "src/game/rules.ts", export: "won", summary: "The box reaches the goal" },
    art: { sources: ["code"] },
    sound: { sources: ["procedural"] },
    briefVersion: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
}

/** Smoke-only game code for the Arcade case: a body bouncing under gravity, reset with the sim. */
const ARCADE_FILES = {
  "src/render/ball.ts": [
    "// Smoke only: an Arcade body falling and bouncing under the fixed step; its pose is in every state hash.",
    'import type Phaser from "phaser";',
    "",
    "let ball: Phaser.Physics.Arcade.Body | undefined;",
    "",
    "export function createBall(scene: Phaser.Scene): void {",
    "  const b = scene.physics.add.body(100, 40, 16, 16);",
    "  b.setCollideWorldBounds(true);",
    "  b.setBounce(0.8, 0.8);",
    "  b.setGravityY(600);",
    "  ball = b;",
    "}",
    "",
    "export function resetBall(): void {",
    "  ball?.reset(100, 40);",
    "  ball?.setVelocity(140, 0);",
    "}",
    "",
  ].join("\n"),
  "src/main.ts": [
    'import type Phaser from "phaser";',
    'import { defineGame } from "./ce";',
    'import { entities, hud, init, update } from "./game/sim";',
    'import { createBall, resetBall } from "./render/ball";',
    'import { createScene, drawScene } from "./render/scene";',
    "",
    "defineGame({",
    "  init,",
    "  update,",
    "  entities,",
    "  hud,",
    "  view: {",
    "    scene: {",
    "      create(scene: Phaser.Scene) {",
    "        createScene(scene);",
    "        createBall(scene);",
    "      },",
    "      draw: drawScene,",
    "      reset: resetBall,",
    "    },",
    "  },",
    "});",
    "",
  ].join("\n"),
};

/** A new game as seeding leaves it: the starter template, the kit's src/ce/**, the world module, game.json. */
function project(E, kit, c) {
  const engine = c.engine;
  const files = new Map();
  for (const [p, b] of kit.templateFiles(engine)) files.set(p, b);
  for (const [p, b] of kit.ceFiles(engine)) files.set(p, b);
  const world = E.renderWorldModule({
    entities: [{ slug: "mira-vell", type: "character", name: NAME, summary: "A lamplighter." }],
    relations: [],
  });
  files.set("src/ce/world-data.ts", Buffer.from(world.text));
  files.set(
    "game.json",
    Buffer.from(JSON.stringify(gameJson(engine, kit.manifest.templateVersion, c.physics))),
  );
  if (c.physics === "arcade") {
    for (const [k, v] of Object.entries(ARCADE_FILES)) files.set(k, Buffer.from(v));
  }
  const blobs = new Map();
  const records = [...files].map(([p, b]) => {
    const hash = sha(b);
    blobs.set(hash, new Uint8Array(b));
    const by = p === "game.json" || p.startsWith("src/ce/") ? "engine" : "coder-1";
    return { path: p, hash, bytes: b.length, version: 1, by };
  });
  return { files: records, read: async (h) => blobs.get(h) };
}

const PROBE = `(() => {
  const log = { violations: [], errors: [] };
  Object.defineProperty(globalThis, "__smoke", { value: log });
  addEventListener("securitypolicyviolation", (e) => log.violations.push(e.violatedDirective + " " + e.blockedURI));
  addEventListener("error", (e) => log.errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => log.errors.push(String((e.reason && e.reason.message) || e.reason)));
})();\n`;

const TYPES = { ".html": "text/html", ".js": "text/javascript" };

/** Serves parent pages and dists; every game response carries the S1 CSP as a header. */
function serve(ses, dists) {
  ses.protocol.handle(APP, (req) => {
    const name = new URL(req.url).pathname.slice(1).replace(/\.html$/, "");
    const html =
      "<!doctype html><html><head><style>html,body{margin:0;background:#202020}iframe{border:0;display:block}</style></head>" +
      `<body><iframe sandbox="allow-scripts" allow="" width="${W}" height="${H}" src="${GAME_ORIGIN}/${name}/index.html"></iframe></body></html>`;
    return new Response(html, {
      headers: {
        "content-type": "text/html",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; frame-src ${GAME_ORIGIN}`,
      },
    });
  });
  ses.protocol.handle(GAME, (req) => {
    const [, dir, file] = new URL(req.url).pathname.split("/");
    const dist = dists.get(dir);
    let body = file === "smoke-probe.js" ? Buffer.from(PROBE) : dist?.files.get(file);
    if (!body) return new Response("not found", { status: 404 });
    if (file === "index.html") {
      body = Buffer.from(
        Buffer.from(body)
          .toString("utf8")
          .replace("<script ", '<script src="smoke-probe.js"></script>\n<script '),
      );
    }
    return new Response(body, {
      headers: {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "content-security-policy": CSP,
      },
    });
  });
}

/** Runs `fn(arg)` inside the game frame (main world) and returns its JSON-able result. */
function inFrame(win, fn, arg) {
  const frame = win.webContents.mainFrame.frames[0];
  if (!frame) throw new Error("no game frame");
  return frame.executeJavaScript(`(${fn.toString()})(${JSON.stringify(arg)})`, true);
}

/** Pixels near `rgb` (±tol per channel) in a capture, and the marker colour at (1, 1). */
async function pixels(win) {
  const img = await win.webContents.capturePage(undefined, { stayHidden: true });
  const { width, height } = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  const sx = width / W;
  const count = {};
  for (const [k, [r, g, b]] of Object.entries(COLORS)) {
    let n = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (
          Math.abs(bmp[i + 2] - r) <= 6 &&
          Math.abs(bmp[i + 1] - g) <= 6 &&
          Math.abs(bmp[i] - b) <= 6
        )
          n++;
      }
    }
    count[k] = Math.round(n / (sx * sx));
  }
  const i = (Math.round(sx) * width + Math.round(sx)) * 4;
  return { count, marker: [bmp[i + 2], bmp[i + 1], bmp[i]] };
}

// ── in-frame scripts (run in the game page, so plain browser JS) ────────────────────────────────────────────────

async function waitReady() {
  for (let i = 0; i < 400; i++) {
    if (globalThis.__CE_TEST__?.ready()) return true;
    if (globalThis.__smoke?.errors.length) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

function testRun(a) {
  const T = globalThis.__CE_TEST__;
  const now = () => performance.now();
  T.reset(a.seed);
  for (let guard = 0; guard < 20 && !T.win.check(); guard++) {
    const { box, goal } = T.state().sim;
    const dy = goal.y - box.y;
    if (Math.abs(dy) >= 4) T.input.hold([dy > 0 ? "down" : "up"], Math.floor(Math.abs(dy) / 4));
    else T.input.hold(["right"], 60);
  }
  const route = T.input.route();
  // The played run stepped past the win (holds run whole), so compare checkpoints with the route's own.
  const played = JSON.stringify(route.checkpoints);
  const replay = (capture) => {
    T.reset(route.seed);
    T.input.loadRoute(route, capture ? { capture: true } : undefined);
    const t0 = now();
    while (T.time.frame() < route.endFrame)
      T.time.step(Math.min(600, route.endFrame - T.time.frame()));
    return {
      ms: now() - t0,
      hash: T.hash(),
      hashes: JSON.stringify(T.hashes()),
      won: T.win.check(),
    };
  };
  const plain = replay(false);
  const capture = replay(true);
  const log = T.textLog(0);
  const named = log.filter((e) => e.text.includes(a.name));
  // A raw fillText on a fresh canvas, outside any template code.
  const c = document.createElement("canvas");
  c.getContext("2d").fillText(`Probe ${a.name}`, 1, 10);
  const raw = T.textLog(T.time.frame()).filter(
    (e) => e.text === `Probe ${a.name}` && e.source === "canvas",
  );
  return {
    won: route.won,
    frames: route.endFrame,
    checkpoints: route.checkpoints.length,
    checkpointsJson: played,
    replayEqual: plain.hashes === played && plain.won,
    captureEqual: capture.hash === plain.hash && capture.hashes === played && capture.won,
    plainMsPerFrame: plain.ms / route.endFrame,
    captureMsPerFrame: capture.ms / route.endFrame,
    nameSources: [...new Set(named.map((e) => e.source))].sort(),
    rawFillText: raw.length > 0,
    eligible: T.proofEligible(),
  };
}

function renderFrame(a) {
  const T = globalThis.__CE_TEST__;
  T.reset(a.seed);
  T.time.step(a.frames);
  return T.render();
}

async function bypassProbe(a) {
  const T = globalThis.__CE_TEST__;
  const before = T.proofEligible();
  const html = document.createElement("html");
  document.replaceChild(html, document.documentElement);
  // Three ways to get a child realm through markup: the initial about:blank, srcdoc and an explicit about:blank.
  html.innerHTML =
    '<body><iframe></iframe><iframe srcdoc="<p>x</p>"></iframe><iframe src="about:blank"></iframe></body>';
  const child = [];
  for (let i = 0; i < 3; i++) {
    try {
      const w = window[i];
      if (!w) child.push(`#${i} none`);
      else {
        w.document.createElement("canvas").getContext("2d").fillText(`LEAK ${a.name}`, 1, 10);
        child.push(`#${i} drew with the child realm's fillText`);
      }
    } catch (e) {
      child.push(`#${i} blocked (${String(e.message).slice(0, 60)})`);
    }
  }
  await new Promise((r) => setTimeout(r, 50));
  return {
    before,
    after: T.proofEligible(),
    child: child.join("; "),
    leakLogged: T.textLog(0).some((e) => e.text.includes("LEAK")),
  };
}

function playState() {
  return {
    test: typeof globalThis.__CE_TEST__ !== "undefined",
    register: typeof globalThis.__CE_REGISTER__ !== "undefined",
  };
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function runPage(ses, name, mode, net) {
  const win = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
    useContentSize: true,
    width: W,
    height: H,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setAudioMuted(true);
  const consoleCsp = [];
  win.webContents.on("console-message", (e, ...rest) => {
    const msg = String(e?.message ?? rest[1] ?? "");
    if (/Content Security Policy|Refused to/i.test(msg)) consoleCsp.push(msg.slice(0, 200));
  });
  const netBefore = net.length;
  const out = { name, mode };
  try {
    await win.loadURL(`${APP}://app/${name}.html`);
    if (mode === "test") {
      out.ready = await inFrame(win, waitReady);
      if (out.ready) {
        Object.assign(out, await inFrame(win, testRun, { seed: SEED, name: NAME }));
        out.markerFrame = await inFrame(win, renderFrame, { seed: SEED, frames: 300 });
        // A hidden window composites at its own pace (~1 Hz rAF): poll until the drawn frame shows.
        const f = out.markerFrame;
        const isFrame = (m) => m[0] === (f & 255) && m[1] === f >> 8 && m[2] === 90;
        let px;
        for (let i = 0; i < 15; i++) {
          await sleep(200);
          px = await pixels(win);
          if (isFrame(px.marker)) break;
        }
        out.pixels = px.count;
        out.marker = px.marker;
        out.markerOk = isFrame(px.marker) && px.marker[2] === 90;
        const r0 = Date.now();
        for (let i = 0; i < 30; i++) await inFrame(win, renderFrame, { seed: SEED, frames: 1 + i });
        out.renderCallMs = (Date.now() - r0) / 30;
        out.bypass = await inFrame(win, bypassProbe, { name: NAME });
      }
    } else {
      // Play builds run the kit's rAF loop (~1 Hz in a hidden window): wait for a drawn frame.
      for (let i = 0; i < 20; i++) {
        await sleep(500);
        out.pixels = (await pixels(win)).count;
        if (out.pixels.ground > 1000) break;
      }
      Object.assign(out, await inFrame(win, playState));
    }
    const probe = await inFrame(
      win,
      () => globalThis.__smoke ?? { violations: ["no probe"], errors: [] },
    );
    out.violations = [...probe.violations, ...consoleCsp];
    out.errors = probe.errors;
  } catch (e) {
    out.errors = [...(out.errors ?? []), String(e?.message ?? e)];
  } finally {
    out.http = net.slice(netBefore).filter((u) => /^(https?|wss?|ftp|file):/i.test(u));
    win.destroy();
  }
  return out;
}

function verdict(r) {
  const fails = [];
  if (r.errors?.length) fails.push(`errors: ${r.errors.join(" | ").slice(0, 300)}`);
  if (r.violations?.length) fails.push(`CSP: ${r.violations.join(" | ").slice(0, 300)}`);
  if (r.http?.length) fails.push(`network: ${r.http.join(", ")}`);
  const px = r.pixels ?? {};
  const min = r.name.startsWith("three")
    ? { ground: 2000, goal: 40, box: 40 }
    : { ground: 20000, goal: 400, box: 200 };
  for (const [k, n] of Object.entries(min))
    if (!((px[k] ?? 0) >= n)) fails.push(`pixels ${k} ${px[k] ?? 0} < ${n}`);
  if (r.mode === "test") {
    if (!r.ready) fails.push("never ready");
    if (r.ready) {
      if (!r.won) fails.push("route did not win");
      if (!r.replayEqual) fails.push("replay hash differs");
      if (!r.captureEqual) fails.push("capture-replay hash differs");
      if (!r.nameSources?.length) fails.push("world name not in the text log");
      if (!r.rawFillText) fails.push("raw fillText not captured");
      if (!r.eligible) fails.push("clean run not proof-eligible");
      if (!r.markerOk) fails.push(`marker ${r.marker} for frame ${r.markerFrame}`);
      if (r.bypass?.before !== true || r.bypass.after !== false)
        fails.push("bypass probe not tainted");
      if (r.bypass?.leakLogged) fails.push("child-realm text was logged");
    }
  } else if (r.test || r.register) fails.push("tester globals in a play build");
  return fails;
}

async function main() {
  const E = await loadEngine();
  CSP = E.gameFrameCsp(GAME_ORIGIN, `${APP}://app`);
  const pins = JSON.parse(readFileSync(path.join(HERE, "kit-pins.json"), "utf8"));
  const kit = await E.loadKit(KIT_DIR, pins.manifest);
  const target = `${process.platform}-${process.arch}`;
  const bin = path.join(
    HERE,
    "node_modules",
    "@esbuild",
    target,
    process.platform === "win32" ? "esbuild.exe" : "bin/esbuild",
  );
  const svc = await E.esbuildLoader.start(E.esbuildPin(pins.manifest, bin));
  const tools = E.localBuildTools(svc, E.createTypechecker());

  const dists = new Map();
  const builds = [];
  for (const c of CASES) {
    for (const mode of c.modes ?? ["test", "play"]) {
      const engine = c.name;
      const t0 = Date.now();
      const p = project(E, kit, c);
      const out = await E.runBuild({ ...p, kit: async () => kit, mode, purpose: "gate" }, tools);
      const ms = Date.now() - t0;
      builds.push({
        engine,
        mode,
        ok: out.result.ok,
        ms,
        scripts: out.dist?.scripts ?? [],
        diagnostics: out.result.diagnostics,
      });
      if (out.dist) dists.set(`${engine}-${mode}`, out.dist);
    }
  }
  await svc.stop?.();

  const ses = session.fromPartition("ce-kit-smoke");
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  const net = [];
  ses.webRequest.onBeforeRequest((d, cb) => {
    net.push(d.url);
    cb({});
  });
  serve(ses, dists);

  const runs = [];
  for (const b of builds) {
    if (!b.ok) continue;
    runs.push(await runPage(ses, `${b.engine}-${b.mode}`, b.mode, net));
  }

  let failed = 0;
  console.log("\n== kit smoke: builds ==");
  for (const b of builds) {
    console.log(
      `${b.ok ? "PASS" : "FAIL"} ${`${b.engine}-${b.mode}`.padEnd(19)} ${String(b.ms).padStart(5)} ms  ${b.scripts.join(", ")}`,
    );
    if (!b.ok) {
      failed++;
      for (const d of b.diagnostics.slice(0, 8))
        console.log(`     ${d.source} ${d.file ?? "-"}:${d.line ?? 0} ${d.message}`);
    }
  }
  console.log("\n== kit smoke: pages (hidden window, S1 CSP) ==");
  const plainPhaser = runs.find((r) => r.name === "phaser-test");
  for (const r of runs) {
    const fails = verdict(r);
    if (r.name === "phaser-arcade-test") {
      // Same seed and route as phaser-test: the hashes differ only by the Arcade body, so equal replays above
      // prove the body steps identically under the fixed step.
      r.bodiesHashed = r.checkpointsJson !== plainPhaser?.checkpointsJson;
      if (!r.bodiesHashed) fails.push("the Arcade body never reached a state hash");
      console.log(
        `     arcade: body pose in the hashes ${r.bodiesHashed}; fixed-step replay equal ${r.replayEqual && r.captureEqual}`,
      );
    }
    if (fails.length) failed++;
    const px = r.pixels
      ? `ground ${r.pixels.ground} goal ${r.pixels.goal} box ${r.pixels.box}`
      : "-";
    console.log(
      `${fails.length ? "FAIL" : "PASS"} ${r.name.padEnd(19)} pixels ${px}; CSP ${r.violations?.length ?? "?"}; http ${r.http?.length ?? "?"}; errors ${r.errors?.length ?? "?"}`,
    );
    if (r.mode === "test" && r.ready) {
      console.log(
        `     route ${r.frames} frames, won ${r.won}; ${r.checkpoints} checkpoints; replay hashes equal ${r.replayEqual}; capture-replay hashes equal ${r.captureEqual}; ` +
          `__CE_TEST__ yes; marker ${r.markerOk ? "ok" : "BAD"} (frame ${r.markerFrame})`,
      );
      console.log(
        `     text: "${NAME}" via ${r.nameSources.join("+") || "none"}; raw fillText captured ${r.rawFillText}; ` +
          `render cost ${(r.captureMsPerFrame - r.plainMsPerFrame).toFixed(3)} ms/frame ` +
          `(capture ${r.captureMsPerFrame.toFixed(3)}, plain ${r.plainMsPerFrame.toFixed(4)}; one render() call ≈ ${r.renderCallMs.toFixed(1)} ms incl. IPC)`,
      );
      console.log(
        `     bypass probe: eligible before ${r.bypass?.before}, after ${r.bypass?.after}; ${r.bypass?.child}; child text logged ${r.bypass?.leakLogged}`,
      );
    } else if (r.mode === "play") {
      console.log(
        `     __CE_TEST__ ${r.test ? "PRESENT" : "absent"}; __CE_REGISTER__ ${r.register ? "PRESENT" : "absent"}`,
      );
    }
    for (const f of fails) console.log(`     ✗ ${f}`);
  }
  console.log(
    `\nkit smoke: ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${builds.length} builds, ${runs.length} pages)`,
  );
  return failed === 0 ? 0 : 1;
}

app.whenReady().then(async () => {
  let code = 1;
  try {
    code = await main();
  } catch (e) {
    console.error("kit smoke crashed:", e);
  }
  app.exit(code);
});
app.on("window-all-closed", () => {});

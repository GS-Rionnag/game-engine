import type { LintRule } from "@ce/contracts";
import ts from "typescript";
import {
  dottedName,
  isValueIdentifier,
  type LintContext,
  type LintRules,
  stripGlobal,
  unwrap,
} from "./lint-ast";

/**
 * Lint A (WO12.T11): network, CDN URLs, eval, workers, nondeterminism. Names are matched after the global-object
 * prefixes are dropped (`window.fetch` is `fetch`), on identifiers used as values and on static property chains.
 */

type Banned = { rule: LintRule; message: string };

const SIM = "use the rng and frame the game loop passes to update";
const NAMES: ReadonlyMap<string, Banned> = new Map([
  ...([
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "WebTransport",
    "RTCPeerConnection",
  ].map(
    (n) =>
      [
        n,
        {
          rule: "no-network",
          message: `${n} reaches the network, which games cannot use; bundle files under assets/ and import them`,
        },
      ] as const,
  ) as [string, Banned][]),
  [
    "navigator.sendBeacon",
    {
      rule: "no-network",
      message: "navigator.sendBeacon reaches the network, which games cannot use",
    },
  ],
  [
    "importScripts",
    { rule: "no-network", message: "importScripts loads code from outside the game" },
  ],
  [
    "eval",
    {
      rule: "no-eval",
      message: "eval runs code from text; games may not (and the frame blocks it)",
    },
  ],
  ...(["Worker", "SharedWorker", "navigator.serviceWorker"].map(
    (n) =>
      [
        n,
        {
          rule: "no-worker",
          message: `${n} is not available to games; run the work in the game loop`,
        },
      ] as const,
  ) as [string, Banned][]),
  [
    "Math.random",
    { rule: "no-nondeterminism", message: `Math.random breaks replays; ${SIM} (ce.rng)` },
  ],
  ["Date.now", { rule: "no-nondeterminism", message: `Date.now breaks replays; ${SIM} (ce.time)` }],
  [
    "performance.now",
    { rule: "no-nondeterminism", message: `performance.now breaks replays; ${SIM} (ce.time)` },
  ],
  ...(["requestAnimationFrame", "setTimeout", "setInterval"].map(
    (n) =>
      [
        n,
        {
          rule: "no-nondeterminism",
          message: `${n} runs outside the fixed game loop and breaks replays; count frames in update instead`,
        },
      ] as const,
  ) as [string, Banned][]),
  ...(["crypto.getRandomValues", "crypto.randomUUID"].map(
    (n) =>
      [n, { rule: "no-nondeterminism", message: `${n} breaks replays; ${SIM} (ce.rng)` }] as const,
  ) as [string, Banned][]),
]);

/**
 * Engine loops game code could restart through the raw engine objects `view.scene.create` receives. The adapters
 * trap them at run time (a no-op that makes the page proof-ineligible); the lint says why and what to do instead.
 */
const KIT_LOOP =
  "the kit owns the game loop: per-frame drawing goes in view.scene.draw (the kit calls it every rendered frame) and game changes go in update";
const ENGINE_LOOPS: readonly { re: RegExp; message: string }[] = [
  {
    re: /(^|\.)setAnimationLoop$/,
    message: `renderer.setAnimationLoop is the usual three.js loop, but here it never runs and breaks replays; ${KIT_LOOP}`,
  },
  {
    re: /(^|\.)loop\.(wake|start|step|stepLimitFPS)$/,
    message: `Restarting Phaser's loop runs the game outside the fixed 60 Hz step and breaks replays; ${KIT_LOOP}`,
  },
  {
    re: /(^|\.)(game\.step|game\.headlessStep|ticker\.start|Ticker\.(shared|system)\.start|app\.start)$/,
    message: `Starting an engine ticker or step runs the game outside the fixed 60 Hz step and breaks replays; ${KIT_LOOP}`,
  },
];

const WORKLETS = new Set(["audioWorklet", "paintWorklet", "animationWorklet", "layoutWorklet"]);
const URL_RE = /\b(?:https?|wss?|ftp):\/\/|^\/\/[a-z0-9]/i;

function checkName(node: ts.Node, name: string | null, ctx: LintContext): void {
  if (name === null) return;
  const hit = NAMES.get(stripGlobal(name));
  if (hit) ctx.report(node, hit.rule, hit.message);
}

function checkCall(node: ts.CallExpression | ts.NewExpression, ctx: LintContext): void {
  const callee = unwrap(node.expression);
  const name = dottedName(callee);
  const stripped = name === null ? null : stripGlobal(name);
  if (stripped === "Function") {
    ctx.report(
      node,
      "no-eval",
      "Function() builds code from text; games may not (and the frame blocks it)",
    );
  }
  if (stripped === "Date" && (ts.isCallExpression(node) || (node.arguments?.length ?? 0) === 0)) {
    ctx.report(node, "no-nondeterminism", `The current date breaks replays; ${SIM} (ce.time)`);
  }
  const member = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
      ? callee.argumentExpression.text
      : null;
  if (ts.isCallExpression(node) && stripped !== null) {
    const loop = ENGINE_LOOPS.find((l) => l.re.test(stripped));
    if (loop) ctx.report(node, "no-nondeterminism", loop.message);
  }
  if (ts.isCallExpression(node) && member === "constructor") {
    ctx.report(node, "no-eval", ".constructor(...) can build a Function from text; games may not");
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const a = node.arguments[0];
    if (!a || !ts.isStringLiteralLike(a)) {
      ctx.report(
        node,
        "no-eval",
        "import() of a computed name loads unknown code; import a fixed path",
      );
    }
  }
}

function checkUrl(node: ts.Node, text: string, ctx: LintContext): void {
  if (URL_RE.test(text)) {
    ctx.report(
      node,
      "no-cdn-url",
      "Network URLs never load in a game (the frame blocks them); put the file under assets/ and import it",
    );
  }
}

function visit(node: ts.Node, ctx: LintContext): void {
  if (ts.isIdentifier(node)) {
    if (isValueIdentifier(node)) checkName(node, node.text, ctx);
  } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    checkName(node, dottedName(node), ctx);
    if (ts.isPropertyAccessExpression(node) && WORKLETS.has(node.name.text)) {
      ctx.report(node, "no-worker", `${node.name.text} runs code outside the game; games may not`);
    }
  } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    checkCall(node, ctx);
  } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    checkUrl(node, node.text, ctx);
  } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    checkUrl(node, node.text, ctx);
  }
}

export const RULES_A: LintRules = { nodes: [visit], comments: [] };

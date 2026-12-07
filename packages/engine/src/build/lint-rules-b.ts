import { foldKey } from "@ce/contracts";
import ts from "typescript";
import {
  dottedName,
  isGlobalObject,
  isValueIdentifier,
  type LintContext,
  type LintRules,
  moduleSpecifierOf,
  resolveFrom,
  stripGlobal,
  unwrap,
} from "./lint-ast";

/**
 * Lint B (WO12.T12): the tester bridge, writes to globals and prototypes, internal kit imports, unknown assets, and
 * the guard extras from the N §8 N1 re-review. `declare module '…'` overrides the kit's types before resolution and
 * `declare global` / `/// <reference>` / `@ts-*` switch checking off or around, so they are refused outright
 * (`source: "guard"` + `code`, no contract change). Feedback only: the CSP is the boundary (plan risk 5).
 */

const BRIDGE_ID = /__CE_[A-Z0-9_]*__/;
const ASSET_STRING = /^(?:\.{1,2}\/)*(?:assets|sounds)\/\S+\.[A-Za-z0-9]{1,5}$/;
/** The kit's public entry: `src/ce` (its index). Everything else under src/ce is internal. */
const CE_PUBLIC: ReadonlySet<string> = new Set(["src/ce", "src/ce/index", "src/ce/index.ts"]);

const ASSIGN_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const GLOBAL_WRITE = "Games may not write to the global object; keep state in the sim store";
const PROTO_WRITE = "Games may not change prototypes; use a class or a plain helper function";

/** What an assignment, `delete`, `++` or `--` writes, if anything. */
function writeTarget(node: ts.Node): ts.Expression | null {
  if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) return node.left;
  if (ts.isDeleteExpression(node)) return node.expression;
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return node.operand;
  }
  return null;
}

/** Segments of a target, computed parts as "[]": `window[k].x` → ["window", "[]", "x"]. */
function segments(e: ts.Expression): string[] {
  const x = unwrap(e);
  if (ts.isPropertyAccessExpression(x)) return [...segments(x.expression), x.name.text];
  if (ts.isElementAccessExpression(x)) {
    const a = x.argumentExpression;
    return [...segments(x.expression), ts.isStringLiteralLike(a) ? a.text : "[]"];
  }
  return [dottedName(x) ?? "?"];
}

function checkWrite(node: ts.Node, ctx: LintContext): void {
  const target = writeTarget(node);
  if (!target) return;
  const segs = segments(target);
  if (segs.includes("prototype") || segs.includes("__proto__")) {
    ctx.report(node, "no-prototype-write", PROTO_WRITE);
    return;
  }
  const x = unwrap(target);
  if (
    (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) &&
    isGlobalObject(x.expression)
  ) {
    ctx.report(node, "no-global-write", GLOBAL_WRITE);
  }
}

function checkCall(node: ts.CallExpression, ctx: LintContext): void {
  const name = dottedName(node.expression);
  const callee = name === null ? null : stripGlobal(name);
  const first = node.arguments[0];
  if (callee === "Object.setPrototypeOf" || callee === "Reflect.setPrototypeOf") {
    ctx.report(node, "no-prototype-write", PROTO_WRITE);
    return;
  }
  const defines = [
    "Object.defineProperty",
    "Object.defineProperties",
    "Object.assign",
    "Reflect.defineProperty",
    "Reflect.set",
    "Reflect.deleteProperty",
  ];
  if (!callee || !defines.includes(callee) || !first) return;
  if (isGlobalObject(first)) ctx.report(node, "no-global-write", GLOBAL_WRITE);
  else if (segments(first).some((s) => s === "prototype" || s === "__proto__")) {
    ctx.report(node, "no-prototype-write", PROTO_WRITE);
  }
}

function checkImport(node: ts.Node, ctx: LintContext): void {
  const lit = moduleSpecifierOf(node);
  if (!lit) return;
  const spec = lit.text;
  if (/^ce:/i.test(spec)) {
    ctx.report(
      lit,
      "no-ce-internal-import",
      `"${spec}" is internal to the engine; import the API from src/ce`,
    );
    return;
  }
  if (!spec.startsWith("./") && !spec.startsWith("../")) return;
  const target = resolveFrom(ctx.path, spec);
  if (target === null) return; // the guard refuses escapes
  const key = foldKey(target);
  if (key.startsWith("src/ce/") && !CE_PUBLIC.has(key)) {
    ctx.report(
      lit,
      "no-ce-internal-import",
      `${target} is internal to the engine kit; import the API from src/ce instead`,
    );
  }
  if ((key.startsWith("assets/") || key.startsWith("sounds/")) && !ctx.map.has(target)) {
    ctx.report(lit, "no-unknown-asset", `The asset ${target} does not exist`);
  }
}

function checkText(node: ts.Node, text: string, ctx: LintContext): void {
  if (BRIDGE_ID.test(text)) {
    ctx.report(
      node,
      "no-ce-test",
      "The tester bridge (__CE_*__) belongs to the engine; games never touch it",
    );
  }
  const p = node.parent;
  const isSpecifier = p !== undefined && moduleSpecifierOf(p) === node;
  if (!isSpecifier && ts.isStringLiteralLike(node) && ASSET_STRING.test(text)) {
    ctx.report(
      node,
      "no-unknown-asset",
      'Assets reach code only by a static import (import hero from "../assets/hero.png"), never by a path string',
      "warning",
    );
  }
}

function checkDeclare(node: ts.Node, ctx: LintContext): void {
  if (!ts.isModuleDeclaration(node)) return;
  const pos = node.getStart(ctx.sf);
  if (node.flags & ts.NodeFlags.GlobalAugmentation) {
    ctx.guard(
      pos,
      "declare-global",
      "`declare global` is not allowed in game code; it changes the engine's types",
    );
  } else if (
    ts.isStringLiteral(node.name) ||
    node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
  ) {
    ctx.guard(
      pos,
      "declare-module",
      "`declare module` is not allowed in game code; it would override the engine kit's types",
    );
  }
}

const REQUIRE = "require() is not available in games (the build refuses it); use import";

/** `require(...)`, a `require` value, or declaring one (`declare function require`, `declare const require`). */
function checkRequire(node: ts.Node, ctx: LintContext): void {
  const declared =
    (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
    node.name !== undefined &&
    ts.isIdentifier(node.name) &&
    node.name.text === "require";
  const used = ts.isIdentifier(node) && node.text === "require" && isValueIdentifier(node);
  if (declared || used) ctx.guard(node.getStart(ctx.sf), "require", REQUIRE);
}

function visit(node: ts.Node, ctx: LintContext): void {
  checkRequire(node, ctx);
  checkWrite(node, ctx);
  checkImport(node, ctx);
  checkDeclare(node, ctx);
  if (ts.isCallExpression(node)) checkCall(node, ctx);
  if (ts.isIdentifier(node)) checkText(node, node.text, ctx);
  else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
    checkText(node, node.text, ctx);
  if (
    ts.isElementAccessExpression(node) &&
    isGlobalObject(node.expression) &&
    !ts.isStringLiteralLike(node.argumentExpression)
  ) {
    ctx.report(
      node,
      "no-global-write",
      "Computed access to the global object is not allowed in games",
    );
  }
}

const DIRECTIVES: [RegExp, string, string][] = [
  [/^\/\/\/\s*<reference\b/, "ts-reference", "`/// <reference>` is not allowed in game code"],
  [/@ts-nocheck\b/, "ts-nocheck", "`@ts-nocheck` is not allowed; fix the type errors instead"],
  [/@ts-ignore\b/, "ts-ignore", "`@ts-ignore` is not allowed; fix the type error instead"],
  [
    /@ts-expect-error\b/,
    "ts-expect-error",
    "`@ts-expect-error` is not allowed; fix the type error instead",
  ],
];

function visitComment(text: string, pos: number, ctx: LintContext): void {
  for (const [re, code, message] of DIRECTIVES) if (re.test(text)) ctx.guard(pos, code, message);
}

export const RULES_B: LintRules = { nodes: [visit], comments: [visitComment] };

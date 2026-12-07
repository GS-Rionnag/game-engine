import { foldKey, type LintRule } from "@ce/contracts";
import { isCePath } from "@ce/game-kit";
import ts from "typescript";
import type { FileMap } from "./file-map";

/** Shared AST helpers for the lint rules and `strings.extract` (WO12.T11, T12, T15). */

export interface LintContext {
  readonly path: string;
  readonly sf: ts.SourceFile;
  readonly map: FileMap;
  report(node: ts.Node, rule: LintRule, message: string, severity?: "error" | "warning"): void;
  /** A guard extra at a source position (`source: "guard"`, `code`). */
  guard(pos: number, code: string, message: string): void;
}

/** Called for every value-position node of a file (type positions are skipped). */
type LintVisitor = (node: ts.Node, ctx: LintContext) => void;
/** Called once per comment of a file. */
type CommentVisitor = (text: string, pos: number, ctx: LintContext) => void;

export interface LintRules {
  nodes: LintVisitor[];
  comments: CommentVisitor[];
}

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["window", "globalThis", "self"]);

/** Drop wrappers that do not change what an expression names: `(x)`, `x!`, `x as T`, `<T>x`, `x satisfies T`. */
export function unwrap(e: ts.Expression): ts.Expression {
  let x = e;
  while (
    ts.isParenthesizedExpression(x) ||
    ts.isNonNullExpression(x) ||
    ts.isAsExpression(x) ||
    ts.isTypeAssertionExpression(x) ||
    ts.isSatisfiesExpression(x)
  ) {
    x = x.expression;
  }
  return x;
}

/** `a.b["c"].d` → "a.b.c.d"; null when any part is computed. */
export function dottedName(e: ts.Expression): string | null {
  const x = unwrap(e);
  if (ts.isIdentifier(x)) return x.text;
  if (x.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isPropertyAccessExpression(x)) {
    const base = dottedName(x.expression);
    return base === null ? null : `${base}.${x.name.text}`;
  }
  if (ts.isElementAccessExpression(x) && ts.isStringLiteralLike(x.argumentExpression)) {
    const base = dottedName(x.expression);
    return base === null ? null : `${base}.${x.argumentExpression.text}`;
  }
  return null;
}

/** "window.globalThis.Math.random" → "Math.random": the global object prefixes name the same thing. */
export function stripGlobal(name: string): string {
  let n = name;
  for (;;) {
    const dot = n.indexOf(".");
    if (dot < 0 || !GLOBAL_OBJECTS.has(n.slice(0, dot))) return n;
    n = n.slice(dot + 1);
  }
}

/** Is `e` (unwrapped) the global object itself? */
export const isGlobalObject = (e: ts.Expression): boolean => {
  const n = dottedName(e);
  return n !== null && GLOBAL_OBJECTS.has(stripGlobal(n)) && !stripGlobal(n).includes(".");
};

/** An identifier used as a value, not a declared name, a property name or a label. */
export function isValueIdentifier(node: ts.Identifier): boolean {
  const p = node.parent;
  if (!p) return false;
  const named = p as { name?: ts.Node; propertyName?: ts.Node };
  if (named.name === node && !ts.isShorthandPropertyAssignment(p)) return false;
  if (named.propertyName === node) return false;
  if (ts.isQualifiedName(p)) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  return true;
}

/** A relative specifier resolved against `from` (POSIX, no `..` past the root): the project path it names. */
export function resolveFrom(from: string, spec: string): string | null {
  const out = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

/** The module specifier string of an import, export, dynamic import or `import x = require()`. */
export function moduleSpecifierOf(node: ts.Node): ts.StringLiteralLike | null {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
    return ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier : null;
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const a = node.arguments[0];
    return a && ts.isStringLiteralLike(a) ? a : null;
  }
  if (ts.isExternalModuleReference(node) && ts.isStringLiteralLike(node.expression)) {
    return node.expression;
  }
  return null;
}

/** The files the lint (and `strings.extract`) read: bot TypeScript under `src/`, never `src/ce/**`. */
export function botSources(map: FileMap): [string, string][] {
  const dec = new TextDecoder();
  const out: [string, string][] = [];
  for (const [p, b] of map) {
    const k = foldKey(p);
    if (k.startsWith("src/") && k.endsWith(".ts") && !isCePath(p)) out.push([p, dec.decode(b)]);
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

export const parseSource = (path: string, text: string): ts.SourceFile =>
  ts.createSourceFile(path, text, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS);

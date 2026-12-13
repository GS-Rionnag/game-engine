import { type ExtractedString, foldKey, type Sha256, type StringsReport } from "@ce/contracts";
import ts from "typescript";
import { actionIdsOf, type FileMap } from "./file-map";
import { botSources, dottedName, moduleSpecifierOf, parseSource } from "./lint-ast";

/**
 * `strings.extract` (Phase W+T §1.39, WO12.T15): the player-facing text a game's source holds, for canon checks
 * (`checks/canon-strings.ts`) and the Inspector. Same files as the lint: bot TypeScript under `src/`, never `src/ce/**`.
 *
 * Candidates are string literals and the static parts of template strings (joined with `{}` where a value goes, so
 * "Score: {}" reads as it will on screen). A candidate is **kept** when it is under `src/text/**`, flows into a text
 * sink (`add.text`, `new …Text`, `fillText`/`strokeText`, `textContent`, `setText`, `.text =`, `ce.ui.*`), or reads
 * like prose. It is **dropped** in a module specifier, a type position, a property key, a `ce.world.*` argument, as an
 * action id from game.json, as an asset path or URL, and when it is at most one character. Ids are `s-<n>` in
 * (path, line, column) order; at most 5000, then `truncated`.
 */

export const MAX_STRINGS = 5000;
const MAX_TEXT = 500;
const MAX_CONTEXT = 80;

const PATHLIKE = /^\S*\.(?:png|webp|jpe?g|svg|glb|json|woff2?|wav|mp3|ogg|glsl|wgsl|ts|js)$/i;
const URLISH = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\.{1,2}\/)/i;
const TEXT_PROPS: ReadonlySet<string> = new Set(["textContent", "innerText", "text"]);

type Candidate = Omit<ExtractedString, "id">;

/** Prose: two or more words with letters, or one capitalised word ("Tamsin", "Hello!"). Ids and constants are not. */
export function readsLikeProse(text: string): boolean {
  const t = text.trim();
  if (!/\p{L}/u.test(t)) return false;
  const words = t.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 2) return true;
  return /^\p{Lu}(?:['’]\p{Lu})?[\p{Ll}'’]+[!?.…]*$/u.test(t);
}

const keyText = (name: ts.PropertyName): string =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : "";

/** The text sink an argument or assigned value flows into, as a short context ("add.text", "fillText"), or null. */
function sinkOf(node: ts.Node): string | null {
  let n: ts.Node = node;
  let p = n.parent;
  // Climb through what keeps the string on screen: concatenation, conditionals, parens, `{ text: … }` options.
  while (p) {
    if (
      (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
      (ts.isConditionalExpression(p) && p.condition !== n) ||
      ts.isParenthesizedExpression(p) ||
      ts.isTemplateSpan(p) ||
      ts.isTemplateExpression(p) ||
      ts.isArrayLiteralExpression(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === n && TEXT_PROPS.has(keyText(p.name))) ||
      (ts.isObjectLiteralExpression(p) && ts.isPropertyAssignment(n))
    ) {
      n = p;
      p = p.parent;
      continue;
    }
    break;
  }
  if (!p) return null;
  if (
    (ts.isCallExpression(p) || ts.isNewExpression(p)) &&
    p.arguments?.includes(n as ts.Expression)
  ) {
    const callee = dottedName(p.expression) ?? "";
    const last = callee.slice(callee.lastIndexOf(".") + 1);
    if (ts.isNewExpression(p) && /Text$/.test(last)) return `new ${last}`;
    if (callee.startsWith("ce.ui.")) return callee;
    if (callee === "add.text" || callee.endsWith(".add.text")) return "add.text";
    if (["fillText", "strokeText", "setText"].includes(last)) return last;
    return null;
  }
  if (
    ts.isBinaryExpression(p) &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    p.right === n &&
    ts.isPropertyAccessExpression(p.left) &&
    TEXT_PROPS.has(p.left.name.text)
  ) {
    return p.left.name.text;
  }
  return null;
}

/** Positions where a string is a name, not text: keys, specifiers, `ce.world.*` arguments. */
function isNameSlot(node: ts.Node): boolean {
  const p = node.parent;
  if (!p) return false;
  if (moduleSpecifierOf(p) === node) return true;
  if ((p as { name?: ts.Node }).name === node) return true; // property, method, enum member keys
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isComputedPropertyName(p)) return true;
  if (ts.isCallExpression(p)) {
    const callee = dottedName(p.expression) ?? "";
    if (callee === "require") return true;
    if (callee.startsWith("ce.world.") && p.arguments.includes(node as ts.Expression)) return true;
    // ce.ui.text(id, text): the first argument is an element id.
    if (callee.startsWith("ce.ui.") && p.arguments[0] === node) return true;
  }
  return false;
}

function templateText(t: ts.TemplateExpression): string {
  return [t.head.text, ...t.templateSpans.map((s) => s.literal.text)].join("{}");
}

function collect(path: string, text: string, actions: ReadonlySet<string>): Candidate[] {
  const sf = parseSource(path, text);
  const inText = foldKey(path).startsWith("src/text/");
  const out: Candidate[] = [];
  const consider = (node: ts.Node, raw: string, kind: Candidate["kind"]) => {
    const t = raw.trim();
    if (t.length <= 1 || isNameSlot(node) || actions.has(t)) return;
    if (PATHLIKE.test(t) || (URLISH.test(t) && !/\s/.test(t))) return;
    const context = sinkOf(node);
    if (!(inText || context !== null || readsLikeProse(t))) return;
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const c: Candidate = {
      text: raw.slice(0, MAX_TEXT),
      path,
      line: lc.line + 1,
      col: lc.character + 1,
      kind,
    };
    if (context) c.context = context.slice(0, MAX_CONTEXT);
    out.push(c);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      consider(node, node.text, "literal");
    } else if (ts.isTemplateExpression(node)) {
      consider(node, templateText(node), "template-static");
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return out;
}

export function extractStrings(map: FileMap, key: Sha256): StringsReport {
  const actions = new Set(actionIdsOf(map));
  const all = botSources(map)
    .flatMap(([p, text]) => collect(p, text, actions))
    .sort((a, b) =>
      a.path === b.path ? a.line - b.line || a.col - b.col : a.path < b.path ? -1 : 1,
    );
  const kept = all.slice(0, MAX_STRINGS);
  return {
    key,
    strings: kept.map((s, i) => ({ id: `s-${i + 1}`, ...s })),
    truncated: all.length > MAX_STRINGS,
  };
}

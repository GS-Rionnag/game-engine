import type { Diagnostic } from "@ce/contracts";
import ts from "typescript";
import { diagnostic } from "./diagnostics";
import type { FileMap } from "./file-map";
import { botSources, type LintContext, type LintRules, parseSource } from "./lint-ast";
import { RULES_A } from "./lint-rules-a";
import { RULES_B } from "./lint-rules-b";

/**
 * The sandbox lint (Phase W+T §1.38, WO12.T11–T12): one TypeScript AST pass over the bots' `src/**\/*.ts` (never
 * `src/ce/**`, never the kit), with the frozen `LintRule`s plus guard extras (`declare module`/`global`,
 * `/// <reference>`, `@ts-nocheck`/`-ignore`/`-expect-error`) reported as `source: "guard"` with a `code`.
 *
 * **The lint is feedback, not security** (plan risk 5): `const r = Math["ran" + "dom"]` or an aliased global evades
 * it. The frame CSP (no network, no eval, no workers outside `blob:`) is the boundary; the lint tells a bot early
 * and readably why its game will break or drift.
 */

function lintFile(path: string, text: string, map: FileMap, rules: LintRules): Diagnostic[] {
  const sf = parseSource(path, text);
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const at = (pos: number) => sf.getLineAndCharacterOfPosition(pos);
  const ctx: LintContext = {
    path,
    sf,
    map,
    report(node, rule, message, severity = "error") {
      const start = node.getStart(sf);
      const key = `${rule}@${start}`;
      if (seen.has(key)) return;
      seen.add(key);
      const lc = at(start);
      out.push(
        diagnostic({
          source: "lint",
          rule,
          severity,
          message,
          file: path,
          line: lc.line + 1,
          col: lc.character + 1,
        }),
      );
    },
    guard(pos, code, message) {
      const key = `${code}@${pos}`;
      if (seen.has(key)) return;
      seen.add(key);
      const lc = at(pos);
      out.push(
        diagnostic({
          source: "guard",
          code,
          message,
          file: path,
          line: lc.line + 1,
          col: lc.character + 1,
        }),
      );
    },
  };

  const comments = new Set<number>();
  const visitComments = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) {
      if (comments.has(r.pos)) continue;
      comments.add(r.pos);
      for (const v of rules.comments) v(text.slice(r.pos, r.end), r.pos, ctx);
    }
  };
  const walk = (node: ts.Node): void => {
    visitComments(ts.getLeadingCommentRanges(text, node.pos));
    visitComments(ts.getTrailingCommentRanges(text, node.end));
    if (ts.isTypeNode(node)) return;
    for (const v of rules.nodes) v(node, ctx);
    ts.forEachChild(node, walk);
  };
  walk(sf);
  visitComments(ts.getLeadingCommentRanges(text, sf.endOfFileToken.pos));
  return out;
}

const ALL_RULES: LintRules = {
  nodes: [...RULES_A.nodes, ...RULES_B.nodes],
  comments: [...RULES_A.comments, ...RULES_B.comments],
};

/** Lint every bot source in the map. Diagnostics come in file order, then source order. */
export function lint(map: FileMap, rules: LintRules = ALL_RULES): Diagnostic[] {
  return botSources(map).flatMap(([p, text]) => lintFile(p, text, map, rules));
}

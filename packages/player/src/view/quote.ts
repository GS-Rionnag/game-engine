import type { Blueprint } from "@ce/contracts";
import { nameIn } from "./names";

/** Optional passage text for cited facts, keyed by fact id. The blueprint itself carries none. */
export type FactQuotes = Readonly<
  Record<string, { quote?: string; citation?: string; footnote?: number }>
>;

/** One "built on this line" card under a dialogue line. */
export interface SourceCard {
  factId: string;
  /** The fact's name; the whole card when there is no quote text. */
  name: string;
  quote?: string;
  citation?: string;
  footnote: number;
}

/** Fact ids in the order the dialogue first cites them: the stable source of footnote numbers. */
function citationOrder(bp: Blueprint): string[] {
  const seen: string[] = [];
  for (const graph of bp.dialogue) {
    for (const node of graph.nodes) {
      for (const id of node.cites) if (!seen.includes(id)) seen.push(id);
    }
  }
  return seen;
}

export function sourceCards(
  bp: Blueprint,
  cited: readonly string[],
  lookup: FactQuotes = {},
): SourceCard[] {
  const order = citationOrder(bp);
  return cited.map((factId) => {
    const found = lookup[factId];
    const card: SourceCard = {
      factId,
      name: nameIn(bp, factId),
      footnote: found?.footnote ?? order.indexOf(factId) + 1,
    };
    if (found?.quote) card.quote = found.quote;
    if (found?.citation) card.citation = found.citation;
    return card;
  });
}

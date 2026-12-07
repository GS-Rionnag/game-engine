/**
 * The archivist's code path (R1, R/Q plan A1): an order that names dataset slugs (`spec.refs`) gets its lore cards
 * straight from the `DatasetLookup`, with **no LLM call** and no cost. Only an order with no refs (a free-text query
 * in its task) goes to one Haiku run on the generic runner with the `world_*` tools.
 *
 * A card is the dataset's full lore card when the host offers one (`loreCard`), else one built from the lookup card
 * (`oneLiner` = its summary). Slugs the world doesn't have are left out; when none resolve the run is a noop.
 */
import { DatasetEntityType } from "@ce/contracts";
import type { LookupCard } from "../burrow/director";
import type { BotReport, BotRunOutcome, OrderRecord } from "../burrow/types";
import type { WorldLookup } from "../mcp/registry";
import { ROLE_REPORT_SCHEMAS } from "../stages/bots/role-schemas";

/** Most cards one report carries (the schema's limit). */
const MAX_CARDS = 24;

/** True when the order is answered by code: it names at least one dataset slug. */
export const isCodeArchivist = (o: OrderRecord): boolean => (o.spec.refs?.length ?? 0) > 0;

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

/** A lore card from a lookup card, or undefined when its type is not a dataset entity type. */
function fromLookup(c: LookupCard): Record<string, unknown> | undefined {
  const type = DatasetEntityType.safeParse(c.type);
  if (!type.success) return undefined;
  return {
    id: c.slug,
    type: type.data,
    name: clip(c.name, 80),
    oneLiner: clip(c.summary ?? c.name, 200),
    fields: {},
    related: [],
  };
}

/** One slug's card: the full lore card if it fits the report schema, else the lookup card's. */
function cardOf(world: WorldLookup, slug: string): Record<string, unknown> | undefined {
  const full = world.loreCard?.(slug);
  if (full !== undefined && fitsReport(full)) return full as Record<string, unknown>;
  const c = world.bySlug(slug);
  return c === undefined ? undefined : fromLookup(c);
}

function fitsReport(card: unknown): boolean {
  try {
    return ROLE_REPORT_SCHEMAS.archivist.safeParse({ cards: [card] }).success;
  } catch {
    return false;
  }
}

/** The code path's outcome for an order with refs. */
export function runCodeArchivist(o: OrderRecord, world: WorldLookup): BotRunOutcome {
  const slugs = [...new Set(o.spec.refs ?? [])];
  const cards = slugs.flatMap((s) => cardOf(world, s) ?? []).slice(0, MAX_CARDS);
  if (cards.length === 0) {
    return { kind: "done", costUsd: 0, noop: "none of the order's entries are in the world" };
  }
  const missing = slugs.length - cards.length;
  const report: BotReport = {
    summary: clip(
      `${cards.length} lore card(s) from the world${missing > 0 ? `; ${missing} entr${missing === 1 ? "y" : "ies"} not found` : ""}.`,
      400,
    ),
    cards,
  };
  return { kind: "done", costUsd: 0, report };
}

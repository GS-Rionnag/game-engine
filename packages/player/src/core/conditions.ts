import type { Condition, ConditionLeaf, Effect } from "@ce/contracts";

export type Value = boolean | number | string;

/** The slice of game state that conditions read and effects write. */
export interface Ctx {
  readonly clues: readonly string[];
  readonly vars: Readonly<Record<string, Value>>;
}

function evalLeaf(leaf: ConditionLeaf, ctx: Ctx): boolean {
  if ("hasClue" in leaf) return ctx.clues.includes(leaf.hasClue);
  return ctx.vars[leaf.var] === leaf.eq;
}

/** An unset variable equals nothing. `all: []` is true; `any: []` is false. */
export function evalCondition(cond: Condition, ctx: Ctx): boolean {
  if ("all" in cond) return cond.all.every((leaf) => evalLeaf(leaf, ctx));
  if ("any" in cond) return cond.any.some((leaf) => evalLeaf(leaf, ctx));
  return evalLeaf(cond, ctx);
}

/** Applies effects in order and returns a new Ctx; the input is never mutated. */
export function applyEffects(ctx: Ctx, effects: readonly Effect[]): Ctx {
  let clues = ctx.clues;
  let vars = ctx.vars;
  for (const effect of effects) {
    if ("giveClue" in effect) {
      if (!clues.includes(effect.giveClue)) clues = [...clues, effect.giveClue];
    } else {
      vars = { ...vars, [effect.set]: effect.to };
    }
  }
  return { clues, vars };
}

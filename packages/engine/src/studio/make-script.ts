/**
 * The dev CLI's script (R2, B20): `npm run studio:make -- <script.json>` starts the desktop app with the dev-only
 * `CE_STUDIO_CLI=<script>` switch; the engine host parses the script here, runs one build with `runStudio`, answers
 * and approves through the same host commands a customer uses (origin host), and writes every event as JSONL.
 *
 * - **Answers.** For each question of an open round, the first script answer with the question's topic; an unmatched
 *   question is "you decide" — except the engine (the user always picks it) or a question that doesn't allow it,
 *   which stop the run as a script error.
 * - **Approval.** `"first"` approves each proposal as it comes; `{ edits }` approves the first with those edits
 *   (the explicit "approve with edits"), later revisions as they come.
 * - **Budget.** A budget pause **stops** the run (it never raises the cap itself) and the summary carries the spend
 *   by role. Phase E's eval and the L runs use it.
 *
 * Dev builds only: main strips the switch from a packaged app.
 */
import {
  BriefEdits,
  CriticPanel,
  type EngineEvent,
  EnumTopic,
  FreeTopic,
  type QuestionRound,
  StudioAnswer,
  type StudioQuestion,
  WorldIdSlug,
} from "@ce/contracts";
import { z } from "zod";
import type { Workbench } from "../burrow/types";

/** A config dir: absolute (`C:\…`, `/…`) or `~`-prefixed (e.g. `~/.claude_work`). */
const ConfigDir = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => /^(~([\\/]|$)|[A-Za-z]:[\\/]|[\\/])/.test(p), {
    message: "an absolute or ~-prefixed path",
  })
  .refine((p) => !isDefaultConfigDir(p, "~"), {
    message: "never the default ~/.claude account: use ~/.claude_work or another explicit folder",
  });

/** The app's bundled world (`worlds/`): never sent to a scripted run (L runs use a synthetic world). */
const APP_WORLDS: ReadonlySet<string> = new Set(["quillbarrow"]);

/** `p` (absolute, or `~`-prefixed with `home`) is `<home>/.claude`, the CLI's default account. Case-blind. */
function isDefaultConfigDir(p: string, home: string): boolean {
  const norm = (s: string) =>
    s
      .replace(/^~(?=$|[\\/])/, home)
      .replace(/[\\/]+/g, "/")
      .replace(/\/$/, "")
      .toLowerCase();
  return norm(p) === norm(`${home}/.claude`);
}

/**
 * The account folder a script runs on: `~` expanded with `home`. Refuses (`ScriptError`) the default `~/.claude`,
 * however it is spelled, so a scripted run never spends on or touches the owner's everyday account.
 */
export function scriptConfigDir(script: Pick<StudioMakeScript, "account">, home: string): string {
  const raw = script.account.configDir;
  if (isDefaultConfigDir(raw, "~") || isDefaultConfigDir(raw, home)) {
    throw new ScriptError("the script names the default ~/.claude account; use ~/.claude_work");
  }
  return raw.replace(/^~(?=$|[\\/])/, home);
}

export const StudioMakeScript = z.strictObject({
  v: z.literal(1),
  /** A synthetic world only (L runs; never the bundled world), read from the CLI's synthetic worlds folder. */
  worldId: WorldIdSlug.refine((w) => !APP_WORLDS.has(w), {
    message: "the bundled world is never sent to a scripted run; use a synthetic world",
  }),
  prompt: z.string().trim().min(1).max(2000),
  account: z.strictObject({ configDir: ConfigDir }),
  hardCapUsd: z.number().gt(0).max(50),
  criticPanel: CriticPanel.optional(),
  answers: z
    .array(
      z.strictObject({
        topic: z.union([FreeTopic, EnumTopic, z.literal("other")]),
        answer: StudioAnswer.shape.answer,
      }),
    )
    .max(100),
  approve: z.union([z.literal("first"), z.strictObject({ edits: BriefEdits })]),
  /** The events JSONL path. */
  out: z.string().min(1).max(1024),
});
export type StudioMakeScript = z.infer<typeof StudioMakeScript>;

/** A script the run can't follow (an engine question with no scripted answer…). */
export class ScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptError";
  }
}

/** The answers to `round` from the script (see the module comment). Throws `ScriptError` when it can't. */
export function scriptAnswers(script: StudioMakeScript, round: QuestionRound): StudioAnswer[] {
  return round.questions.map((q: StudioQuestion) => {
    const hit = script.answers.find((a) => a.topic === q.topic);
    if (hit) return { questionId: q.id, answer: hit.answer };
    if (q.topic === "engine") {
      throw new ScriptError(
        `round ${round.n}: the script has no engine answer (the user picks it)`,
      );
    }
    if (!q.allowYouDecide) {
      throw new ScriptError(
        `round ${round.n}: no scripted answer for "${q.topic}" and it can't be left to the crew`,
      );
    }
    return { questionId: q.id, answer: { kind: "you-decide" } };
  });
}

/** Spend per role (orders by bot type, plus the Director's turns), rounded to cents. */
export function spendByRole(wb: Workbench): Record<string, number> {
  const out: Record<string, number> = {};
  for (const o of Object.values(wb.orders)) {
    out[o.botType] = (out[o.botType] ?? 0) + o.costUsd;
  }
  const orders = Object.values(out).reduce((a, b) => a + b, 0);
  const director = wb.costUsd - orders;
  if (director > 0.000_001) out.director = (out.director ?? 0) + director;
  for (const k of Object.keys(out)) out[k] = Math.round((out[k] ?? 0) * 100) / 100;
  return out;
}

/** What the driver drives: a `StudioRun`'s customer commands and its workbench. */
export interface MakeTarget {
  answerRound: (round: number, answers: StudioAnswer[]) => boolean;
  approveBrief: (version: number, edits?: BriefEdits) => boolean;
  workbench(): Workbench | undefined;
  cancel(): void;
}

/** How a scripted run stopped early. */
export type MakeStop =
  | { kind: "budget"; spend: Record<string, number> }
  | { kind: "script"; error: string };

/**
 * Reacts to the run's events: answers rounds, approves proposals, stops on a budget pause or a script error. Every
 * command is deferred to a macrotask (never re-entering the engine's commit). `stopped()` says why it stopped.
 */
export function createMakeDriver(script: StudioMakeScript, target: MakeTarget) {
  let stop: MakeStop | undefined;
  let approvedOnce = false;
  const later = (fn: () => void) => setImmediate(fn);
  const halt = (s: MakeStop) => {
    if (stop) return;
    stop = s;
    target.cancel();
  };
  return {
    onEvent(e: EngineEvent): void {
      if (stop) return;
      if (e.type === "questions.asked") {
        const round: QuestionRound = { n: e.round, questions: e.questions };
        later(() => {
          if (stop) return;
          try {
            target.answerRound(round.n, scriptAnswers(script, round));
          } catch (err) {
            halt({ kind: "script", error: err instanceof Error ? err.message : String(err) });
          }
        });
      } else if (
        e.type === "brief.proposed" &&
        e.record.status === "proposed" &&
        e.record.by !== "customer"
      ) {
        const version = e.record.version;
        later(() => {
          if (stop) return;
          const edits =
            !approvedOnce && script.approve !== "first" ? script.approve.edits : undefined;
          approvedOnce = true;
          target.approveBrief(version, edits);
        });
      } else if (e.type === "crew.paused" && e.reason === "budget") {
        later(() => {
          const wb = target.workbench();
          halt({ kind: "budget", spend: wb ? spendByRole(wb) : {} });
        });
      }
    },
    stopped: (): MakeStop | undefined => stop,
  };
}

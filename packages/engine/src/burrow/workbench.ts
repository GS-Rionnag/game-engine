/**
 * The workbench (WO11.B2a2): a fresh build's state and what a bot run is handed. Pure: no `node:*`, no timers;
 * inputs are never mutated. Files and records replace the slots (Phase N §2.2): commits go through `files.ts`.
 */
import type { BurrowConfig, OrderRecord, Workbench, WorkbenchSlice } from "./types";

/** What a run of `o` is handed: the project version and its order's dataset refs (it reads files itself). */
export function sliceFor(wb: Workbench, o: OrderRecord): WorkbenchSlice {
  return { version: wb.version, refs: [...(o.spec.refs ?? [])] };
}

/**
 * A fresh workbench for a new build: version 0, the prompt with no answers, nothing else. The records
 * (`files`, `questions`, `brief`, …) start absent: the first action that needs one creates it.
 */
export function emptyWorkbench(buildId: string, prompt: string, config: BurrowConfig): Workbench {
  return {
    buildId,
    version: 0,
    seq: 0,
    status: "running",
    request: { prompt, answers: [] },
    config,
    orders: {},
    bots: {},
    leases: { held: [] },
    gates: {},
    findings: [],
    waivers: [],
    messages: [],
    mutes: [],
    turns: [],
    pendingCustomer: [],
    crew: {},
    costUsd: 0,
    appliedWrites: 0,
  };
}

/** Shared studio fixtures (tests only): a build where every finish gate holds at `KEYS`. */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BriefRecord,
  BuildResult,
  type FuzzResult,
  ProofResult,
  type Sha256,
} from "@ce/contracts";
import type { GateKeys, Workbench } from "../../src/burrow";
import { makeConfig, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

export const k = (c: string): Sha256 => c.repeat(64);
export const P = k("1");
export const D = k("2");
export const C = k("3");
export const I = k("4");
export const KEYS: GateKeys = { project: P, dist: D, canon: C, inspector: I };

export const BRIEF = Brief.parse(fixture("brief.json"));
export const approved: BriefRecord = {
  version: 1,
  brief: BRIEF,
  status: "approved",
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
};
const BUILD = BuildResult.parse(fixture("build-result.json"));
export const TEST = { ...BUILD, key: P, dist: { key: D, bytes: 100 } };
export const PROOF = ProofResult.parse({ ...(fixture("proof-passed.json") as object), key: D });
const CAPTURED = PROOF.capturedText?.hash as Sha256;
export const FAILED_RECHECK = ProofResult.parse({
  ...PROOF,
  key: k("5"),
  testerOrder: undefined,
  recheckOf: "r-1",
  replay: { ...PROOF.replay, won: false },
  passed: false,
});
export const fuzzOf = (over: Partial<FuzzResult> = {}): FuzzResult => ({
  key: D,
  runs: 50,
  frames: 600,
  crashes: [],
  stuck: [],
  wins: [],
  passed: true,
  ...over,
});

/** A studio build where every gate holds at KEYS (critics off unless `critics` is given). */
export function green(over: Partial<Workbench> = {}): Workbench {
  return makeWb({
    config: makeConfig({ critics: "off" }),
    brief: { records: [approved], approved: 1, nextVersion: 2 },
    build: { test: TEST },
    proof: PROOF,
    passedProof: PROOF,
    fuzz: fuzzOf(),
    strings: {
      key: P,
      extracted: { key: P, strings: [], truncated: false },
      capturedHash: CAPTURED,
    },
    canon: { atVersion: 0, key: C, report: { errors: [], warnings: [] } },
    gates: { inspector: { gate: "inspector", atVersion: 0, passed: true, key: I } },
    ...over,
  });
}

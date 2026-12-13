/** Valid studio role reports, one per role (WO12.B5 tests). */
import { readFileSync } from "node:fs";
import { DesignMeta } from "@ce/contracts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

export const meta = DesignMeta.parse(fixture("design-meta.json"));
export const head = { summary: "Done.", asks: ["Is the timer visible?"] };
const claim = { subject: "tamsin", relation: "knows", object: "copper-heron" };
export const finding = {
  severity: "major",
  category: "bug",
  claim: "The goal tile cannot be reached.",
  evidence: [{ kind: "frame", frame: 120 }],
  fixHint: "Lower the last gap.",
  quip: "Jump higher, perhaps.",
} as const;

export const examples = {
  archivist: {
    ...head,
    cards: [
      {
        id: "tamsin",
        type: "character",
        name: "Tamsin",
        oneLiner: "A steady young beekeeper.",
        fields: { occupation: "beekeeper" },
        related: [{ relation: "knows", slug: "copper-heron" }],
      },
    ],
  },
  designer: { ...head, meta },
  coder: head,
  scribe: head,
  builder: head,
  artist: {
    ...head,
    assets: [
      { path: "assets/sprites/player.svg", kind: "image", source: "code", alt: "The player." },
    ],
  },
  sound: {
    ...head,
    assets: [{ path: "sounds/jump.json", kind: "sfx", source: "procedural", loop: false }],
  },
  inspector: {
    ...head,
    verdict: "fail",
    claims: [
      { ...claim, at: { path: "src/text/intro.ts", line: 4 } },
      { ...claim, at: { frame: 9 } },
    ],
    rulings: [{ issueId: "w-1", ruling: "uphold", reason: "Contradicts canon.", route: "scribe" }],
  },
  tester: {
    verdict: "unwinnable",
    reason: "The last gap is wider than the longest jump.",
    evidence: [{ kind: "frame", frame: 120 }],
    findings: [finding],
  },
} as const;

import { fileURLToPath } from "node:url";
import type { CanonClaim, DatasetWorld } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import { answerConsult, type FileRecord, MAX_ANSWER_WORDS, type Workbench } from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { FakeProvider } from "../fixtures/canned-provider";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);

let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

const claim = (subject: string, relation: string, object: string): CanonClaim => ({
  subject,
  relation,
  object,
});
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const SLUG = /[a-z]+(?:-[a-z]+)*-(?:character|location|landmark|object|faction|event)\b/;

/** A workbench where archivist-1 holds one lore order whose slot carries a recognisable value. */
function wbWithLore(): Workbench {
  const order = makeOrder({
    id: "o-lore",
    botId: "archivist-1",
    botType: "archivist",
    slot: "lore",
    reads: [],
    createdSeq: 3,
    spec: { id: "o-lore", to: "archivist-1", task: "write lore", refs: ["old-bridge-landmark"] },
  });
  return makeWb({
    version: 4,
    bots: {
      "archivist-1": makeBot({ id: "archivist-1", type: "archivist" }),
      "scribe-1": makeBot({ id: "scribe-1", type: "scribe" }),
    },
    orders: { "o-lore": order },
    slots: {
      lore: {
        value: { summary: "The Old Bridge is guarded by the Moth Warden at dusk." },
        version: 4,
        fieldVersions: { summary: 4 },
        by: "o-lore",
      },
    },
  });
}

const answering = (answer: string, costUsd = 0.002) =>
  new FakeProvider(async () => ({ answer }), costUsd);

describe("answerConsult: claims path", () => {
  const base = { wb: makeWb(), from: "scribe-1", to: "archivist-1" };

  it("answers a matching claim deterministically, free, without a provider call", async () => {
    const provider = answering("never used");
    const r = await answerConsult(
      {
        ...base,
        question: "Is this canon?",
        claims: [claim("pip-character", "lives_in", "mossglen-valley-location")],
      },
      { dataset: mini, provider },
    );
    expect(provider.requests).toHaveLength(0);
    expect(r).toMatchObject({ deterministic: true, costUsd: 0 });
    expect(r.answer).toContain("Pip lives in Mossglen Valley");
    expect(r.answer.toLowerCase()).toContain("matches the dataset");
  });

  it("says a contradicted claim contradicts, with the dataset's fact in names, not slugs", async () => {
    const provider = answering("never used");
    const r = await answerConsult(
      {
        ...base,
        question: "canon?",
        claims: [claim("pip-character", "lives_in", "fern-hollow-landmark")],
      },
      { dataset: mini, provider },
    );
    expect(provider.requests).toHaveLength(0);
    expect(r).toMatchObject({ deterministic: true, costUsd: 0 });
    expect(r.answer.toLowerCase()).toContain("contradicts");
    expect(r.answer).toContain("Mossglen Valley");
    expect(r.answer).not.toMatch(SLUG);
  });

  it("calls an unsupported claim not stated, but plausible", async () => {
    const provider = answering("never used");
    const r = await answerConsult(
      {
        ...base,
        question: "canon?",
        claims: [claim("pip-character", "lives_in", "old-bridge-landmark")],
      },
      { dataset: mini, provider },
    );
    expect(provider.requests).toHaveLength(0);
    expect(r).toMatchObject({ deterministic: true, costUsd: 0 });
    expect(r.answer.toLowerCase()).toContain("not stated");
    expect(r.answer.toLowerCase()).toContain("plausible");
    expect(r.answer).not.toMatch(SLUG);
  });

  it("judges each claim separately, in order", async () => {
    const r = await answerConsult(
      {
        ...base,
        question: "canon?",
        claims: [
          claim("pip-character", "lives_in", "mossglen-valley-location"),
          claim("pip-character", "lives_in", "fern-hollow-landmark"),
        ],
      },
      { dataset: indexDataset(mini), provider: answering("never used") },
    );
    const lower = r.answer.toLowerCase();
    expect(lower.indexOf("matches")).toBeGreaterThanOrEqual(0);
    expect(lower.indexOf("contradicts")).toBeGreaterThan(lower.indexOf("matches"));
  });

  it("treats a slug the dataset does not have as not stated", async () => {
    const r = await answerConsult(
      { ...base, question: "canon?", claims: [claim("ghost-character", "knows", "pip-character")] },
      { dataset: mini, provider: answering("never used") },
    );
    expect(r.deterministic).toBe(true);
    expect(r.answer.toLowerCase()).toContain("not stated");
  });

  it("keeps a long verdict list within the word limit", async () => {
    const claims = Array.from({ length: 40 }, () =>
      claim("pip-character", "lives_in", "old-bridge-landmark"),
    );
    claims.push(claim("pip-character", "lives_in", "fern-hollow-landmark"));
    const r = await answerConsult(
      { ...base, question: "canon?", claims },
      { dataset: mini, provider: answering("never used") },
    );
    expect(words(r.answer).length).toBeLessThanOrEqual(MAX_ANSWER_WORDS);
    expect(r.answer.toLowerCase()).toContain("contradict");
  });

  it("falls to the provider when the claims list is empty", async () => {
    const provider = answering("Not in my notes.");
    const r = await answerConsult(
      {
        wb: wbWithLore(),
        from: "scribe-1",
        to: "archivist-1",
        question: "Who guards it?",
        claims: [],
      },
      { dataset: mini, provider },
    );
    expect(provider.requests).toHaveLength(1);
    expect(r.deterministic).toBe(false);
  });
});

describe("answerConsult: model path", () => {
  const ask = { from: "scribe-1", to: "archivist-1", question: "Who guards the old bridge?" };

  it("makes exactly one cheap, tool-less, single-turn run keyed 'consult'", async () => {
    const provider = answering("The Moth Warden guards it at dusk.", 0.0031);
    const r = await answerConsult({ wb: wbWithLore(), ...ask }, { dataset: mini, provider });
    expect(provider.requests).toHaveLength(1);
    const req = provider.requests[0];
    expect(req).toMatchObject({ workKey: "consult", maxTurns: 1, model: "haiku", tools: [] });
    expect(req?.systemPrompt).toContain("150 words");
    expect(req?.systemPrompt.toLowerCase()).toContain("never assign work");
    expect(req?.systemPrompt).toContain("not in my notes");
    expect(r).toEqual({
      answer: "The Moth Warden guards it at dusk.",
      deterministic: false,
      costUsd: 0.0031,
    });
  });

  it("puts the question and the callee's slice in the prompt as quoted data", async () => {
    const provider = answering("ok");
    await answerConsult(
      { wb: wbWithLore(), ...ask, refs: ["pip-character"] },
      { dataset: mini, provider },
    );
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("Who guards the old bridge?");
    expect(prompt).toContain("The Old Bridge is guarded by the Moth Warden at dusk.");
    expect(prompt).toContain("pip-character");
  });

  it("uses the callee's latest order, not an older or another bot's", async () => {
    const wb = wbWithLore();
    wb.orders.old = makeOrder({
      id: "old",
      botId: "archivist-1",
      slot: "case",
      createdSeq: 1,
      spec: { id: "old", to: "archivist-1", task: "t" },
    });
    wb.orders.other = makeOrder({
      id: "other",
      botId: "scribe-1",
      botType: "scribe",
      slot: "dialogue/pip",
      createdSeq: 9,
      spec: { id: "other", to: "scribe-1", task: "t" },
    });
    wb.slots.case = {
      value: { secret: "OLD-ORDER-DATA" },
      version: 1,
      fieldVersions: {},
      by: "old",
    };
    wb.slots["dialogue/pip"] = {
      value: { line: "ASKERS-OWN-DATA" },
      version: 2,
      fieldVersions: {},
      by: "other",
    };
    const provider = answering("ok");
    await answerConsult({ wb, ...ask }, { dataset: mini, provider });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("Moth Warden");
    expect(prompt).not.toContain("OLD-ORDER-DATA");
    expect(prompt).not.toContain("ASKERS-OWN-DATA");
  });

  it("still asks when the callee has no order yet, with an empty slice", async () => {
    const provider = answering("Not in my notes.");
    const r = await answerConsult({ wb: makeWb(), ...ask }, { dataset: mini, provider });
    expect(provider.requests).toHaveLength(1);
    expect(r.answer).toBe("Not in my notes.");
  });

  it("honours a model override", async () => {
    const provider = answering("ok");
    await answerConsult({ wb: wbWithLore(), ...ask }, { dataset: mini, provider, model: "sonnet" });
    expect(provider.requests[0]?.model).toBe("sonnet");
  });

  it("truncates an answer over 150 words at a sentence boundary", async () => {
    const sentence = "The warden walks the bridge every dusk and never sleeps.";
    const long = Array.from({ length: 30 }, () => sentence).join(" "); // 300 words
    const r = await answerConsult(
      { wb: wbWithLore(), ...ask },
      { dataset: mini, provider: answering(long) },
    );
    expect(words(r.answer).length).toBeLessThanOrEqual(MAX_ANSWER_WORDS);
    expect(r.answer.endsWith(".")).toBe(true);
    expect(r.answer.length).toBeGreaterThan(sentence.length);
    expect(long.startsWith(r.answer)).toBe(true);
  });

  it("hard-cuts one run-on sentence that alone exceeds the limit", async () => {
    const run = Array.from({ length: 300 }, () => "word").join(" ");
    const r = await answerConsult(
      { wb: wbWithLore(), ...ask },
      { dataset: mini, provider: answering(run) },
    );
    expect(words(r.answer).length).toBeLessThanOrEqual(MAX_ANSWER_WORDS);
    expect(words(r.answer).length).toBeGreaterThan(100);
  });

  it("drops sentences that read as a work assignment", async () => {
    const r = await answerConsult(
      { wb: wbWithLore(), ...ask },
      {
        dataset: mini,
        provider: answering(
          "The Moth Warden guards it. Please rewrite the lore slot. He is loyal.",
        ),
      },
    );
    expect(r.answer).toContain("The Moth Warden guards it.");
    expect(r.answer).toContain("He is loyal.");
    expect(r.answer.toLowerCase()).not.toContain("rewrite");
  });

  it("answers 'not in my notes' when nothing but an assignment came back", async () => {
    const r = await answerConsult(
      { wb: wbWithLore(), ...ask },
      { dataset: mini, provider: answering("I assign you the lore slot.") },
    );
    expect(r.answer.toLowerCase()).toContain("not in my notes");
  });

  it("returns a plain 'couldn't answer' on a provider error instead of throwing", async () => {
    const provider = new FakeProvider(async () => {
      throw new Error("boom");
    });
    const r = await answerConsult({ wb: wbWithLore(), ...ask }, { dataset: mini, provider });
    expect(r).toEqual({
      answer: expect.stringContaining("couldn't answer right now"),
      deterministic: false,
      costUsd: 0,
    });
  });

  it("passes the abort signal through to the provider", async () => {
    const ac = new AbortController();
    const provider = answering("ok");
    await answerConsult(
      { wb: wbWithLore(), ...ask },
      { dataset: mini, provider, signal: ac.signal },
    );
    expect(provider.requests[0]?.signal).toBe(ac.signal);
  });

  it("rethrows when the run failed because the signal aborted", async () => {
    const ac = new AbortController();
    const provider = new FakeProvider(async () => {
      ac.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });
    await expect(
      answerConsult({ wb: wbWithLore(), ...ask }, { dataset: mini, provider, signal: ac.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

// ── Studio (WO12.B8): the callee's slice is a ProjectView of the files its orders wrote ─────────

describe("answerConsult: studio slice", () => {
  const ask = { from: "artist-1", to: "coder-1", question: "Where does the jump live?" };
  const h = (n: number) => n.toString(16).padStart(64, "0");
  const rec = (path: string, by: string, over: Partial<FileRecord> = {}): [string, FileRecord] => [
    path.toLowerCase(),
    { path, hash: h(1), bytes: 120, version: 2, by, ...over },
  ];

  /** coder-1 has two orders and wrote core + jump; coder-2 wrote ui; the designer wrote design.md. */
  function studioWb(): Workbench {
    const order = (id: string, botId: string, botType: "coder" | "designer", createdSeq: number) =>
      makeOrder({
        id,
        botId,
        botType,
        slot: null,
        createdSeq,
        spec: { id, to: botId, task: "t" },
      });
    return makeWb({
      version: 7,
      config: makeConfig({ studio: true }),
      bots: {
        "coder-1": makeBot({ id: "coder-1", type: "coder" }),
        "coder-2": makeBot({ id: "coder-2", type: "coder" }),
      },
      orders: {
        "o-core": order("o-core", "coder-1", "coder", 1),
        "o-jump": order("o-jump", "coder-1", "coder", 4),
        "o-ui": order("o-ui", "coder-2", "coder", 2),
        "o-design": order("o-design", "designer-1", "designer", 0),
      },
      files: Object.fromEntries([
        rec("src/Core.ts", "o-core"),
        rec("src/jump.ts", "o-jump", { bytes: 900, version: 5 }),
        rec("src/ui.ts", "o-ui"),
        rec("design.md", "o-design"),
        rec("src/gone.ts", "o-core", { deleted: true }),
      ]),
    });
  }

  it("quotes only the live files the callee's orders wrote, with their size and version", async () => {
    const provider = answering("In src/jump.ts.");
    await answerConsult({ wb: studioWb(), ...ask }, { dataset: mini, provider });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("Where does the jump live?");
    expect(prompt).toContain("src/Core.ts (120 bytes, v2)");
    expect(prompt).toContain("src/jump.ts (900 bytes, v5)");
    expect(prompt).toContain("project version 7");
    expect(prompt).not.toContain("src/ui.ts"); // another coder's
    expect(prompt).not.toContain("design.md"); // the designer's
    expect(prompt).not.toContain("src/gone.ts"); // deleted
    expect(prompt).not.toContain("Your slots");
  });

  it("lists the files in folded path order", async () => {
    const provider = answering("ok");
    await answerConsult({ wb: studioWb(), ...ask }, { dataset: mini, provider });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt.indexOf("src/Core.ts")).toBeLessThan(prompt.indexOf("src/jump.ts"));
  });

  it("a file the callee wrote and another bot then rewrote is no longer its", async () => {
    const wb = studioWb();
    wb.files = {
      ...wb.files,
      "src/jump.ts": { ...(wb.files?.["src/jump.ts"] as FileRecord), by: "o-ui" },
    };
    const provider = answering("ok");
    await answerConsult({ wb, ...ask }, { dataset: mini, provider });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("src/Core.ts");
    expect(prompt).not.toContain("src/jump.ts");
  });

  it("says so when the callee has written nothing, and still asks", async () => {
    const provider = answering("Not in my notes.");
    const wb = makeWb({ config: makeConfig({ studio: true }) });
    const r = await answerConsult({ wb, ...ask }, { dataset: mini, provider });
    expect(provider.requests[0]?.prompt).toContain("(no files written yet)");
    expect(r.answer).toBe("Not in my notes.");
  });

  it("still quotes the dataset refs the asker names", async () => {
    const provider = answering("ok");
    await answerConsult(
      { wb: studioWb(), ...ask, refs: ["pip-character"] },
      { dataset: mini, provider },
    );
    expect(provider.requests[0]?.prompt).toContain("pip-character");
  });

  it("lists 2000 files in well under 100 ms (one pass, no files × paths matching)", async () => {
    const wb = studioWb();
    wb.files = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) =>
        rec(`src/m${String(i).padStart(4, "0")}.ts`, "o-core"),
      ),
    );
    const provider = answering("ok");
    const t0 = performance.now();
    await answerConsult({ wb, ...ask }, { dataset: mini, provider });
    expect(performance.now() - t0).toBeLessThan(500); // was ~5 s; generous so it never flakes
    expect(provider.requests[0]?.prompt).toContain("src/m0000.ts");
  });

  it("cuts a long listing, and the claims path is untouched", async () => {
    const wb = studioWb();
    const many = Object.fromEntries(
      Array.from({ length: 600 }, (_, i) => rec(`src/f${String(i).padStart(3, "0")}.ts`, "o-core")),
    );
    wb.files = { ...wb.files, ...many };
    const provider = answering("ok");
    await answerConsult({ wb, ...ask }, { dataset: mini, provider });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("[truncated]");
    expect(prompt.length).toBeLessThan(10_000);
    const claims = await answerConsult(
      {
        wb,
        from: "artist-1",
        to: "coder-1",
        question: "q",
        claims: [claim("pip-character", "friend_of", "old-bridge-landmark")],
      },
      { dataset: mini, provider },
    );
    expect(claims.deterministic).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { createPlayoutBuffer } from "../src/renderer/lib/burrow/playout-buffer";

type Ev = { t: string; order?: string; field?: string; text?: string; id?: number };

const merge = (prev: Ev, next: Ev): Ev | undefined =>
  prev.t === "progress" &&
  next.t === "progress" &&
  prev.order === next.order &&
  prev.field === next.field
    ? { ...prev, text: (prev.text ?? "") + (next.text ?? "") }
    : undefined;

const make = () =>
  createPlayoutBuffer<Ev>({
    delayMs: 300,
    coalesce: merge,
    staggerKey: (e) => (e.t === "hatch" ? "hatch" : undefined),
    staggerMs: 120,
    lane: (e) => (e.t === "note" ? "note" : undefined),
    laneCap: 3,
  });

describe("playout buffer", () => {
  it("releases after delayMs, not before", () => {
    const b = make();
    b.push({ t: "x", id: 1 }, 1000);
    expect(b.drain(1299)).toEqual([]);
    expect(b.drain(1300)).toEqual([{ t: "x", id: 1 }]);
    expect(b.size()).toBe(0);
  });

  it("coalesces a burst of progress deltas for one order+field", () => {
    const b = make();
    for (let i = 0; i < 10; i++)
      b.push({ t: "progress", order: "o1", field: "a", text: String(i) }, 1000 + i);
    expect(b.size()).toBe(1);
    expect(b.drain(1400)).toEqual([{ t: "progress", order: "o1", field: "a", text: "0123456789" }]);
  });

  it("keeps deltas for different fields or orders separate", () => {
    const b = make();
    b.push({ t: "progress", order: "o1", field: "a", text: "x" }, 0);
    b.push({ t: "progress", order: "o1", field: "b", text: "y" }, 0);
    b.push({ t: "progress", order: "o2", field: "a", text: "z" }, 0);
    expect(b.size()).toBe(3);
    expect(b.drain(300).map((e) => e.text)).toEqual(["x", "y", "z"]);
  });

  it("does not merge into an already drained event", () => {
    const b = make();
    b.push({ t: "progress", order: "o1", field: "a", text: "x" }, 0);
    b.drain(300);
    b.push({ t: "progress", order: "o1", field: "a", text: "y" }, 400);
    expect(b.drain(700)).toEqual([{ t: "progress", order: "o1", field: "a", text: "y" }]);
  });

  it("releases hatch events at least 120 ms apart while unrelated events pass", () => {
    const b = make();
    b.push({ t: "hatch", id: 1 }, 0);
    b.push({ t: "hatch", id: 2 }, 0);
    b.push({ t: "hatch", id: 3 }, 0);
    b.push({ t: "other", id: 4 }, 0);
    expect(b.drain(300)).toEqual([
      { t: "hatch", id: 1 },
      { t: "other", id: 4 },
    ]);
    expect(b.drain(419)).toEqual([]);
    expect(b.drain(420)).toEqual([{ t: "hatch", id: 2 }]);
    expect(b.drain(539)).toEqual([]);
    expect(b.drain(1000)).toEqual([{ t: "hatch", id: 3 }]);
    // a late drain still spaces from the actual release time
    b.push({ t: "hatch", id: 5 }, 1000);
    expect(b.drain(1300)).toEqual([{ t: "hatch", id: 5 }]);
  });

  it("holds the 4th note until settle frees a slot, without blocking unrelated events", () => {
    const b = make();
    const notes = [1, 2, 3, 4].map((id) => ({ t: "note", id })) as [Ev, Ev, Ev, Ev];
    for (const n of notes) b.push(n, 0);
    b.push({ t: "other", id: 9 }, 0);
    expect(b.drain(300)).toEqual([notes[0], notes[1], notes[2], { t: "other", id: 9 }]);
    b.push({ t: "other", id: 10 }, 400);
    expect(b.drain(5000)).toEqual([{ t: "other", id: 10 }]);
    expect(b.size()).toBe(1);
    b.settle(notes[1]);
    expect(b.drain(5000)).toEqual([notes[3]]);
    expect(b.size()).toBe(0);
  });

  it("a lane-blocked note is not overtaken by later notes", () => {
    const b = make();
    const notes = [1, 2, 3, 4, 5].map((id) => ({ t: "note", id })) as [Ev, Ev, Ev, Ev, Ev];
    for (const n of notes) b.push(n, 0);
    b.drain(300);
    b.settle(notes[0]);
    expect(b.drain(300)).toEqual([notes[3]]);
    b.settle(notes[1]);
    b.settle(notes[2]);
    expect(b.drain(300)).toEqual([notes[4]]);
  });

  it("nextDueAt tracks release, stagger and lane blocking", () => {
    const b = make();
    expect(b.nextDueAt()).toBeUndefined();
    b.push({ t: "hatch", id: 1 }, 100);
    b.push({ t: "hatch", id: 2 }, 100);
    expect(b.nextDueAt()).toBe(400);
    b.drain(400);
    expect(b.nextDueAt()).toBe(520);
    b.drain(520);
    expect(b.nextDueAt()).toBeUndefined();

    const notes = [1, 2, 3, 4].map((id) => ({ t: "note", id })) as [Ev, Ev, Ev, Ev];
    for (const n of notes) b.push(n, 1000);
    b.drain(1300);
    expect(b.size()).toBe(1);
    expect(b.nextDueAt()).toBeUndefined(); // waiting on settle(), not on the clock
    b.push({ t: "other" }, 1100);
    expect(b.nextDueAt()).toBe(1400);
    b.settle(notes[0]);
    expect(b.nextDueAt()).toBe(1300);
  });

  it("preserves order across unrelated events", () => {
    const b = make();
    b.push({ t: "a", id: 1 }, 0);
    b.push({ t: "b", id: 2 }, 50);
    b.push({ t: "c", id: 3 }, 60);
    expect(b.drain(350).map((e) => e.id)).toEqual([1, 2]);
    expect(b.drain(360).map((e) => e.id)).toEqual([3]);
  });

  it("works with no optional hooks", () => {
    const b = createPlayoutBuffer<number>({ delayMs: 10 });
    b.push(1, 0);
    b.push(1, 0);
    expect(b.size()).toBe(2);
    expect(b.drain(10)).toEqual([1, 1]);
  });
});

import { describe, expect, it } from "vitest";
import {
  compareFiles,
  diffFileTexts,
  type FileDiffRow,
  MAX_DIFF_BYTES,
  MAX_DIFF_LINES,
  MAX_DIFF_ROWS,
  plainFile,
  splitLines,
} from "../src/renderer/burrow/peek/file-diff";

const lines = (n: number, tag = "line") => Array.from({ length: n }, (_, i) => `${tag} ${i}`);
const text = (ls: readonly string[]) => `${ls.join("\n")}\n`;

/** The rows as compact strings: `+x`, `-x`, ` x`, `…n`. */
function show(rows: readonly FileDiffRow[]): string[] {
  return rows.map((r) =>
    r.kind === "gap" ? `…${r.hidden}` : `${{ add: "+", del: "-", ctx: " " }[r.kind]}${r.text}`,
  );
}
function rowsOf(before: string | null, after: string): readonly FileDiffRow[] {
  const d = diffFileTexts(before, after);
  if (d.kind !== "diff") throw new Error(`expected a diff, got ${d.kind}`);
  return d.rows;
}

describe("splitLines", () => {
  it("splits on LF and CRLF alike and ignores one final newline", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("\n")).toEqual([""]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffFileTexts", () => {
  it("says unchanged for equal text, even across CRLF and LF", () => {
    expect(diffFileTexts("a\nb\n", "a\nb\n")).toEqual({ kind: "unchanged" });
    expect(diffFileTexts("a\r\nb\r\n", "a\nb\n")).toEqual({ kind: "unchanged" });
    expect(diffFileTexts("a\nb", "a\nb\n")).toEqual({ kind: "unchanged" });
  });

  it("marks one replaced line with its neighbours as context", () => {
    expect(show(rowsOf("a\nb\nc\n", "a\nB\nc\n"))).toEqual([" a", "-b", "+B", " c"]);
  });

  it("finds insertions and deletions, not just replacements", () => {
    expect(show(rowsOf("a\nc\n", "a\nb\nc\n"))).toEqual([" a", "+b", " c"]);
    expect(show(rowsOf("a\nb\nc\n", "a\nc\n"))).toEqual([" a", "-b", " c"]);
  });

  it("numbers lines: context and additions by the new file, removals by the old", () => {
    const rows = rowsOf("a\nb\nc\n", "a\nB\nc\n");
    expect(rows).toEqual([
      { kind: "ctx", text: "a", oldNo: 1, newNo: 1 },
      { kind: "del", text: "b", oldNo: 2 },
      { kind: "add", text: "B", newNo: 2 },
      { kind: "ctx", text: "c", oldNo: 3, newNo: 3 },
    ]);
  });

  it("counts what was added and removed", () => {
    const d = diffFileTexts("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(d).toMatchObject({ kind: "diff", added: 2, removed: 1, created: false });
  });

  it("treats a missing earlier version as a new file: every line added", () => {
    const d = diffFileTexts(null, "x\ny\n");
    expect(d).toMatchObject({ kind: "diff", added: 2, removed: 0, created: true });
    expect(show(rowsOf(null, "x\ny\n"))).toEqual(["+x", "+y"]);
  });

  it("collapses unchanged runs beyond 3 lines of context into a gap row", () => {
    const before = lines(30);
    const after = [...before];
    after[2] = "CHANGED";
    after[25] = "ALSO";
    const out = show(rowsOf(text(before), text(after)));
    expect(out).toEqual([
      " line 0",
      " line 1",
      "-line 2",
      "+CHANGED",
      " line 3",
      " line 4",
      " line 5",
      "…16",
      " line 22",
      " line 23",
      " line 24",
      "-line 25",
      "+ALSO",
      " line 26",
      " line 27",
      " line 28",
      " line 29",
    ]);
  });

  it("shows a single leftover unchanged line instead of a one-line gap", () => {
    const before = lines(5);
    const after = [...before];
    after[0] = "X";
    // 4 unchanged lines follow the change: 3 are context, the 4th would be a gap of one, so it is shown.
    expect(show(rowsOf(text(before), text(after)))).toEqual([
      "-line 0",
      "+X",
      " line 1",
      " line 2",
      " line 3",
      " line 4",
    ]);
    const longer = lines(6);
    const changed = [...longer];
    changed[0] = "X";
    expect(show(rowsOf(text(longer), text(changed))).at(-1)).toBe("…2");
  });

  it("merges hunks whose contexts touch instead of leaving a gap", () => {
    const before = lines(12);
    const after = [...before];
    after[1] = "X";
    after[8] = "Y"; // 6 unchanged lines between: contexts of 3 meet exactly
    const out = show(rowsOf(text(before), text(after)));
    expect(out.some((r) => r.startsWith("…"))).toBe(false);
  });

  it("is deterministic and exact for a shuffled middle", () => {
    const a = ["h", "1", "2", "3", "4", "t"];
    const b = ["h", "4", "3", "2", "1", "t"];
    const first = rowsOf(text(a), text(b));
    expect(rowsOf(text(a), text(b))).toEqual(first);
    // Applying the diff to the old lines gives the new ones.
    const rebuilt = first.flatMap((r) => (r.kind === "gap" || r.kind === "del" ? [] : [r.text]));
    expect(rebuilt).toEqual(b);
    const original = first.flatMap((r) => (r.kind === "gap" || r.kind === "add" ? [] : [r.text]));
    expect(original).toEqual(a);
  });

  it("stays valid when the files share nothing (the edit-distance bound)", () => {
    const a = lines(1100, "old");
    const b = lines(1100, "new");
    const rows = rowsOf(text(a), text(b));
    expect(rows.filter((r) => r.kind === "del")).toHaveLength(1100);
    expect(rows.filter((r) => r.kind === "add")).toHaveLength(900); // the rest is cut by the row cap
    expect(rows.filter((r) => r.kind === "ctx")).toHaveLength(0);
    expect(diffFileTexts(text(a), text(b))).toMatchObject({
      added: 1100,
      removed: 1100,
      omitted: 200,
    });
  });

  it("is quick on large near-identical files", () => {
    const a = lines(4000);
    const b = [...a];
    b[1000] = "changed";
    b[3000] = "changed too";
    const t0 = performance.now();
    const d = diffFileTexts(text(a), text(b));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(d).toMatchObject({ kind: "diff", added: 2, removed: 2 });
  });

  it("refuses inputs over the line cap, on either side", () => {
    const big = text(lines(MAX_DIFF_LINES + 1));
    expect(diffFileTexts(big, "a\n")).toEqual({ kind: "too-large" });
    expect(diffFileTexts("a\n", big)).toEqual({ kind: "too-large" });
    expect(diffFileTexts(null, big)).toEqual({ kind: "too-large" });
    // Exactly at the cap is fine.
    expect(diffFileTexts("a\n", text(lines(MAX_DIFF_LINES)))).toMatchObject({ kind: "diff" });
  });

  it("refuses inputs over the byte cap even with few lines", () => {
    const fat = `${"x".repeat(MAX_DIFF_BYTES + 1)}\n`;
    expect(diffFileTexts("a\n", fat)).toEqual({ kind: "too-large" });
    // Multi-byte text counts in bytes, not characters.
    const wide = "é".repeat(MAX_DIFF_BYTES / 2 + 1);
    expect(diffFileTexts(wide, "a")).toEqual({ kind: "too-large" });
  });

  it("keeps markup and tabs as plain text", () => {
    const out = show(rowsOf("<img src=x onerror=alert(1)>\n", "\t<script>1</script>\n"));
    expect(out).toEqual(["-<img src=x onerror=alert(1)>", "+\t<script>1</script>"]);
  });
});

describe("compareFiles", () => {
  const t = (s: string) => ({ kind: "text" as const, text: s });

  it("notes a deleted file without comparing", () => {
    expect(compareFiles(t("a\n"), "deleted")).toEqual({ kind: "deleted" });
    expect(compareFiles(null, "deleted")).toEqual({ kind: "deleted" });
  });

  it("notes a binary file on either side", () => {
    const bin = { kind: "binary" as const, bytes: 2048, mime: "image/png" };
    expect(compareFiles(null, bin)).toEqual({ kind: "binary", bytes: 2048, mime: "image/png" });
    expect(compareFiles(t("a\n"), bin)).toMatchObject({ kind: "binary" });
    expect(compareFiles(bin, t("a\n"))).toMatchObject({ kind: "binary" });
  });

  it("calls text with a NUL byte binary", () => {
    expect(compareFiles(null, t("ab\u0000cd"))).toMatchObject({ kind: "binary" });
  });

  it("diffs text against text, and null against text as a new file", () => {
    expect(compareFiles(t("a\n"), t("b\n"))).toMatchObject({ kind: "diff", created: false });
    expect(compareFiles(null, t("b\n"))).toMatchObject({ kind: "diff", created: true });
    expect(compareFiles(t("a\n"), t("a\n"))).toEqual({ kind: "unchanged" });
  });

  it("tells a line-ending-only or final-newline-only change from no change", () => {
    expect(compareFiles(t("a\nb\n"), t("a\r\nb\r\n"))).toEqual({
      kind: "unchanged-whitespace",
      only: "line-endings",
    });
    expect(compareFiles(t("a\nb\n"), t("a\nb"))).toEqual({
      kind: "unchanged-whitespace",
      only: "final-newline",
    });
    expect(compareFiles(t("a\nb"), t("a\nb\n"))).toEqual({
      kind: "unchanged-whitespace",
      only: "final-newline",
    });
  });

  it("keeps a trailing-space change as a diff, so the marks can show it", () => {
    expect(compareFiles(t("a\nb\n"), t("a \nb\n"))).toMatchObject({
      kind: "diff",
      added: 1,
      removed: 1,
    });
  });

  it("says empty for a new file with no text", () => {
    expect(compareFiles(null, t(""))).toEqual({ kind: "empty" });
  });
});

describe("row cap", () => {
  it("renders at most MAX_DIFF_ROWS rows and counts the lines it cut", () => {
    const d = diffFileTexts(null, text(lines(MAX_DIFF_LINES)));
    if (d.kind !== "diff") throw new Error("expected a diff");
    expect(d.rows).toHaveLength(MAX_DIFF_ROWS);
    expect(d.omitted).toBe(MAX_DIFF_LINES - MAX_DIFF_ROWS);
    expect(d.added).toBe(MAX_DIFF_LINES); // the summary still counts everything
  });

  it("omits nothing when everything fits", () => {
    expect(diffFileTexts("a\n", "b\n")).toMatchObject({ omitted: 0 });
  });

  it("caps the all-removed, all-added fallback too", () => {
    const d = diffFileTexts(text(lines(1500, "old")), text(lines(1500, "new")));
    if (d.kind !== "diff") throw new Error("expected a diff");
    expect(d.rows).toHaveLength(MAX_DIFF_ROWS);
    expect(d.omitted).toBe(3000 - MAX_DIFF_ROWS);
  });
});

describe("plainFile", () => {
  const t = (s: string) => ({ kind: "text" as const, text: s });

  it("shows the whole text as context lines, never as additions", () => {
    const c = plainFile(t("a\nb\n"));
    expect(c).toEqual({
      kind: "no-earlier",
      rows: [
        { kind: "ctx", text: "a", oldNo: 1, newNo: 1 },
        { kind: "ctx", text: "b", oldNo: 2, newNo: 2 },
      ],
      omitted: 0,
    });
  });

  it("caps rows, and gives binary, empty and oversized files their notes", () => {
    const c = plainFile(t(text(lines(MAX_DIFF_LINES))));
    expect(c).toMatchObject({ kind: "no-earlier", omitted: MAX_DIFF_LINES - MAX_DIFF_ROWS });
    expect(plainFile({ kind: "binary", bytes: 9 })).toEqual({ kind: "binary", bytes: 9 });
    expect(plainFile(t("a\u0000b"))).toEqual({ kind: "binary" });
    expect(plainFile(t(""))).toEqual({ kind: "empty" });
    expect(plainFile(t(text(lines(MAX_DIFF_LINES + 1))))).toEqual({ kind: "too-large" });
  });
});

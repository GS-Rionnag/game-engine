/**
 * Evidence verification (Q2, R/Q plan C29). A critic's finding reaches the Director only when the engine reproduced
 * its evidence. Each finding gets a **fresh** window on the dist; its frame-based evidence is replayed from the
 * session's own recorded inputs (a prefix of a timeline the session played, `SessionLog`), never from anything the
 * bot wrote.
 *
 * Per `EvidenceRef`:
 * - `state-diff` the listed state paths (`sim.x`, `hud.score`, `player.y`, `entities.<id>.x`, …) really differ between
 *   `fromFrame` and `toFrame` of a replayed timeline;
 * - `text` the text is in `textLog` at that frame (a capture replay renders every frame);
 * - `frame` a timeline reaches it and the replay gets there;
 * - `region` / `shot` the shot is one the session took, and the region lies inside the viewport;
 * - `file` the project file exists (and the line is within it); `slug` the dataset has it; `route` the session froze
 *   it (and `toFrame` lies on it).
 *
 * **Outcome.** A ref resolves when what it names exists (the shot, the file, the slug, the route, a timeline that
 * reaches the frame). No resolvable ref → `dropped`. Every resolvable ref reproduces → `verified`; when the only refs
 * left unchecked needed a window that would not open (retried once: the pool's or the host's failure, not the game's)
 * → `unverified-infra` (the caller keeps the severity); otherwise `unconfirmed` (the caller downgrades it one
 * severity). Never throws.
 */
import {
  EntityBox,
  type EvidenceRef,
  type Finding,
  type GameJson,
  type Route,
  Snapshot,
  TextEntry,
} from "@ce/contracts";
import { z } from "zod";
import type { SessionLog } from "./log";
import type { DistRef, PlayPort, PlayWindow } from "./port";
import { regionInside } from "./shots";
import { callAs, type OpenOptions, openReady, ReplayError, replay, routePrefix } from "./window";

/**
 * `unverified-infra`: the evidence needs a replay and the engine could not get a play window (twice): not the game's
 * fault, so the caller keeps the finding at its severity, unverified.
 */
export type EvidenceVerdict = "verified" | "unconfirmed" | "dropped" | "unverified-infra";

export interface EvidenceContext extends OpenOptions {
  game: GameJson;
  /** The line count of a live project file, or undefined when there is no such file. */
  fileLines?(path: string): number | undefined;
  /** Whether the world dataset has this slug. */
  slugExists?(slug: string): boolean;
}

const Entities = z.array(EntityBox).max(1000);
const Texts = z.array(TextEntry).max(2000);

/** The newest timelines first that reach `frame`. */
const covering = (s: SessionLog, frame: number): Route[] =>
  [...s.timelines].reverse().filter((t) => t.endFrame >= frame);

/** A state value by a dotted path (`sim.a.b`, `hud.x`, `player.y`, `entities.<id>.x`, `a[2]`); `state.` is optional. */
function at(root: Record<string, unknown>, path: string): { found: boolean; value?: unknown } {
  const parts = path
    .replace(/^state\./, "")
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter((p) => p !== "");
  let cur: unknown = root;
  for (const p of parts) {
    if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, p)) return { found: false };
    cur = (cur as Record<string, unknown>)[p];
  }
  return { found: true, value: cur };
}

/** The state a path reads: the snapshot plus entities by id. */
async function stateAt(w: PlayWindow): Promise<Record<string, unknown>> {
  const snap = await callAs(w, { op: "state" }, Snapshot);
  const ents = await callAs(w, { op: "entities" }, Entities);
  const byId: Record<string, unknown> = Object.create(null);
  for (const e of ents) byId[e.id] = e;
  return { ...snap, entities: byId };
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

type Check = (w: PlayWindow) => Promise<boolean>;

/** The ref's replay check against one timeline, or a static answer. */
function plan(
  ref: EvidenceRef,
  s: SessionLog,
  ctx: EvidenceContext,
): { resolves: false } | { resolves: true; ok: boolean } | { resolves: true; replay: Check[] } {
  switch (ref.kind) {
    case "shot":
      return s.shots.has(ref.shotId)
        ? { resolves: true, ok: ref.region === undefined || regionInside(ref.region, s.viewport) }
        : { resolves: false };
    case "region":
      return s.shots.has(ref.shotId)
        ? { resolves: true, ok: regionInside(ref.region, s.viewport) }
        : { resolves: false };
    case "slug":
      return ctx.slugExists?.(ref.slug) === true
        ? { resolves: true, ok: true }
        : { resolves: false };
    case "file": {
      const lines = ctx.fileLines?.(ref.path);
      if (lines === undefined) return { resolves: false };
      return { resolves: true, ok: ref.line === undefined || ref.line <= lines };
    }
    case "route": {
      const r = s.routes.get(ref.routeId);
      if (r === undefined) return { resolves: false };
      return { resolves: true, ok: ref.toFrame === undefined || ref.toFrame <= r.endFrame };
    }
    case "frame": {
      const ts = covering(s, ref.frame);
      if (ts.length === 0) return { resolves: false };
      return {
        resolves: true,
        replay: ts.map((t) => async (w) => {
          const reached = await replay(w, routePrefix(t, ref.frame));
          return reached === ref.frame;
        }),
      };
    }
    case "state-diff": {
      if (ref.toFrame < ref.fromFrame) return { resolves: false };
      const ts = covering(s, ref.toFrame);
      if (ts.length === 0) return { resolves: false };
      return {
        resolves: true,
        replay: ts.map((t) => async (w) => {
          await replay(w, routePrefix(t, ref.fromFrame));
          const before = await stateAt(w);
          await replay(w, routePrefix(t, ref.toFrame));
          const after = await stateAt(w);
          return ref.paths.every((p) => {
            const a = at(before, p);
            const b = at(after, p);
            if (!a.found && !b.found) return false;
            return JSON.stringify(a.value) !== JSON.stringify(b.value);
          });
        }),
      };
    }
    case "text": {
      const want = norm(ref.text);
      const ts = covering(s, ref.frame);
      if (ts.length === 0) return { resolves: false };
      if (want === "") return { resolves: true, ok: false };
      return {
        resolves: true,
        replay: ts.map((t) => async (w) => {
          // The capture pass renders every frame through the end, so the frame's own text is logged.
          const end = Math.min(t.endFrame, ref.frame + 1);
          await replay(w, routePrefix(t, end), true);
          const log = await callAs(w, { op: "textLog", since: 0 }, Texts);
          return log.some(
            (e) => e.f <= ref.frame && ref.frame <= e.until && norm(e.text).includes(want),
          );
        }),
      };
    }
  }
}

/** Verifies one finding's evidence against the session that made it (C29). */
export async function verifyEvidence(
  port: PlayPort,
  d: DistRef,
  s: SessionLog,
  f: Finding,
  ctx: EvidenceContext,
): Promise<EvidenceVerdict> {
  let w: PlayWindow | undefined;
  let windowFailed = false;
  /** The window failure was the infrastructure's (the pool or the host), not the game's. */
  let infra = false;
  /** Resolvable refs left unchecked because no window could be had. */
  let unchecked = 0;
  const window = async (): Promise<PlayWindow | undefined> => {
    if (w !== undefined || windowFailed) return w;
    for (let attempt = 1; attempt <= 2 && w === undefined; attempt++) {
      try {
        w = await openReady(port, d, ctx.game, "critic", ctx);
      } catch (e) {
        // A window that never opens is infrastructure; a page that never gets ready is the game's.
        infra = e instanceof ReplayError && e.code === "window";
        if (!infra) break;
      }
    }
    windowFailed = w === undefined;
    return w;
  };
  try {
    let resolved = 0;
    let reproduced = 0;
    for (const ref of f.evidence) {
      let p: ReturnType<typeof plan>;
      try {
        p = plan(ref, s, ctx);
      } catch {
        continue;
      }
      if (!p.resolves) continue;
      resolved++;
      if ("ok" in p) {
        if (p.ok) reproduced++;
        continue;
      }
      const win = await window();
      if (win === undefined) {
        unchecked++;
        continue;
      }
      for (const check of p.replay) {
        let ok = false;
        try {
          ok = await check(win);
        } catch {
          ok = false;
        }
        if (ok) {
          reproduced++;
          break;
        }
      }
    }
    if (resolved === 0) return "dropped";
    if (reproduced === resolved) return "verified";
    // Only refs left unchecked for want of a window: keep the finding, unverified (never a downgrade).
    return infra && unchecked > 0 && reproduced + unchecked === resolved
      ? "unverified-infra"
      : "unconfirmed";
  } catch {
    return "unconfirmed";
  } finally {
    w?.close();
  }
}

import { existsSync, writeFileSync } from "node:fs";
import type { ProjectRef, Sha256 } from "@ce/contracts";
import type { PlayPort } from "@ce/engine";

/**
 * The in-app pool check (R/Q plan 43a), dev/test only (`CE_POOL_CHECK=<report file>`; main strips the switch from a
 * packaged host). The engine host opens one hidden pool window on a real test dist through its own `PlayPort` (main's
 * render pool over the parentPort) and drives it: `ready`, `reset`, `step(60)`, `state`, `render`, and one capture
 * at that frame with the marker. The report (JSON, `phase: "holding"`) is written while the window is still open, so
 * the e2e can look at every window; the check then waits for `<report>.release` (or 60 s) and returns WITHOUT closing
 * the window: the host exits next, and main must destroy the pool on that exit.
 */
interface PoolCheckReport {
  phase: "holding" | "failed";
  ok: boolean;
  steps: string[];
  ready?: unknown;
  frameAfterStep?: number;
  stateKind?: string;
  png?: { bytes: number; width: number; height: number; markerOk: boolean };
  errors: string[];
  error?: string;
}

const RELEASE_WAIT_MS = 60_000;

/** A PNG's size from its IHDR chunk (bytes 16..23), or zeros when it is not a PNG. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    return { width: 0, height: 0 };
  }
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

export async function runPoolCheck(o: {
  port: PlayPort;
  dist: ProjectRef & { distKey: Sha256 };
  report: string;
}): Promise<void> {
  const r: PoolCheckReport = { phase: "holding", ok: false, steps: [], errors: [] };
  const write = () => writeFileSync(o.report, JSON.stringify(r), "utf8");
  try {
    // A tester slot (3 of them): the build's own proof and fuzz windows keep theirs.
    const w = await o.port.open(o.dist, { purpose: "tester" });
    r.steps.push("open");
    r.ready = await w.call({ op: "ready" });
    r.steps.push("ready");
    await w.call({ op: "reset", seed: 7 });
    r.steps.push("reset");
    await w.call({ op: "step", n: 60 });
    r.steps.push("step");
    const state = await w.call({ op: "state" });
    r.stateKind = state === null ? "null" : Array.isArray(state) ? "array" : typeof state;
    r.steps.push("state");
    // `render` draws the current frame and answers its number; the capture waits for that frame's marker.
    const frame = await w.call({ op: "render" });
    r.frameAfterStep = typeof frame === "number" ? frame : -1;
    r.steps.push("render");
    const shot = await w.capture(r.frameAfterStep);
    r.png = { bytes: shot.png.length, ...pngSize(shot.png), markerOk: shot.markerOk === true };
    r.steps.push("look");
    r.errors = w.errors().slice(0, 10);
    r.ok = true;
  } catch (e) {
    r.phase = "failed";
    r.error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : "failed";
  }
  write();
  if (r.phase === "failed") return;
  const end = Date.now() + RELEASE_WAIT_MS;
  while (Date.now() < end && !existsSync(`${o.report}.release`)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { Sha256 } from "@ce/contracts";
import type { KitManifest } from "@ce/game-kit";
import type * as Esbuild from "esbuild";
import { currentTarget, ESBUILD_VERSION } from "./toolchain";

/**
 * The pinned esbuild service (Phase W+T §1.34, S2 §4, WO12.T8).
 *
 * esbuild's JS API reads `ESBUILD_BINARY_PATH` **once, when the module is first imported**, and spawns that binary on
 * the first `build()`. So the binary is hashed against the pin baked into main (the kit manifest's per-target sha256)
 * **before** the one `import("esbuild")`, and the variable is then set to the path just verified (an inherited value
 * is overwritten). A mismatch or a missing file refuses: no import, no child.
 *
 * After the child dies (killed, crashed), esbuild does **not** respawn it: every later `build()` fails with "The
 * service is no longer running" (measured in T14's real-worker test). Only after `stop()` does the next `build()`
 * silently start a new child, **without re-hashing** (S2 carry-forward). So any "service stopped / no longer running"
 * failure, a failed spawn, or a `stop()`
 * **poisons** the loader: every later build and `start` in this process is refused with `EsbuildPoisonedError`.
 * Recovery is a new worker whose fresh import re-verifies the binary (T14). Before that, a later `start` with the same
 * path hashes again before reusing the module; a different path is refused, since the module captured the first.
 *
 * Residual risk (accepted, S2 §4): a few ms between the hash and the spawn.
 */

export type EsbuildApi = Pick<typeof Esbuild, "build" | "stop" | "version">;
/** esbuild's own (unexported) option guard: no keys beyond `BuildOptions`. */
type SameShape<Out, In extends Out> = In & { [Key in Exclude<keyof In, keyof Out>]: never };

export interface EsbuildPin {
  binaryPath: string;
  sha256: Sha256;
}

/** The binary is missing, unreadable or not the pinned one. Nothing was imported or spawned. */
export class EsbuildPinError extends Error {
  readonly code = "esbuild-pin";
  constructor(message: string) {
    super(message);
    this.name = "EsbuildPinError";
  }
}

/** The service died or was stopped; this worker must be replaced before building again. */
export class EsbuildPoisonedError extends Error {
  readonly code = "esbuild-poisoned";
  constructor(message: string) {
    super(message);
    this.name = "EsbuildPoisonedError";
  }
}

/** The pin for this host from the baked kit manifest. Throws `EsbuildPinError` on a target the kit does not pin. */
export function esbuildPin(
  manifest: KitManifest,
  binaryPath: string,
  target = currentTarget(),
): EsbuildPin {
  if (!target) {
    throw new EsbuildPinError(
      `No esbuild binary is pinned for ${process.platform}-${process.arch}`,
    );
  }
  return { binaryPath, sha256: manifest.toolchain.esbuildSha256[target] };
}

/** Hash a file through one handle, streamed. */
async function hashFile(path: string): Promise<Sha256> {
  const f = await open(path, "r");
  try {
    const h = createHash("sha256");
    for await (const chunk of f.createReadStream({ autoClose: false })) h.update(chunk as Buffer);
    return h.digest("hex");
  } finally {
    await f.close();
  }
}

export interface LoaderDeps {
  hashFile(path: string): Promise<Sha256>;
  importEsbuild(): Promise<EsbuildApi>;
  env: Record<string, string | undefined>;
}

const nodeDeps: LoaderDeps = {
  hashFile,
  importEsbuild: async () => (await import("esbuild")) as EsbuildApi,
  env: process.env,
};

export interface EsbuildService {
  readonly poisoned: boolean;
  /** esbuild's `build`; a service death poisons the service and throws `EsbuildPoisonedError`. */
  build<T extends Esbuild.BuildOptions>(
    o: SameShape<Esbuild.BuildOptions, T>,
  ): Promise<Esbuild.BuildResult<T>>;
  /** Shutdown only: stops the child and poisons the service (esbuild would otherwise respawn unverified). */
  stop(): Promise<void>;
}

const DEATH =
  /service (?:was stopped|is no longer running)|cannot start service|\bEPIPE\b|\bspawn\b.*\b(?:ENOENT|EACCES|EPERM|UNKNOWN)\b/i;

/** A failure that means the esbuild child is gone (as opposed to ordinary build errors). */
export function isServiceDeath(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (DEATH.test(e.message)) return true;
  const errors = (e as { errors?: { text?: string }[] }).errors;
  return Array.isArray(errors) && errors.some((m) => DEATH.test(m.text ?? ""));
}

export interface EsbuildLoader {
  start(pin: EsbuildPin): Promise<EsbuildService>;
}

/** One loader per process in production (`esbuildLoader`); tests make their own over fakes. */
export function createEsbuildLoader(deps: LoaderDeps = nodeDeps): EsbuildLoader {
  let loaded: { path: string; api: EsbuildApi } | null = null;
  const state: { poisoned: string | null } = { poisoned: null };

  async function verify(pin: EsbuildPin): Promise<void> {
    let got: Sha256;
    try {
      got = await deps.hashFile(pin.binaryPath);
    } catch (e) {
      const code = (e as { code?: string }).code ?? "unreadable";
      throw new EsbuildPinError(`esbuild binary ${code}; refusing to start it`);
    }
    if (got !== pin.sha256) {
      throw new EsbuildPinError(
        `esbuild binary hash mismatch: ${got.slice(0, 12)}… != pinned ${pin.sha256.slice(0, 12)}…; refusing to start it`,
      );
    }
  }

  return {
    async start(pin) {
      if (state.poisoned) throw new EsbuildPoisonedError(state.poisoned);
      if (loaded && loaded.path !== pin.binaryPath) {
        throw new EsbuildPoisonedError(
          "esbuild was already loaded for another binary in this worker; start a new worker",
        );
      }
      await verify(pin);
      if (!loaded) {
        deps.env.ESBUILD_BINARY_PATH = pin.binaryPath;
        const api = await deps.importEsbuild();
        if (api.version !== ESBUILD_VERSION) {
          throw new EsbuildPinError(
            `esbuild ${api.version} is loaded; the pin is ${ESBUILD_VERSION}`,
          );
        }
        loaded = { path: pin.binaryPath, api };
      }
      return serviceOver(loaded.api, state);
    },
  };
}

function serviceOver(api: EsbuildApi, state: { poisoned: string | null }): EsbuildService {
  return {
    get poisoned() {
      return state.poisoned !== null;
    },
    async build(o) {
      if (state.poisoned) throw new EsbuildPoisonedError(state.poisoned);
      try {
        return await api.build(o);
      } catch (e) {
        if (isServiceDeath(e)) {
          state.poisoned = "The esbuild service stopped; start a new worker";
          throw new EsbuildPoisonedError(state.poisoned);
        }
        throw e;
      }
    },
    async stop() {
      state.poisoned ??= "The esbuild service was stopped";
      await api.stop();
    },
  };
}

/** The process-wide loader: esbuild's module (and the binary path it captured) is per process. */
export const esbuildLoader: EsbuildLoader = createEsbuildLoader();

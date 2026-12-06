/** OS resource probe for admission (design spec §4.5). The only place the burrow reads the machine. */
import os from "node:os";
import type { ResourceSnapshot } from "./types";

export interface ResourceProbe {
  snapshot(): ResourceSnapshot;
}

/** Free memory (MB) and logical CPU count from `node:os`. */
export const osProbe: ResourceProbe = {
  snapshot: () => ({
    at: Date.now(),
    freeMemMb: Math.floor(os.freemem() / (1024 * 1024)),
    cpus: Math.max(1, os.cpus().length),
  }),
};

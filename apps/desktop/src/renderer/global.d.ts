import type { CeApi } from "../shared/ce-api";

declare global {
  interface Window {
    /** Exposed by the preload script via contextBridge. */
    readonly ce: CeApi;
  }
}

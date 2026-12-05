import type { EngineEvent, StartBuildResponse, StatusResponse } from "@ce/contracts";

/** The whole surface the preload script exposes to the renderer as `window.ce`. */
export interface CeApi {
  readonly version: string;
  startBuild(prompt: string): Promise<StartBuildResponse>;
  cancelBuild(buildId: string): Promise<void>;
  /** Subscribes to engine events; returns an unsubscribe function. */
  onEvent(callback: (event: EngineEvent) => void): () => void;
  getStatus(): Promise<StatusResponse>;
}

export { gameFrameCsp } from "./build/dist";
export { type EsbuildPin, esbuildPin } from "./build/esbuild-service";
export { KitCorruptError, type KitManifest, type KitSource, loadKit } from "./build/kit";
export {
  type BuildView,
  type BuildWorkerClient,
  createBuildWorkerClient,
  nodeWorkers,
  type SpawnWorker,
} from "./build/worker-client";
export { UnsupportedBuildError } from "./burrow/resume";
export { indexDataset } from "./checks";
export { loadStudioKit, type StudioKit } from "./kit";
export { ClaudeProvider } from "./providers/claude/adapter";
export { buildClaudeArgs } from "./providers/claude/args";
export { resolveClaudeExecutable } from "./providers/claude/resolve";
export { toCliJsonSchema } from "./providers/claude/schema";
export { parseClaudeStream } from "./providers/claude/stream";
export type { ClaudeUsageResult } from "./providers/claude/usage";
export type { CodexUsageResult } from "./providers/codex/usage";
export { readCodexUsage } from "./providers/codex/usage";
export {
  type CrewOp,
  createMakeDriver,
  type MakeStop,
  ProjectFileError,
  type RunStudioOptions,
  readGameFile,
  runStudio,
  ScriptError,
  StudioMakeScript,
  type StudioRun,
  type StudioSettings,
  scriptConfigDir,
  spendByRole,
} from "./studio";
// TODO(R/Q sequencing): `export * from "./play";` once Q1's `src/play/` is merged (the orchestrator sequences it).

import type {
  AccountStatus,
  AccountsListResponse,
  AnswerRoundRequest,
  ApproveBriefRequest,
  ApproveBriefResponse,
  ClaudeAccount,
  ClaudeAccountInput,
  CrewControlRequest,
  EngineEvent,
  GetDatasetResponse,
  GetPassageRequest,
  GetPassageResponse,
  ListProjectFilesRequest,
  ListProjectFilesResponse,
  PickDirResponse,
  ReadProjectFileRequest,
  ReadProjectFileResponse,
  RescanResponse,
  SendMessageRequest,
  Settings,
  SignInMethod,
  SignInProgress,
  StatusResponse,
  StudioStartBuildRequest,
  StudioStartBuildResponse,
  UsageRefreshRequest,
  UsageSnapshot,
} from "@ce/contracts";

/** Claude accounts: list, edit, check, sign in and out. Secret values only ever travel renderer → main. */
interface CeAccountsApi {
  list(): Promise<AccountsListResponse>;
  /** A sensitive variable's value is write-only: it is saved, never returned. */
  upsert(account: ClaudeAccountInput): Promise<ClaudeAccount>;
  remove(id: string, deleteManagedDir: boolean): Promise<void>;
  setDefault(id: string): Promise<void>;
  status(id: string): Promise<AccountStatus>;
  /** Starts sign-in and returns at once; follow it with `onSignInProgress`. */
  signIn(id: string, method: SignInMethod): Promise<void>;
  signInCancel(id: string): Promise<void>;
  signOut(id: string): Promise<{ ok: boolean; error?: string }>;
  /** Native folder dialog; `path` is absent when cancelled. */
  pickDir(): Promise<PickDirResponse>;
  rescan(): Promise<RescanResponse>;
  /** Subscribes to sign-in progress; returns an unsubscribe function. */
  onSignInProgress(callback: (progress: SignInProgress) => void): () => void;
}

/** Rate-limit usage per account. Numbers only: failures carry a `reason`, never a message. */
interface CeUsageApi {
  /** The cached snapshot; also asks main to refresh anything older than a minute (arrives via `onChange`). */
  get(): Promise<UsageSnapshot>;
  /** Probes now, at most once per account per 30 s (a repeat inside that returns the cache). Omit the request for everything. */
  refresh(request?: UsageRefreshRequest): Promise<UsageSnapshot>;
  /** Subscribes to snapshots pushed when something changed; returns an unsubscribe function. */
  onChange(callback: (snapshot: UsageSnapshot) => void): () => void;
}

/**
 * A running studio build's customer actions (R5). Each goes to the engine host, which journals it with origin "host".
 * A refusal rejects with a fixed code (`refused`, `unknown-build`, `busy`, …), never with content.
 */
interface CeStudioApi {
  answerRound(request: AnswerRoundRequest): Promise<void>;
  /** "Approve", or "Approve with edits" (`edits`): answers the version that is now approved. */
  approveBrief(request: ApproveBriefRequest): Promise<ApproveBriefResponse>;
  /** Pause, resume (a budget pause's "continue"), raise a budget limit, or waive a finding. */
  crewControl(request: CrewControlRequest): Promise<void>;
  /** A file of a game at its live version, or at an earlier `hash` the journal recorded (Peek's diffs). */
  readProjectFile(request: ReadProjectFileRequest): Promise<ReadProjectFileResponse>;
  /** Peek's file listing of a game (tombstones included). */
  listProjectFiles(request: ListProjectFilesRequest): Promise<ListProjectFilesResponse>;
  /** A chat message to the Director (`botId`: an "Ask" from a Dot's peek panel). */
  sendMessage(request: SendMessageRequest): Promise<void>;
}

/** The whole surface the preload script exposes to the renderer as `window.ce`. */
export interface CeApi {
  readonly version: string;
  /** Starts a studio build on the picked account (the default without one). Rejects when it could not start. */
  startBuild(request: StudioStartBuildRequest): Promise<StudioStartBuildResponse>;
  cancelBuild(buildId: string): Promise<void>;
  readonly studio: CeStudioApi;
  /** Subscribes to engine events; returns an unsubscribe function. */
  onEvent(callback: (event: EngineEvent) => void): () => void;
  getStatus(): Promise<StatusResponse>;
  /** A world's validated dataset (cached in main). Rejects with a plain message if the world has none. */
  getDataset(worldId: string): Promise<GetDatasetResponse>;
  /** A source passage with surrounding text, clamped to its chapter (for quote cards). */
  getPassage(request: GetPassageRequest): Promise<GetPassageResponse>;
  getSettings(): Promise<Settings>;
  /** Partial: only the given fields change (theme and motion are saved independently). */
  setSettings(settings: Partial<Settings>): Promise<Settings>;
  readonly accounts: CeAccountsApi;
  readonly usage: CeUsageApi;
}

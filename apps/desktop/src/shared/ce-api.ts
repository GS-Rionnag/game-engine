import type {
  AccountStatus,
  AccountsListResponse,
  ClaudeAccount,
  ClaudeAccountInput,
  EngineEvent,
  GetDatasetResponse,
  GetGameResponse,
  GetPassageRequest,
  GetPassageResponse,
  GetWorldResponse,
  ListGamesResponse,
  PickDirResponse,
  RescanResponse,
  Settings,
  SignInMethod,
  SignInProgress,
  StartBuildResponse,
  StatusResponse,
  SubmitAnswersRequest,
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

/** The whole surface the preload script exposes to the renderer as `window.ce`. */
export interface CeApi {
  readonly version: string;
  startBuild(prompt: string): Promise<StartBuildResponse>;
  cancelBuild(buildId: string): Promise<void>;
  /** Answers the Director's questions for a build that is awaiting them. */
  submitAnswers(buildId: string, answers: SubmitAnswersRequest["answers"]): Promise<void>;
  /** Subscribes to engine events; returns an unsubscribe function. */
  onEvent(callback: (event: EngineEvent) => void): () => void;
  getStatus(): Promise<StatusResponse>;
  /** The loaded world pack (cached in main) plus its source chapter titles. */
  /** Saved games, newest first. */
  listGames(): Promise<ListGamesResponse>;
  getGame(worldId: string, gameId: string): Promise<GetGameResponse>;
  getWorld(worldId: string): Promise<GetWorldResponse>;
  /** A world's validated dataset (cached in main). Rejects with a plain message if the world has none. */
  getDataset(worldId: string): Promise<GetDatasetResponse>;
  /** A source passage with surrounding text, clamped to its chapter (for quote cards). */
  getPassage(request: GetPassageRequest): Promise<GetPassageResponse>;
  getSettings(): Promise<Settings>;
  /** Partial: only the given fields change (theme and motion are saved independently). */
  setSettings(settings: Partial<Settings>): Promise<Settings>;
  readonly accounts: CeAccountsApi;
}

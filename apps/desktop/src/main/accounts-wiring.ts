import {
  type BuildFailReason,
  IpcChannels,
  type SignInProgress,
  StartBuildRequest,
  type StartBuildResponse,
} from "@ce/contracts";
import { findCandidates } from "./account-discovery";
import { type AccountsEngine, registerAccountsIpc } from "./accounts-ipc";
import {
  type AccountsFs,
  type AccountsStore,
  AccountUnavailableError,
  createAccountsStore,
} from "./accounts-store";
import type { ResolvedAccount } from "./engine-client";
import { parseStartRequest } from "./ipc-routing";
import type { SecretsStore } from "./secrets";
import type { SettingsStore } from "./settings-store";

/** The engine client calls the wiring needs: the accounts ones plus starting (or refusing) a build. */
export interface WiringEngine extends AccountsEngine {
  startBuild(payload: unknown, account?: ResolvedAccount): StartBuildResponse;
  failBuild(reason: BuildFailReason, detail?: string): StartBuildResponse;
}

/** The slice of a BrowserWindow that progress updates use (so it can be faked in tests). */
export interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, payload: unknown): void };
}

export interface WiringFs extends AccountsFs {
  /** Names only. Rejects for a missing path or a file. */
  readdir(dir: string): Promise<string[]>;
  exists(p: string): Promise<boolean>;
  readFile(p: string): Promise<string>;
  realpath(p: string): Promise<string>;
}

export interface AccountsWiringDeps {
  settings: SettingsStore;
  secrets: SecretsStore;
  /** Whether secret values can be encrypted now (the cipher's `isAvailable`). */
  secretsAvailable: () => boolean;
  engine: WiringEngine;
  fs: WiringFs;
  /** The app's own environment; only read, never logged. */
  env: Record<string, string | undefined>;
  /** The folder discovery scans (the real home, or a test home). */
  homedir: string;
  userDataDir: string;
  /** The main window, if there is one; resolved on each call. */
  getWindow: () => WindowLike | null;
  /** Native folder dialog in main; undefined when cancelled. Only ever runs on a user click. */
  pickDir: () => Promise<string | undefined>;
  /** Where the one-line first-run failure goes (default `console.warn`). */
  log?: (line: string) => void;
}

export interface AccountsWiring {
  store: AccountsStore;
  /** Resolves the build's account and starts it there; an unusable account fails the build. */
  startBuild(payload: unknown): Promise<StartBuildResponse>;
  /** Pushes sign-in progress to the main window. Never throws. */
  sendProgress(progress: SignInProgress): void;
  /** Registers the accounts handlers; `handle` is already wrapped with the trusted-sender guard. */
  registerIpc(handle: (channel: string, handler: (payload: unknown) => unknown) => void): void;
  /** Seeds accounts on first run. Never rejects: a failure is logged as one plain line. */
  ensureFirstRun(): Promise<void>;
  /**
   * Calls `listener` after an account was added, edited, removed, signed in or out (and after
   * first-run seeding); `id` is that account when known. A throwing listener is ignored.
   */
  onChanged(listener: (id: string | undefined) => void): void;
}

/** IPC channels whose success means the set of accounts or a login changed. */
const CHANGING_CHANNELS: ReadonlySet<string> = new Set([
  IpcChannels.accountsUpsert,
  IpcChannels.accountsRemove,
  IpcChannels.accountsSignOut,
]);

function idIn(value: unknown): string | undefined {
  const id =
    typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
  return typeof id === "string" ? id : undefined;
}

/** The accounts store, IPC and build-start resolution, composed from injected deps. */
export function createAccountsWiring(deps: AccountsWiringDeps): AccountsWiring {
  const { engine, fs, getWindow } = deps;
  const log = deps.log ?? ((line: string) => console.warn(line));
  const listeners: ((id: string | undefined) => void)[] = [];

  function notifyChanged(id: string | undefined): void {
    for (const listener of listeners) {
      try {
        listener(id);
      } catch {
        // A failing listener must not break the account action that triggered it.
      }
    }
  }

  const store = createAccountsStore({
    settings: deps.settings,
    secrets: deps.secrets,
    secretsAvailable: deps.secretsAvailable,
    discovery: {
      find: () =>
        findCandidates({
          env: deps.env,
          homedir: deps.homedir,
          readdir: fs.readdir,
          exists: fs.exists,
          readFile: fs.readFile,
          realpath: fs.realpath,
        }),
      // The signal is not forwarded: the engine client already caps every check with its own timer.
      statusOf: (configDir) =>
        engine.accountStatus({ accountId: "discovery", env: { CLAUDE_CONFIG_DIR: configDir } }),
    },
    userDataDir: deps.userDataDir,
    fs: { mkdir: fs.mkdir, rm: fs.rm },
    env: deps.env,
    homedir: deps.homedir,
  });

  function sendProgress(progress: SignInProgress): void {
    if (progress.state === "signed-in") notifyChanged(progress.id);
    try {
      const window = getWindow();
      if (!window || window.isDestroyed()) return;
      window.webContents.send(IpcChannels.accountsSignInProgress, progress);
    } catch {
      // The window went away mid-send; progress is best effort and may carry a sign-in URL.
    }
  }

  async function startBuild(payload: unknown): Promise<StartBuildResponse> {
    // Throws on an invalid payload, as before accounts existed.
    parseStartRequest(payload);
    const { accountId } = StartBuildRequest.parse(payload);
    let account: ResolvedAccount;
    try {
      account = await store.resolveAccountEnv(accountId);
    } catch (error) {
      if (error instanceof AccountUnavailableError)
        return engine.failBuild("account", error.message);
      throw error;
    }
    return engine.startBuild(payload, account);
  }

  return {
    store,
    startBuild,
    sendProgress,
    registerIpc(handle) {
      registerAccountsIpc({
        handle: (channel, handler) =>
          handle(
            channel,
            !CHANGING_CHANNELS.has(channel)
              ? handler
              : async (payload) => {
                  const result = await handler(payload);
                  // Upsert answers with the account; remove and sign-out are named in the request.
                  notifyChanged(
                    channel === IpcChannels.accountsUpsert ? idIn(result) : idIn(payload),
                  );
                  return result;
                },
          ),
        store,
        engine,
        pickDir: deps.pickDir,
        sendProgress,
      });
    },
    async ensureFirstRun() {
      try {
        // Only a run that added accounts is a change: every other launch must not probe at startup.
        if (await store.ensureFirstRun()) notifyChanged(undefined);
      } catch {
        // No error text: it could quote a path or a value.
        log("[accounts] first-run setup failed");
      }
    },
    onChanged(listener) {
      listeners.push(listener);
    },
  };
}

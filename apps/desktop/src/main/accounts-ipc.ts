import {
  AccountIdRequest,
  AccountRemoveRequest,
  AccountStatus,
  AccountsListResponse,
  AccountUpsertRequest,
  ClaudeAccount,
  IpcChannels,
  PickDirResponse,
  RescanResponse,
  type SignInMethod,
  SignInProgress,
  SignInRequest,
} from "@ce/contracts";
import type { z } from "zod";
import { type AccountsStore, AccountUnavailableError } from "./accounts-store";
import type { HostCommand } from "./host-protocol";

/** An account as main resolved it for one spawn, secrets included: never log or return it. */
type ResolvedAccount = Extract<HostCommand, { kind: "accountStatus" }>["account"];

/** What the accounts handlers need from the engine host (main's engine client implements it). */
export interface AccountsEngine {
  accountStatus(account: ResolvedAccount): Promise<AccountStatus>;
  signIn(
    account: ResolvedAccount,
    method: SignInMethod,
    onProgress: (p: SignInProgress) => void,
  ): Promise<void>;
  signInCancel(accountId: string): void;
  signOut(account: ResolvedAccount): Promise<{ ok: boolean; error?: string }>;
}

export interface AccountsIpcDeps {
  /** Registers one invoke handler; the caller has already wrapped it with the trusted-sender guard. */
  handle(channel: string, handler: (payload: unknown) => unknown): void;
  store: AccountsStore;
  engine: AccountsEngine;
  /** Native folder dialog in main; undefined when cancelled. */
  pickDir(): Promise<string | undefined>;
  /** Pushes a progress update to the renderer on IpcChannels.accountsSignInProgress. */
  sendProgress(progress: SignInProgress): void;
}

/** Where and why a payload failed, never the value (an upsert payload may hold a secret). */
function issuesOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

function parseRequest<T extends z.ZodType>(schema: T, payload: unknown): z.output<T> {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new Error(`Invalid request: ${issuesOf(parsed.error)}`);
  return parsed.data;
}

/** Shapes a response to its contract; anything extra is dropped, a mismatch is a plain error. */
function parseResponse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("Unexpected response from the accounts service");
  return parsed.data;
}

/** An account problem is the user's to fix and says so; anything else stays generic. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof AccountUnavailableError ? error.message : fallback;
}

export function registerAccountsIpc(deps: AccountsIpcDeps): void {
  const { handle, store, engine, pickDir, sendProgress } = deps;

  handle(IpcChannels.accountsList, async () =>
    parseResponse(AccountsListResponse, await store.list()),
  );

  handle(IpcChannels.accountsUpsert, async (payload) => {
    const { account } = parseRequest(AccountUpsertRequest, payload);
    return parseResponse(ClaudeAccount, await store.upsert(account));
  });

  handle(IpcChannels.accountsRemove, async (payload) => {
    const { id, deleteManagedDir } = parseRequest(AccountRemoveRequest, payload);
    await store.remove(id, { deleteManagedDir });
  });

  handle(IpcChannels.accountsSetDefault, async (payload) => {
    const { id } = parseRequest(AccountIdRequest, payload);
    await store.setDefault(id);
  });

  handle(IpcChannels.accountsRescan, async () =>
    parseResponse(RescanResponse, { candidates: await store.rescan() }),
  );

  handle(IpcChannels.accountsPickDir, async () => {
    const path = await pickDir();
    return parseResponse(PickDirResponse, path !== undefined ? { path } : {});
  });

  handle(IpcChannels.accountsStatus, async (payload): Promise<AccountStatus> => {
    const { id } = parseRequest(AccountIdRequest, payload);
    try {
      const account = await store.resolveAccountEnv(id);
      return parseResponse(AccountStatus, await engine.accountStatus(account));
    } catch (error) {
      // A configuration problem (off, deleted, unreadable secret) is not a missing CLI.
      return {
        installed: true,
        checkedAt: Date.now(),
        error: messageOf(error, "Couldn't check this account"),
      };
    }
  });

  handle(IpcChannels.accountsSignIn, async (payload): Promise<undefined> => {
    const { id, method } = parseRequest(SignInRequest, payload);
    const fail = (error: string): void => sendProgress({ id, state: "failed", error });
    let account: ResolvedAccount;
    try {
      account = await store.resolveAccountEnv(id);
    } catch (error) {
      fail(messageOf(error, "Couldn't start sign-in"));
      return undefined;
    }
    const onProgress = (progress: SignInProgress): void => {
      const parsed = SignInProgress.safeParse(progress);
      if (parsed.success) sendProgress(parsed.data);
    };
    // Not awaited: sign-in waits on the browser, and progress reaches the renderer as it comes.
    (async () => engine.signIn(account, method, onProgress))().catch(() =>
      fail("Couldn't start sign-in"),
    );
    return undefined;
  });

  handle(IpcChannels.accountsSignInCancel, (payload): undefined => {
    const { id } = parseRequest(AccountIdRequest, payload);
    engine.signInCancel(id);
    return undefined;
  });

  handle(IpcChannels.accountsSignOut, async (payload): Promise<{ ok: boolean; error?: string }> => {
    const { id } = parseRequest(AccountIdRequest, payload);
    let account: ResolvedAccount;
    try {
      account = await store.resolveAccountEnv(id);
    } catch (error) {
      return { ok: false, error: messageOf(error, "Couldn't sign out") };
    }
    try {
      const result = await engine.signOut(account);
      return {
        ok: result.ok === true,
        ...(typeof result.error === "string" ? { error: result.error } : {}),
      };
    } catch {
      return { ok: false, error: "Couldn't sign out" };
    }
  });
}

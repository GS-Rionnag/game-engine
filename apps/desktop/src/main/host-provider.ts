import type { AccountStatus, ProviderStatus, SignInMethod, SignInProgress } from "@ce/contracts";
import type { HostCommand, UsageProbeResult } from "./host-protocol";

/** An account as main resolved it for one command (secrets included; never echo it back). */
export type ResolvedAccount = Extract<HostCommand, { kind: "accountStatus" }>["account"];

/** The constructor options of the engine's Claude provider that the host sets. */
export interface ProviderOptions {
  executable?: string;
  env?: Record<string, string>;
  configDir?: string;
}

/**
 * Provider options for an account. The account's env carries `CLAUDE_CONFIG_DIR`, but the engine's
 * `mergeAccountEnv` drops that key from env (it only honours `configDir`), so it is split out here.
 * No account means a plain provider, which keeps the process's own `CLAUDE_CONFIG_DIR`. An empty
 * config dir reads as signed out, so it is omitted. Pure; never mutates the account.
 */
export function providerOptionsFor(account: ResolvedAccount | undefined): ProviderOptions {
  if (account === undefined) return {};
  const env: Record<string, string> = {};
  let configDir: string | undefined;
  for (const [key, value] of Object.entries(account.env)) {
    if (key.toUpperCase() === "CLAUDE_CONFIG_DIR") {
      if (value.trim() !== "") configDir = value;
    } else {
      env[key] = value;
    }
  }
  return {
    env,
    ...(configDir !== undefined && { configDir }),
    ...(account.binaryPath !== undefined && { executable: account.binaryPath }),
  };
}

/** The slice of `ClaudeProvider` the host uses (so tests can fake it). */
export interface HostProvider {
  detect(): Promise<ProviderStatus>;
  authStatus(): Promise<AccountStatus>;
  signIn(
    method: SignInMethod,
    onProgress: (update: Omit<SignInProgress, "id">) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  signOut(): Promise<{ ok: boolean; error?: string }>;
  /** This account's usage windows; never rejects in the engine, but the host guards anyway. */
  usage(): Promise<UsageProbeResult>;
}

import { z } from "zod";

/** Account ids name a directory and a keychain entry, so they are a safe slug. */
export const AccountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type AccountId = z.infer<typeof AccountId>;

/** Shape of an environment variable name. Use `AccountEnvName` to also apply the deny list. */
export const EnvVarName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

const DENIED_NAMES = new Set([
  "NODE_OPTIONS",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "CLAUDE_CONFIG_DIR",
]);
const DENIED_PREFIXES = ["ELECTRON_", "LD_", "DYLD_"];

export const ACCOUNT_ENV_DENY_LIST = {
  names: [...DENIED_NAMES],
  prefixes: DENIED_PREFIXES,
} as const;

/** Returns a plain-words reason when an account may not set this variable, else undefined. */
export function isDeniedAccountEnvName(name: string): string | undefined {
  const upper = name.toUpperCase();
  if (upper === "CLAUDE_CONFIG_DIR") return "Use the config folder field instead";
  if (DENIED_NAMES.has(upper) || DENIED_PREFIXES.some((p) => upper.startsWith(p))) {
    return `${name} can't be set on an account`;
  }
  return undefined;
}

export const AccountEnvName = EnvVarName.superRefine((name, ctx) => {
  const reason = isDeniedAccountEnvName(name);
  if (reason) ctx.addIssue({ code: "custom", message: reason });
});

const EnvValue = z.string().max(8192);

/** An env var as stored and listed. A sensitive var never carries its value, only `hasSecret`. */
export const EnvVar = z
  .strictObject({
    name: AccountEnvName,
    sensitive: z.boolean(),
    value: EnvValue.optional(),
    hasSecret: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.sensitive && v.value !== undefined) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "A secret value is never listed" });
    }
    if (!v.sensitive && v.hasSecret !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hasSecret"],
        message: "Only secret variables can hold a secret",
      });
    }
  });
export type EnvVar = z.infer<typeof EnvVar>;

/**
 * Upsert payload. Sensitive + value replaces the secret, sensitive without a value keeps the
 * saved one, `clear` removes it.
 */
export const EnvVarInput = z.strictObject({
  name: AccountEnvName,
  sensitive: z.boolean(),
  value: EnvValue.optional(),
  clear: z.boolean().optional(),
});
export type EnvVarInput = z.infer<typeof EnvVarInput>;

function uniqueNames(vars: { name: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  for (const [i, v] of vars.entries()) {
    const key = v.name.toUpperCase();
    if (seen.has(key)) {
      ctx.addIssue({ code: "custom", path: [i, "name"], message: `${v.name} is listed twice` });
    }
    seen.add(key);
  }
}

const accountShape = {
  id: AccountId,
  driver: z.literal("claude"),
  displayName: z.string().trim().min(1).max(60),
  enabled: z.boolean(),
  binaryPath: z.string().min(1).max(1024).optional(),
  configDir: z.string().min(1).max(1024).optional(),
  managedConfigDir: z.boolean(),
};

export const ClaudeAccount = z.strictObject({
  ...accountShape,
  env: z.array(EnvVar).max(64).superRefine(uniqueNames),
});
export type ClaudeAccount = z.infer<typeof ClaudeAccount>;

export const ClaudeAccountInput = z.strictObject({
  ...accountShape,
  env: z.array(EnvVarInput).max(64).superRefine(uniqueNames),
});
export type ClaudeAccountInput = z.infer<typeof ClaudeAccountInput>;

export const AccountStatus = z.object({
  installed: z.boolean(),
  version: z.string().optional(),
  path: z.string().optional(),
  loggedIn: z.boolean().optional(),
  authMethod: z.string().optional(),
  email: z.string().optional(),
  orgName: z.string().optional(),
  plan: z.string().optional(),
  loginExpiresAt: z.union([z.string(), z.number()]).optional(),
  /** Epoch milliseconds. */
  checkedAt: z.number(),
  error: z.string().optional(),
});
export type AccountStatus = z.infer<typeof AccountStatus>;

export const AccountCandidate = z.object({
  configDir: z.string(),
  displayName: z.string(),
  source: z.enum(["env", "home", "scan", "t3"]),
  alreadyAdded: z.boolean(),
  status: AccountStatus.optional(),
});
export type AccountCandidate = z.infer<typeof AccountCandidate>;

export const SignInMethod = z.enum(["claudeai", "console", "sso"]);
export type SignInMethod = z.infer<typeof SignInMethod>;

export const SignInProgress = z.object({
  id: AccountId,
  state: z.enum(["starting", "waiting-for-browser", "signed-in", "failed", "canceled"]),
  url: z.url().optional(),
  error: z.string().optional(),
});
export type SignInProgress = z.infer<typeof SignInProgress>;

export const AccountsListResponse = z.object({
  accounts: z.array(ClaudeAccount),
  defaultAccountId: AccountId.optional(),
});
export type AccountsListResponse = z.infer<typeof AccountsListResponse>;

export const AccountUpsertRequest = z.object({ account: ClaudeAccountInput });
export type AccountUpsertRequest = z.infer<typeof AccountUpsertRequest>;

export const AccountRemoveRequest = z.object({ id: AccountId, deleteManagedDir: z.boolean() });
export type AccountRemoveRequest = z.infer<typeof AccountRemoveRequest>;

/** Set-default, status, sign-out and sign-in-cancel all take just an id. */
export const AccountIdRequest = z.object({ id: AccountId });
export type AccountIdRequest = z.infer<typeof AccountIdRequest>;

export const SignInRequest = z.object({ id: AccountId, method: SignInMethod });
export type SignInRequest = z.infer<typeof SignInRequest>;

export const PickDirResponse = z.object({ path: z.string().optional() });
export type PickDirResponse = z.infer<typeof PickDirResponse>;

export const RescanResponse = z.object({ candidates: z.array(AccountCandidate) });
export type RescanResponse = z.infer<typeof RescanResponse>;

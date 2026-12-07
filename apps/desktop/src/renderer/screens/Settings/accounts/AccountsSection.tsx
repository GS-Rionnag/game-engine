import type {
  AccountCandidate,
  AccountStatus,
  AccountsListResponse,
  ClaudeAccount,
  ClaudeAccountInput,
  SignInMethod,
  SignInProgress,
} from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CueLight } from "../../../components/CueLight";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import { type AccountBusy, AccountCard } from "./AccountCard";
import { AccountForm } from "./AccountForm";
import { type UsageApi, useAccountsUsage } from "./AccountUsage";
import { candidateInput, type FormMode, isCandidateAdded } from "./accounts-form-model";
import {
  type AccountCheck,
  accountCardView,
  accountsSummary,
  applySignInProgress,
  beginSignIn,
  beginSignInCancel,
  describeAccountStatus,
  isSignInPending,
  plainError,
  type SignInState,
  withEnabled,
} from "./accounts-model";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

type AccountsApi = Pick<
  Window["ce"]["accounts"],
  | "list"
  | "status"
  | "setDefault"
  | "upsert"
  | "remove"
  | "signIn"
  | "signInCancel"
  | "signOut"
  | "onSignInProgress"
  | "pickDir"
  | "rescan"
>;

/** A first `list` slower than this shows "Looking for Claude accounts…" (main is still seeding on first run). */
const SLOW_LIST_MS = 300;
/** Cancel waits for main's "canceled"; if none comes (the engine host is gone), the card lets go after this. */
const CANCEL_GIVE_UP_MS = 5000;
/** How long a card counts as "just signed in" after its check lands (the flip plays once, inside this). */
const FLIP_MS = 1200;

type Phase = "loading" | "slow" | "ready" | "failed";

/** The one open form: a new account (top of the list), or an edit / duplicate below its card. */
type OpenForm = { mode: "add" } | { mode: "edit" | "duplicate"; accountId: string };

interface Found {
  phase: "idle" | "looking" | "done" | "failed";
  candidates: AccountCandidate[];
  error?: string;
}

export interface AccountsSectionProps {
  /** Defaults to `window.ce.accounts`. */
  api?: AccountsApi;
  /** Defaults to `window.ce.usage`; without one the cards simply show no usage. */
  usageApi?: UsageApi;
  /** Fixed clock for the usage countdowns (stories, tests). Omit for the wall clock. */
  usageNow?: number;
  /** The section heading; it takes DOM focus when the last account is removed (its card and Refresh all are gone). */
  headingId?: string;
}

/**
 * Settings → Accounts: every Claude account as a card with its live status. Statuses are checked when the section
 * opens, after an edit and on "Refresh all", in parallel per account, and never polled in the background.
 */
export function AccountsSection({
  api: given,
  usageApi,
  usageNow,
  headingId,
}: AccountsSectionProps) {
  // Read once: the effects below key on it.
  const [api] = useState<AccountsApi>(() => given ?? window.ce.accounts);
  // Each card's own rate-limit numbers, from the one shared usage subscription (never polled from here).
  const usage = useAccountsUsage(usageApi, usageNow);
  const reduced = useMotionReduced();
  const [phase, setPhase] = useState<Phase>("loading");
  const [list, setList] = useState<AccountsListResponse>({ accounts: [] });
  const [checks, setChecks] = useState<Record<string, AccountCheck>>({});
  const [busy, setBusy] = useState<Record<string, AccountBusy | undefined>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  // Sign-ins run in main; this is what the screen knows of each. The ref mirrors the state so a second click in the
  // same frame is refused before React re-renders (one sign-in per account at a time).
  const [signIns, setSignIns] = useState<Record<string, SignInState | undefined>>({});
  const signInsRef = useRef<Record<string, SignInState | undefined>>({});
  const [flips, setFlips] = useState<Record<string, boolean | undefined>>({});
  const flipPending = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const alive = useRef(true);
  const generation = useRef(new Map<string, number>());
  const refreshAllButton = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [form, setForm] = useState<OpenForm | null>(null);
  // The button that opened the form; focus goes back to it when the form closes.
  const formOpener = useRef<HTMLElement | null>(null);
  const [found, setFound] = useState<Found>({ phase: "idle", candidates: [] });
  const [adding, setAdding] = useState<Record<string, boolean | undefined>>({});
  const [foundErrors, setFoundErrors] = useState<Record<string, string | undefined>>({});
  const foundRef = useRef<HTMLUListElement>(null);
  // DOM focus to place once the element it names has rendered (the form's opener, a found folder's "Added").
  const pendingFocus = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useEffect(() => {
    const target = pendingFocus.current?.();
    if (!target) return;
    pendingFocus.current = null;
    target.focus({ preventScroll: true });
  });

  useEffect(() => {
    alive.current = true;
    const pending = timers.current;
    return () => {
      alive.current = false;
      for (const t of pending) clearTimeout(t);
      pending.clear();
    };
  }, []);

  const later = useCallback((ms: number, run: () => void) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      if (alive.current) run();
    }, ms);
    timers.current.add(t);
  }, []);

  const setSignIn = useCallback((id: string, next: SignInState | undefined) => {
    signInsRef.current = { ...signInsRef.current, [id]: next };
    setSignIns(signInsRef.current);
  }, []);

  const check = useCallback(
    (id: string) => {
      const gen = (generation.current.get(id) ?? 0) + 1;
      generation.current.set(id, gen);
      setChecks((c) => ({ ...c, [id]: "checking" }));
      const settle = (answer: AccountStatus) => {
        // Only the newest check of a card lands; an older answer that arrives late is dropped.
        if (!alive.current || generation.current.get(id) !== gen) return;
        setChecks((c) => ({ ...c, [id]: answer }));
        if (flipPending.current.delete(id) && answer.loggedIn) {
          setFlips((f) => ({ ...f, [id]: true }));
          later(FLIP_MS, () => setFlips((f) => ({ ...f, [id]: undefined })));
        }
      };
      api
        .status(id)
        .then(settle, (error: unknown) =>
          settle({ installed: true, checkedAt: Date.now(), error: plainError(error) }),
        );
    },
    [api, later],
  );

  // Sign-in progress from main, routed by account id. One subscription while the section is mounted. A sign-in
  // started before Settings was last closed keeps running in main; its next message shows here again. Until that
  // message comes, a reopened Settings knows nothing of it and the card offers "Sign in" from its re-check: that is
  // safe, because a new sign-in for the same account supersedes (aborts) the old run in main.
  useEffect(
    () =>
      api.onSignInProgress((progress: SignInProgress) => {
        if (!alive.current) return;
        const step = applySignInProgress(signInsRef.current[progress.id], progress);
        setSignIn(progress.id, step.next);
        if (step.signedIn) flipPending.current.add(progress.id);
        if (step.recheck) check(progress.id);
      }),
    [api, check, setSignIn],
  );

  const checkAll = useCallback(
    (accounts: ClaudeAccount[]) => {
      for (const a of accounts) if (a.enabled) check(a.id);
    },
    [check],
  );

  // Open: one `list` (main answers it once first-run seeding is done), then check every turned-on account.
  useEffect(() => {
    let cancelled = false;
    const slow = setTimeout(() => {
      if (!cancelled) setPhase((p) => (p === "loading" ? "slow" : p));
    }, SLOW_LIST_MS);
    api.list().then(
      (next) => {
        clearTimeout(slow);
        if (cancelled) return;
        setList(next);
        setPhase("ready");
        checkAll(next.accounts);
      },
      () => {
        clearTimeout(slow);
        if (!cancelled) setPhase("failed");
      },
    );
    return () => {
      cancelled = true;
      clearTimeout(slow);
    };
  }, [api, checkAll]);

  async function reload(): Promise<AccountsListResponse | undefined> {
    try {
      const next = await api.list();
      if (alive.current) setList(next);
      return next;
    } catch {
      return undefined;
    }
  }

  async function act(id: string, kind: AccountBusy, run: () => Promise<void>): Promise<boolean> {
    setBusy((b) => ({ ...b, [id]: kind }));
    setErrors((e) => ({ ...e, [id]: undefined }));
    try {
      await run();
      return true;
    } catch (error) {
      if (alive.current) setErrors((e) => ({ ...e, [id]: plainError(error) }));
      return false;
    } finally {
      if (alive.current) setBusy((b) => ({ ...b, [id]: undefined }));
    }
  }

  async function refreshAll() {
    const next = await reload();
    if (next && alive.current) checkAll(next.accounts);
  }

  async function setDefault(id: string) {
    if (await act(id, "default", () => api.setDefault(id))) await reload();
  }

  async function toggle(account: ClaudeAccount, enabled: boolean) {
    // The card disables its switch while a sign-in runs; never turn an account off under a waiting CLI.
    if (!enabled && isSignInPending(signInsRef.current[account.id])) return;
    const ok = await act(account.id, "toggle", async () => {
      await api.upsert(withEnabled(account, enabled));
    });
    // Turned off: stop any sign-in main may still run for it (Settings reopened mid-sign-in). Sent before the alive
    // checks, so it also goes out when Settings closed while this save was in flight. With none running it's a no-op.
    if (ok && !enabled) api.signInCancel(account.id).catch(() => {});
    if (!ok || !alive.current) return;
    await reload();
    if (!alive.current) return;
    if (enabled) check(account.id);
    else {
      // Nothing of a past sign-in (an error, never a link) outlives turning the account off.
      setSignIn(account.id, undefined);
      generation.current.set(account.id, (generation.current.get(account.id) ?? 0) + 1);
      setChecks((c) => ({ ...c, [account.id]: undefined }));
    }
  }

  function signIn(id: string, method: SignInMethod) {
    // The card disables Sign in while the on/off switch is saving; a sign-in must not start under a turn-off.
    if (busy[id] === "toggle") return;
    const next = beginSignIn(signInsRef.current[id], method);
    if (!next) return; // already running: a double click starts nothing
    setSignIn(id, next);
    setErrors((e) => ({ ...e, [id]: undefined }));
    api.signIn(id, method).catch((error: unknown) => {
      if (!alive.current) return;
      setSignIn(id, { phase: "failed", method, error: plainError(error) });
    });
  }

  function cancelSignIn(id: string) {
    const current = signInsRef.current[id];
    const next = beginSignInCancel(current);
    if (next === current || next?.phase !== "canceling") return;
    setSignIn(id, next);
    const quiet = () => {
      if (signInsRef.current[id]?.phase === "canceling") setSignIn(id, undefined);
    };
    api.signInCancel(id).then(
      () => later(CANCEL_GIVE_UP_MS, quiet),
      () => {
        if (alive.current) quiet();
      },
    );
  }

  async function signOut(id: string) {
    const ok = await act(id, "sign-out", async () => {
      const result = await api.signOut(id);
      if (!result.ok) throw new Error(result.error ?? "Couldn't sign out. Try again.");
    });
    if (ok && alive.current) check(id);
  }

  async function remove(id: string, deleteFolder: boolean) {
    if (!(await act(id, "remove", () => api.remove(id, deleteFolder)))) return;
    // Its edit or duplicate form goes with it (focus is placed below, not on the gone card's button).
    if (form && form.mode !== "add" && form.accountId === id) {
      formOpener.current = null;
      setForm(null);
    }
    const next = await reload();
    // The card and its focused control are gone; keep DOM focus in the section. With no accounts left, Refresh all
    // is gone too, so focus goes to the heading.
    const target =
      next && next.accounts.length === 0 && headingId
        ? document.getElementById(headingId)
        : refreshAllButton.current;
    target?.focus({ preventScroll: true });
  }

  function openForm(next: OpenForm, opener: HTMLElement | null) {
    formOpener.current = opener;
    setForm(next);
  }

  function closeForm() {
    const opener = formOpener.current;
    formOpener.current = null;
    setForm(null);
    // The opener stays mounted (Add account, or the card's Edit / Duplicate); if it is gone, the Add button.
    pendingFocus.current = () => (opener?.isConnected ? opener : addButton.current);
  }

  async function saveForm(input: ClaudeAccountInput) {
    // A rejection stays in the form, which shows it in plain words.
    await api.upsert(input);
    const next = await reload();
    if (!alive.current) return;
    closeForm();
    if (next?.accounts.some((a) => a.id === input.id && a.enabled)) check(input.id);
  }

  async function lookForFolders() {
    setFound((f) => ({ ...f, phase: "looking" }));
    setFoundErrors({});
    try {
      const { candidates } = await api.rescan();
      if (alive.current) setFound({ phase: "done", candidates });
    } catch (error) {
      if (alive.current) setFound({ phase: "failed", candidates: [], error: plainError(error) });
    }
  }

  async function addCandidate(candidate: AccountCandidate) {
    const key = candidate.configDir;
    if (adding[key]) return;
    setAdding((a) => ({ ...a, [key]: true }));
    setFoundErrors((e) => ({ ...e, [key]: undefined }));
    const input = candidateInput(
      candidate,
      list.accounts.map((a) => a.id),
    );
    try {
      await api.upsert(input);
      if (!alive.current) return;
      await reload();
      if (!alive.current) return;
      // Its Add button becomes "Added": keep focus on that row.
      pendingFocus.current = () =>
        foundRef.current?.querySelector<HTMLElement>(
          `[data-candidate="${CSS.escape(key)}"] [data-added]`,
        );
      check(input.id);
    } catch (error) {
      if (alive.current) setFoundErrors((e) => ({ ...e, [key]: plainError(error) }));
    } finally {
      if (alive.current) setAdding((a) => ({ ...a, [key]: undefined }));
    }
  }

  const takenIds = list.accounts.map((a) => a.id);
  const formFor = (mode: FormMode, account?: ClaudeAccount) => (
    <AccountForm
      key={`${mode}-${account?.id ?? "new"}`}
      mode={mode}
      {...(account ? { account } : {})}
      takenIds={takenIds}
      pickDir={() => api.pickDir()}
      onSave={saveForm}
      onCancel={closeForm}
    />
  );
  const formMotion = {
    initial: reduced ? (false as const) : { opacity: 0, y: -6 },
    animate: { opacity: 1, y: 0 },
    exit: reduced
      ? { opacity: 0, transition: { duration: 0 } }
      : { opacity: 0, y: -4, transition: { duration: 0.15, ease: EASE_OUT_STRONG } },
    transition: reduced ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT_STRONG },
  };
  const listItem = {
    layout: reduced ? false : ("position" as const),
    transition: { type: "spring" as const, visualDuration: 0.35, bounce: 0 },
  };

  const enabled = list.accounts.filter((a) => a.enabled);
  const allChecking = enabled.length > 0 && enabled.every((a) => checks[a.id] === "checking");
  const fade = {
    initial: reduced ? (false as const) : { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0, transition: { duration: reduced ? 0 : 0.15 } },
    transition: { duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG },
  };

  return (
    <div data-testid="accounts-section" data-phase={phase}>
      <AnimatePresence mode="wait" initial={false}>
        {phase === "loading" && <div key="loading" className="min-h-24" aria-busy="true" />}

        {phase === "slow" && (
          <motion.div
            key="slow"
            {...fade}
            data-testid="accounts-seeding"
            role="status"
            className="rounded-lg border border-line-soft bg-surface px-5 py-5 shadow-1"
          >
            <p className="m-0 flex items-center gap-2.5 font-text text-read text-text">
              <CueLight state="standby" decorative />
              Looking for Claude accounts…
            </p>
            <p className="m-0 mt-1.5 pl-[19px] text-ui-sm text-muted">
              The first time, the app checks the Claude folders on this computer. This takes a few
              seconds.
            </p>
          </motion.div>
        )}

        {phase === "failed" && (
          <motion.div
            key="failed"
            {...fade}
            role="alert"
            data-testid="accounts-failed"
            className="rounded-lg border border-line-soft bg-surface px-5 py-4 shadow-1"
          >
            <p className="m-0 flex items-center gap-2.5 text-ui font-medium text-danger">
              <CueLight state="error" decorative />
              Couldn't load your accounts.
            </p>
            <p className="m-0 mt-1 pl-[19px] text-ui-sm text-muted">
              Close Settings and open it again.
            </p>
          </motion.div>
        )}

        {phase === "ready" && (
          <motion.div key="ready" {...fade}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p
                data-testid="accounts-summary"
                aria-live="polite"
                className="m-0 text-ui-sm text-muted"
              >
                {list.accounts.length > 0 ? accountsSummary(list.accounts, checks) : ""}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  ref={addButton}
                  size="sm"
                  variant="secondary"
                  aria-expanded={form?.mode === "add"}
                  onClick={(e) => openForm({ mode: "add" }, e.currentTarget)}
                  leadingIcon={<PlusIcon />}
                  data-testid="accounts-add"
                >
                  Add account
                </Button>
                {list.accounts.length > 0 && (
                  <Button
                    ref={refreshAllButton}
                    size="sm"
                    variant="secondary"
                    loading={allChecking}
                    loadingLabel="Checking…"
                    onClick={refreshAll}
                    data-testid="accounts-refresh-all"
                  >
                    Refresh all
                  </Button>
                )}
              </div>
            </div>

            {list.accounts.length === 0 && form?.mode !== "add" && (
              <div
                data-testid="accounts-empty"
                className="mt-3 rounded-lg border border-line-soft border-dashed px-5 py-5"
              >
                <p className="m-0 font-text text-read text-text">No Claude accounts yet.</p>
                <p className="m-0 mt-1.5 max-w-[60ch] text-ui-sm text-muted">
                  Add one with Add account, or look below for a Claude folder you already have on
                  this computer.
                </p>
              </div>
            )}

            <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0 empty:hidden">
              <AnimatePresence initial={false}>
                {form?.mode === "add" && (
                  <motion.li key="form-add" {...formMotion}>
                    {formFor("add")}
                  </motion.li>
                )}
                {list.accounts.map((account) => {
                  const own = form && form.mode !== "add" && form.accountId === account.id;
                  const accountUsage = usage.forAccount("claude", account.id);
                  return [
                    <motion.li
                      key={account.id}
                      {...listItem}
                      exit={
                        reduced
                          ? { opacity: 0, transition: { duration: 0 } }
                          : {
                              opacity: 0,
                              scale: 0.98,
                              transition: { duration: 0.15, ease: EASE_OUT_STRONG },
                            }
                      }
                    >
                      <AccountCard
                        view={accountCardView(
                          account,
                          checks[account.id],
                          account.id === list.defaultAccountId,
                          signIns[account.id],
                        )}
                        busy={busy[account.id]}
                        error={errors[account.id]}
                        flip={flips[account.id] === true}
                        {...(accountUsage
                          ? {
                              usage: {
                                data: accountUsage,
                                now: usage.now,
                                refreshing: usage.refreshing,
                                onRetry: () =>
                                  usage.refresh({ provider: "claude", accountId: account.id }),
                              },
                            }
                          : {})}
                        onSetDefault={() => void setDefault(account.id)}
                        onToggle={(next) => void toggle(account, next)}
                        onRefresh={() => check(account.id)}
                        onRemove={(deleteFolder) => void remove(account.id, deleteFolder)}
                        onSignIn={(method) => signIn(account.id, method)}
                        onSignInCancel={() => cancelSignIn(account.id)}
                        onSignOut={() => void signOut(account.id)}
                        onEdit={() =>
                          openForm(
                            { mode: "edit", accountId: account.id },
                            document.activeElement as HTMLElement | null,
                          )
                        }
                        onDuplicate={() =>
                          openForm(
                            { mode: "duplicate", accountId: account.id },
                            document.activeElement as HTMLElement | null,
                          )
                        }
                        {...(own ? { formOpen: form.mode } : {})}
                      />
                    </motion.li>,
                    own ? (
                      <motion.li key={`form-${form.mode}-${account.id}`} {...formMotion}>
                        {formFor(form.mode, account)}
                      </motion.li>
                    ) : null,
                  ];
                })}
              </AnimatePresence>
            </ul>

            <FoundFolders
              found={found}
              accounts={list.accounts}
              adding={adding}
              errors={foundErrors}
              listRef={foundRef}
              reduced={reduced}
              onLook={() => void lookForFolders()}
              onAdd={(c) => void addCandidate(c)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * "Found on this computer": Claude folders main finds (CLAUDE_CONFIG_DIR, ~/.claude*, T3 Code) on request. Each new
 * one has Add (an external account the app never deletes); folders already in use say "Added".
 */
function FoundFolders({
  found,
  accounts,
  adding,
  errors,
  listRef,
  reduced,
  onLook,
  onAdd,
}: {
  found: Found;
  accounts: ClaudeAccount[];
  adding: Record<string, boolean | undefined>;
  errors: Record<string, string | undefined>;
  listRef: RefObject<HTMLUListElement | null>;
  reduced: boolean;
  onLook: () => void;
  onAdd: (candidate: AccountCandidate) => void;
}) {
  const looked =
    found.phase === "done" || (found.phase === "looking" && found.candidates.length > 0);
  const added = found.candidates.filter((c) => isCandidateAdded(c, accounts));
  const fresh = found.candidates.length - added.length;
  return (
    <section
      aria-labelledby="accounts-found-heading"
      data-testid="accounts-found"
      className="mt-8 border-line-soft border-t pt-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 max-w-[52ch]">
          <h3 id="accounts-found-heading" className="m-0 text-ui font-semibold text-text">
            Found on this computer
          </h3>
          <p className="m-0 mt-1 text-ui-sm text-muted">
            Claude folders you already use, in a terminal or another app. Adding one never moves or
            changes it.
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          loading={found.phase === "looking"}
          loadingLabel="Looking…"
          onClick={onLook}
          data-testid="accounts-rescan"
        >
          {found.phase === "idle" ? "Look for Claude folders" : "Look again"}
        </Button>
      </div>

      <p aria-live="polite" className="sr-only">
        {found.phase === "done"
          ? fresh === 0
            ? "No new Claude folders found."
            : `Found ${fresh} new Claude ${fresh === 1 ? "folder" : "folders"}.`
          : ""}
      </p>

      {found.phase === "failed" && (
        <p role="alert" className="m-0 mt-3 flex items-center gap-2 text-ui-sm text-danger">
          <CueLight state="error" decorative />
          {found.error ?? "Couldn't look for folders."} Try again.
        </p>
      )}

      {looked && found.candidates.length === 0 && (
        <p data-testid="accounts-found-none" className="m-0 mt-3 text-ui-sm text-muted">
          No Claude folders found on this computer.
        </p>
      )}

      {looked && found.candidates.length > 0 && (
        <motion.ul
          ref={listRef}
          initial={reduced ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
          className="m-0 mt-3 flex list-none flex-col divide-y divide-line-soft rounded-lg border border-line-soft p-0"
        >
          {found.candidates.map((c) => {
            const isAdded = isCandidateAdded(c, accounts);
            const status = c.status
              ? describeAccountStatus(true, c.status)
              : { cue: "off" as const, label: "Not checked" };
            const error = errors[c.configDir];
            return (
              <li
                key={c.configDir}
                data-candidate={c.configDir}
                data-testid="found-folder"
                data-state={isAdded ? "added" : "new"}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3"
              >
                <CueLight state={isAdded ? "clear" : status.cue} decorative />
                <div className="min-w-0 flex-1">
                  <p
                    className={`m-0 truncate text-ui font-medium ${isAdded ? "text-muted" : "text-text"}`}
                  >
                    {c.displayName}
                  </p>
                  <p className="m-0 mt-0.5 flex min-w-0 items-baseline gap-1.5 text-ui-sm text-muted">
                    <span title={c.configDir} className="min-w-0 truncate [direction:rtl]">
                      <bdi>{c.configDir}</bdi>
                    </span>
                    <span className="shrink-0">· {status.label}</span>
                  </p>
                  {error && (
                    <p role="alert" className="m-0 mt-1 text-ui-sm text-danger">
                      {error}
                    </p>
                  )}
                </div>
                {isAdded ? (
                  <span
                    data-added=""
                    tabIndex={-1}
                    className="inline-flex h-7 items-center gap-1.5 px-2.5 text-ui-sm font-medium text-muted"
                  >
                    <CheckIcon />
                    Added
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Add ${c.displayName}`}
                    loading={adding[c.configDir] === true}
                    loadingLabel="Adding…"
                    onClick={() => onAdd(c)}
                  >
                    Add
                  </Button>
                )}
              </li>
            );
          })}
        </motion.ul>
      )}
    </section>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="m3.5 8.5 3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

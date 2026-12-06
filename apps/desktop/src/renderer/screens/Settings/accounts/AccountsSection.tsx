import type {
  AccountStatus,
  AccountsListResponse,
  ClaudeAccount,
  SignInMethod,
  SignInProgress,
} from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CueLight } from "../../../components/CueLight";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import { type AccountBusy, AccountCard } from "./AccountCard";
import {
  type AccountCheck,
  accountCardView,
  accountsSummary,
  applySignInProgress,
  beginSignIn,
  beginSignInCancel,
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
>;

/** A first `list` slower than this shows "Looking for Claude accounts…" (main is still seeding on first run). */
const SLOW_LIST_MS = 300;
/** Cancel waits for main's "canceled"; if none comes (the engine host is gone), the card lets go after this. */
const CANCEL_GIVE_UP_MS = 5000;
/** How long a card counts as "just signed in" after its check lands (the flip plays once, inside this). */
const FLIP_MS = 1200;

type Phase = "loading" | "slow" | "ready" | "failed";

export interface AccountsSectionProps {
  /** Defaults to `window.ce.accounts`. */
  api?: AccountsApi;
  /** The section heading; it takes DOM focus when the last account is removed (its card and Refresh all are gone). */
  headingId?: string;
}

/**
 * Settings → Accounts: every Claude account as a card with its live status. Statuses are checked when the section
 * opens, after an edit and on "Refresh all", in parallel per account, and never polled in the background.
 */
export function AccountsSection({ api: given, headingId }: AccountsSectionProps) {
  // Read once: the effects below key on it.
  const [api] = useState<AccountsApi>(() => given ?? window.ce.accounts);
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
    if (!ok || !alive.current) return;
    await reload();
    if (!alive.current) return;
    if (enabled) check(account.id);
    else {
      // Nothing of a past sign-in (an error, never a link) outlives turning the account off. Main may still run one
      // this screen doesn't know of (Settings reopened mid-sign-in): cancel it too; with none running it's a no-op.
      setSignIn(account.id, undefined);
      api.signInCancel(account.id).catch(() => {});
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
    const next = await reload();
    // The card and its focused control are gone; keep DOM focus in the section. With no accounts left, Refresh all
    // is gone too, so focus goes to the heading.
    const target =
      next && next.accounts.length === 0 && headingId
        ? document.getElementById(headingId)
        : refreshAllButton.current;
    target?.focus({ preventScroll: true });
  }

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

        {phase === "ready" && list.accounts.length === 0 && (
          <motion.div
            key="empty"
            {...fade}
            data-testid="accounts-empty"
            className="rounded-lg border border-line-soft border-dashed px-5 py-5"
          >
            <p className="m-0 font-text text-read text-text">No Claude accounts yet.</p>
            <p className="m-0 mt-1.5 max-w-[60ch] text-ui-sm text-muted">
              Adding an account comes to this screen next: sign in to a new Claude account, or use a
              Claude folder you already have on this computer.
            </p>
          </motion.div>
        )}

        {phase === "ready" && list.accounts.length > 0 && (
          <motion.div key="list" {...fade}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p
                data-testid="accounts-summary"
                aria-live="polite"
                className="m-0 text-ui-sm text-muted"
              >
                {accountsSummary(list.accounts, checks)}
              </p>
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
            </div>
            <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
              <AnimatePresence initial={false}>
                {list.accounts.map((account) => (
                  <motion.li
                    key={account.id}
                    layout={reduced ? false : "position"}
                    exit={
                      reduced
                        ? { opacity: 0, transition: { duration: 0 } }
                        : {
                            opacity: 0,
                            scale: 0.98,
                            transition: { duration: 0.15, ease: EASE_OUT_STRONG },
                          }
                    }
                    transition={{ type: "spring", visualDuration: 0.35, bounce: 0 }}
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
                      onSetDefault={() => void setDefault(account.id)}
                      onToggle={(next) => void toggle(account, next)}
                      onRefresh={() => check(account.id)}
                      onRemove={(deleteFolder) => void remove(account.id, deleteFolder)}
                      onSignIn={(method) => signIn(account.id, method)}
                      onSignInCancel={() => cancelSignIn(account.id)}
                      onSignOut={() => void signOut(account.id)}
                    />
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

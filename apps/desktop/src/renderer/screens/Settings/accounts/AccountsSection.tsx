import type { AccountStatus, AccountsListResponse, ClaudeAccount } from "@ce/contracts";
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
  plainError,
  withEnabled,
} from "./accounts-model";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

type AccountsApi = Pick<
  Window["ce"]["accounts"],
  "list" | "status" | "setDefault" | "upsert" | "remove"
>;

/** A first `list` slower than this shows "Looking for Claude accounts…" (main is still seeding on first run). */
const SLOW_LIST_MS = 300;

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
  const alive = useRef(true);
  const generation = useRef(new Map<string, number>());
  const refreshAllButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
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
      };
      api
        .status(id)
        .then(settle, (error: unknown) =>
          settle({ installed: true, checkedAt: Date.now(), error: plainError(error) }),
        );
    },
    [api],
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
    const ok = await act(account.id, "toggle", async () => {
      await api.upsert(withEnabled(account, enabled));
    });
    if (!ok || !alive.current) return;
    await reload();
    if (!alive.current) return;
    if (enabled) check(account.id);
    else {
      generation.current.set(account.id, (generation.current.get(account.id) ?? 0) + 1);
      setChecks((c) => ({ ...c, [account.id]: undefined }));
    }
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
                      )}
                      busy={busy[account.id]}
                      error={errors[account.id]}
                      onSetDefault={() => void setDefault(account.id)}
                      onToggle={(next) => void toggle(account, next)}
                      onRefresh={() => check(account.id)}
                      onRemove={(deleteFolder) => void remove(account.id, deleteFolder)}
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

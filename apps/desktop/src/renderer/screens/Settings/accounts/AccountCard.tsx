import type { SignInMethod } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { type KeyboardEvent, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CueLight } from "../../../components/CueLight";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import { AccountUsagePanel, type AccountUsageProps } from "./AccountUsage";
import { type AccountCardView, removeCopy, SIGN_IN_METHODS, signOutCopy } from "./accounts-model";
import { SignInPanel } from "./SignInPanel";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

/** Which of the card's actions is waiting on main. */
export type AccountBusy = "default" | "toggle" | "remove" | "sign-out";

type Confirm = "remove" | "sign-out";
/** Where DOM focus goes once the next action area mounts (`data-autofocus` on the target). */
type FocusTarget = "cancel" | "remove" | "primary";
const FALLBACKS: Record<FocusTarget, string[]> = {
  cancel: ["cancel"],
  remove: ["remove"],
  // Sign in / Sign out; while the card re-checks neither exists, so Refresh, then Remove (always there).
  primary: ["primary", "refresh", "remove"],
};

export interface AccountCardProps {
  view: AccountCardView;
  busy?: AccountBusy;
  /** The last action's failure, in plain words. */
  error?: string;
  /** The card just signed in: its status flips in once the check lands (instant with reduced motion). */
  flip?: boolean;
  /** This account's rate-limit usage (WO12.U6b). Absent until the usage snapshot knows the account. */
  usage?: AccountUsageProps;
  onSetDefault: () => void;
  onToggle: (enabled: boolean) => void;
  onRefresh: () => void;
  onRemove: (deleteFolder: boolean) => void;
  onSignIn: (method: SignInMethod) => void;
  onSignInCancel: () => void;
  onSignOut: () => void;
  /** Opens the edit form below the card (WO10.4d). Absent: no Edit button. */
  onEdit?: () => void;
  /** Opens a pre-filled copy of this account in the form below the card. Absent: no Duplicate button. */
  onDuplicate?: () => void;
  /** Which form this card has open below it (the button's `aria-expanded`). */
  formOpen?: "edit" | "duplicate";
  /** Stories: open with the remove confirm showing. */
  defaultConfirmOpen?: boolean;
  /** Stories: open with the sign-out confirm showing. */
  defaultSignOutOpen?: boolean;
  /** Stories: open with "Other ways" expanded. */
  defaultOtherWaysOpen?: boolean;
}

const FOLDER_KIND = { managed: "Made by the app", external: "Your folder", inherited: "" } as const;

/**
 * One Claude account (M10 WO10.4): name, cue light + state, plan / org / masked email, CLI and folder, and its
 * actions. Sign in (Claude subscription; Console and SSO under "Other ways"), its progress while it runs, and Sign
 * out behind an inline confirm (WO10.4c). The email unmasks only while the pointer is over the card or focus is
 * inside it.
 */
export function AccountCard({
  view,
  busy,
  error,
  flip = false,
  usage,
  onSetDefault,
  onToggle,
  onRefresh,
  onRemove,
  onSignIn,
  onSignInCancel,
  onSignOut,
  onEdit,
  onDuplicate,
  formOpen,
  defaultConfirmOpen = false,
  defaultSignOutOpen = false,
  defaultOtherWaysOpen = false,
}: AccountCardProps) {
  const reduced = useMotionReduced();
  const uid = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [confirming, setConfirming] = useState<Confirm | null>(
    defaultConfirmOpen ? "remove" : defaultSignOutOpen ? "sign-out" : null,
  );
  const [deleteFolder, setDeleteFolder] = useState(false);
  const [otherWays, setOtherWays] = useState(defaultOtherWaysOpen);
  const cardRef = useRef<HTMLElement>(null);
  // DOM focus only: into whichever action area mounts next. With `mode="wait"` the next area mounts only after the
  // current one has left, so each area's ref callback picks the target up.
  const focusOnMount = useRef<FocusTarget | null>(null);
  const takeFocus = useCallback((el: HTMLElement | null) => {
    const want = focusOnMount.current;
    if (!el || !want) return;
    for (const key of FALLBACKS[want]) {
      const target = el.querySelector<HTMLElement>(`[data-autofocus="${key}"]`);
      if (target) {
        focusOnMount.current = null;
        target.focus({ preventScroll: true });
        return;
      }
    }
  }, []);

  const progress = view.auth.progress;
  const action = view.auth.action;

  /** Focus is in this card, or was on a control that just left the DOM. */
  const focusIsOurs = () => {
    const active = document.activeElement;
    return !active || active === document.body || !!cardRef.current?.contains(active);
  };

  // A sign-in that ends (signed in, canceled or failed) takes its panel with it: keep focus on the card.
  const hadProgress = useRef(progress !== undefined);
  useLayoutEffect(() => {
    if (hadProgress.current && !progress && focusIsOurs()) focusOnMount.current = "primary";
    hadProgress.current = progress !== undefined;
  });

  // The sign-out confirm closes by itself once the account is no longer signed in (sign-out done, re-checking).
  useLayoutEffect(() => {
    if (confirming === "sign-out" && action !== "sign-out" && busy !== "sign-out") {
      if (focusIsOurs()) focusOnMount.current = "primary";
      setConfirming(null);
    }
  });

  const reveal = hovered || focused;
  const copy = removeCopy(view, deleteFolder);
  const fade = reduced
    ? { initial: false as const, transition: { duration: 0 } }
    : {
        initial: { opacity: 0, y: -4 },
        transition: { duration: 0.18, ease: EASE_OUT_STRONG },
      };

  function openConfirm(kind: Confirm) {
    focusOnMount.current = "cancel";
    setConfirming(kind);
  }

  function closeConfirm() {
    focusOnMount.current = confirming === "sign-out" ? "primary" : "remove";
    setConfirming(null);
    setDeleteFolder(false);
  }

  function onConfirmKey(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    // Handled here, so Settings' Esc-to-go-back leaves it alone.
    e.preventDefault();
    closeConfirm();
  }

  function signIn(method: SignInMethod) {
    focusOnMount.current = "cancel";
    setOtherWays(false);
    onSignIn(method);
  }

  function cancelSignIn() {
    onSignInCancel();
  }

  const meta = [view.plan, view.org].filter(Boolean).join(" · ");
  const shownError = error ?? view.auth.error;
  const area = progress ? "sign-in" : (confirming ?? "actions");
  const areaMotion = {
    initial: fade.initial,
    animate: { opacity: 1, y: 0 },
    exit: reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0 },
    transition: reduced ? fade.transition : { duration: 0.15, ease: EASE_OUT_STRONG },
  };
  const signOut = signOutCopy(view.name);
  const showFlip = flip && view.status.cue === "go";

  return (
    <article
      ref={cardRef}
      aria-labelledby={`${uid}-name`}
      data-testid={`account-card-${view.id}`}
      data-default={view.isDefault || undefined}
      data-enabled={view.enabled}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      className={`relative rounded-lg border px-5 pt-4 pb-3 transition-[border-color,background-color,box-shadow] duration-180 ease-out-strong ${
        view.enabled ? "bg-surface shadow-1" : "bg-transparent shadow-none"
      } ${view.isDefault ? "border-line" : "border-line-soft"}`}
    >
      {/* Just signed in: one soft ring in the go colour that fades out (opacity only; none with reduced motion). */}
      <AnimatePresence>
        {showFlip && !reduced && (
          <motion.span
            key="flip"
            aria-hidden
            data-testid="account-flip"
            initial={{ opacity: 0.85 }}
            animate={{ opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.6, ease: EASE_OUT_STRONG }}
            className="pointer-events-none absolute -inset-px rounded-lg border-2 border-cue-go"
          />
        )}
      </AnimatePresence>

      <div className="flex items-start gap-3">
        <CueLight state={view.status.cue} decorative className="mt-[5px]" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              id={`${uid}-name`}
              className={`m-0 truncate text-ui font-semibold ${view.enabled ? "text-text" : "text-muted"}`}
            >
              {view.name}
            </h3>
            {view.isDefault && (
              <span
                data-testid="account-default-badge"
                className="rounded-sm bg-accent-wash px-1.5 py-[3px] text-micro font-semibold text-accent"
              >
                Default
              </span>
            )}
          </div>
          <p className="m-0 mt-1 flex flex-wrap items-baseline gap-x-1.5 text-ui-sm text-muted">
            {/* A new label after a sign-in turns in like a flip-board tile; every other change just swaps. */}
            <motion.span
              key={view.status.label}
              data-testid="account-status"
              initial={showFlip && !reduced ? { opacity: 0, rotateX: -70 } : false}
              animate={{ opacity: 1, rotateX: 0 }}
              transition={{ duration: 0.3, ease: EASE_OUT_STRONG }}
              style={{ transformPerspective: 240, display: "inline-block" }}
              className={
                view.status.cue === "error"
                  ? "font-medium text-danger"
                  : view.status.cue === "go"
                    ? "font-medium text-text"
                    : ""
              }
            >
              {view.status.label}
            </motion.span>
            {meta && (
              <>
                <span aria-hidden>·</span>
                <span data-testid="account-plan">{meta}</span>
              </>
            )}
            {view.email && (
              <>
                <span aria-hidden>·</span>
                <span
                  data-testid="account-email"
                  data-revealed={reveal}
                  title={reveal ? view.email : "Point at the card to show the email"}
                >
                  {reveal ? (
                    view.email
                  ) : (
                    <>
                      {view.emailMasked}
                      <span className="sr-only"> (email hidden)</span>
                    </>
                  )}
                </span>
              </>
            )}
          </p>
          {view.status.detail && (
            <p
              data-testid="account-detail"
              className={`m-0 mt-1 max-w-[60ch] text-ui-sm ${view.status.cue === "error" ? "text-danger" : "text-muted"}`}
            >
              {view.status.detail}
            </p>
          )}
        </div>
        <EnableSwitch
          name={view.name}
          checked={view.enabled}
          busy={busy === "toggle"}
          blocked={view.toggleBlocked}
          reasonId={`${uid}-toggle-blocked`}
          onChange={onToggle}
        />
      </div>

      {/* Usage belongs to a signed-in, turned-on account: a signed-out or off card shows nothing of it. */}
      {usage &&
        view.enabled &&
        !view.auth.progress &&
        view.auth.action !== "sign-in" &&
        view.auth.action !== "retry" && <AccountUsagePanel {...usage} />}

      <dl className="m-0 mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 pl-[21px] text-ui-sm">
        <dt className="text-muted">CLI</dt>
        <dd className="m-0 flex min-w-0 items-baseline gap-1.5 text-text">
          <span data-testid="account-cli" className="shrink-0">
            {view.cliLabel}
          </span>
          {view.cliPath && (
            <span title={view.cliPath} className="min-w-0 truncate text-muted [direction:rtl]">
              <bdi>{view.cliPath}</bdi>
            </span>
          )}
        </dd>
        <dt className="text-muted">Folder</dt>
        <dd className="m-0 flex min-w-0 items-baseline gap-1.5 text-text">
          <span
            data-testid="account-folder"
            title={view.folder.label}
            className="min-w-0 truncate [direction:rtl]"
          >
            <bdi>{view.folder.label}</bdi>
          </span>
          {FOLDER_KIND[view.folder.kind] && (
            <span className="shrink-0 text-muted">· {FOLDER_KIND[view.folder.kind]}</span>
          )}
        </dd>
      </dl>

      {shownError && (
        <p
          role="alert"
          id={`${uid}-error`}
          data-testid="account-error"
          className="m-0 mt-3 pl-[21px] text-ui-sm text-danger"
        >
          {shownError}
        </p>
      )}

      <div className="mt-3 border-line-soft border-t pt-3">
        <AnimatePresence mode="wait" initial={false}>
          {area === "sign-in" && progress && (
            <motion.div key="sign-in" ref={takeFocus} {...areaMotion}>
              <SignInPanel name={view.name} progress={progress} onCancel={cancelSignIn} />
            </motion.div>
          )}

          {area === "remove" && (
            <motion.div
              key="remove"
              ref={takeFocus}
              role="group"
              aria-labelledby={`${uid}-confirm`}
              data-testid="account-remove-confirm"
              onKeyDown={onConfirmKey}
              {...areaMotion}
              className="rounded-md border border-line-soft bg-board px-4 py-3"
            >
              <p id={`${uid}-confirm`} className="m-0 text-ui font-medium text-text">
                {copy.title}
              </p>
              <p data-testid="account-remove-copy" className="m-0 mt-1 text-ui-sm text-muted">
                {copy.body}
              </p>
              {copy.offerDelete && (
                <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-ui-sm text-text">
                  <input
                    type="checkbox"
                    checked={deleteFolder}
                    onChange={(e) => setDeleteFolder(e.target.checked)}
                    className="size-3.5 accent-[var(--ce-danger)]"
                  />
                  Also delete its folder
                </label>
              )}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="ghost" data-autofocus="cancel" onClick={closeConfirm}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  loading={busy === "remove"}
                  loadingLabel="Removing…"
                  onClick={() => onRemove(deleteFolder)}
                >
                  {copy.confirmLabel}
                </Button>
              </div>
            </motion.div>
          )}

          {area === "sign-out" && (
            <motion.div
              key="sign-out"
              ref={takeFocus}
              role="group"
              aria-labelledby={`${uid}-sign-out`}
              aria-describedby={`${uid}-sign-out-copy`}
              data-testid="account-sign-out-confirm"
              onKeyDown={onConfirmKey}
              {...areaMotion}
              className="rounded-md border border-line-soft bg-board px-4 py-3"
            >
              <p id={`${uid}-sign-out`} className="m-0 text-ui font-medium text-text">
                {signOut.title}
              </p>
              <p id={`${uid}-sign-out-copy`} className="m-0 mt-1 text-ui-sm text-muted">
                {signOut.body}
              </p>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="ghost" data-autofocus="cancel" onClick={closeConfirm}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  loading={busy === "sign-out"}
                  loadingLabel="Signing out…"
                  onClick={onSignOut}
                >
                  Sign out
                </Button>
              </div>
            </motion.div>
          )}

          {area === "actions" && (
            <motion.div
              key="actions"
              ref={takeFocus}
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
              transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div data-slot="account-primary" className="flex min-h-7 items-center gap-2">
                  <PrimaryAction
                    uid={uid}
                    view={view}
                    otherWays={otherWays}
                    onOtherWays={() => setOtherWays((open) => !open)}
                    onSignIn={signIn}
                    onSignOut={() => openConfirm("sign-out")}
                    saving={busy === "toggle"}
                    describedBy={shownError ? `${uid}-error` : undefined}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {view.canSetDefault && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busy === "default"}
                      loadingLabel="Saving…"
                      onClick={onSetDefault}
                    >
                      Set as default
                    </Button>
                  )}
                  {view.enabled && (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-autofocus="refresh"
                      aria-label={`Refresh ${view.name}`}
                      loading={view.checking}
                      loadingLabel="Checking…"
                      onClick={onRefresh}
                      leadingIcon={<RefreshIcon />}
                    >
                      Refresh
                    </Button>
                  )}
                  {onEdit && (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-action="edit"
                      aria-label={`Edit ${view.name}`}
                      aria-expanded={formOpen === "edit"}
                      disabled={busy !== undefined}
                      onClick={onEdit}
                    >
                      Edit
                    </Button>
                  )}
                  {onDuplicate && (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-action="duplicate"
                      aria-label={`Duplicate ${view.name}`}
                      aria-expanded={formOpen === "duplicate"}
                      disabled={busy !== undefined}
                      onClick={onDuplicate}
                    >
                      Duplicate
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    data-autofocus="remove"
                    aria-label={`Remove ${view.name}`}
                    disabled={busy !== undefined}
                    onClick={() => openConfirm("remove")}
                    className="hover:bg-danger/10 hover:text-danger"
                  >
                    Remove
                  </Button>
                </div>
              </div>
              {otherWays && canSignIn(view) && busy !== "toggle" && (
                <motion.div
                  id={`${uid}-other-ways`}
                  role="group"
                  aria-label="Other ways to sign in"
                  data-testid="account-other-ways"
                  initial={reduced ? false : { opacity: 0, y: -3 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
                  className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5"
                >
                  <span className="text-ui-sm text-muted">Or sign in with</span>
                  <Button size="sm" variant="secondary" onClick={() => signIn("console")}>
                    {SIGN_IN_METHODS.console}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => signIn("sso")}>
                    {SIGN_IN_METHODS.sso}
                  </Button>
                </motion.div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </article>
  );
}

function canSignIn(view: AccountCardView): boolean {
  const { action, blocked } = view.auth;
  return (action === "sign-in" || action === "retry") && !blocked;
}

/** The card's main sign-in control: Sign in (+ Other ways), Try again, Sign out, or a blocked Sign in with why. */
function PrimaryAction({
  uid,
  view,
  otherWays,
  onOtherWays,
  onSignIn,
  onSignOut,
  saving,
  describedBy,
}: {
  uid: string;
  view: AccountCardView;
  otherWays: boolean;
  onOtherWays: () => void;
  onSignIn: (method: SignInMethod) => void;
  onSignOut: () => void;
  /** The on/off switch is saving: no sign-in may start until it lands. */
  saving: boolean;
  describedBy: string | undefined;
}) {
  const { action, blocked, method } = view.auth;
  if (action === "sign-out") {
    return (
      <Button
        size="sm"
        variant="ghost"
        data-autofocus="primary"
        aria-label={`Sign out of ${view.name}`}
        onClick={onSignOut}
      >
        Sign out
      </Button>
    );
  }
  if (action === undefined) return null;
  if (blocked) {
    return (
      <>
        <Button size="sm" variant="secondary" disabled aria-describedby={`${uid}-blocked`}>
          Sign in
        </Button>
        <span
          id={`${uid}-blocked`}
          data-testid="account-sign-in-blocked"
          className="text-ui-sm text-muted"
        >
          {blocked}
        </span>
      </>
    );
  }
  const retry = action === "retry";
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        data-autofocus="primary"
        aria-label={retry ? undefined : `Sign in to ${view.name}`}
        aria-describedby={retry ? describedBy : undefined}
        disabled={saving}
        onClick={() => onSignIn(retry ? (method ?? "claudeai") : "claudeai")}
      >
        {retry ? "Try again" : "Sign in"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={otherWays}
        aria-controls={otherWays ? `${uid}-other-ways` : undefined}
        disabled={saving}
        onClick={onOtherWays}
        trailingIcon={<ChevronIcon open={otherWays} />}
      >
        Other ways
      </Button>
    </>
  );
}

/**
 * On/off switch. The thumb moves on transform only (quick); reduced motion snaps it. `blocked` disables it and says
 * why under it (a running sign-in: turning the account off would leave the CLI waiting with no Cancel).
 */
function EnableSwitch({
  name,
  checked,
  busy,
  blocked,
  reasonId,
  onChange,
}: {
  name: string;
  checked: boolean;
  busy: boolean;
  blocked: string | undefined;
  reasonId: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <span className="inline-flex shrink-0 flex-col items-end gap-1">
      <span className="inline-flex items-center gap-2 text-ui-sm text-muted">
        <span aria-hidden className="w-[1.75em] text-right">
          {checked ? "On" : "Off"}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={`Use ${name}`}
          aria-busy={busy || undefined}
          aria-describedby={blocked ? reasonId : undefined}
          // aria-disabled, not disabled: it stays in the Tab order so keyboard users hear why (the click is guarded).
          aria-disabled={blocked !== undefined || undefined}
          data-testid="account-enable"
          onClick={() => {
            if (!busy && !blocked) onChange(!checked);
          }}
          className={`relative inline-flex h-[18px] w-[30px] items-center rounded-full border transition-[background-color,border-color,opacity] duration-180 ease-out-strong active:scale-[.97] aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-busy:cursor-progress ${
            checked ? "border-accent-fill bg-accent-fill" : "border-line bg-board-well"
          }`}
        >
          <span
            aria-hidden
            className={`absolute left-[2px] size-3 rounded-full shadow-1 transition-transform duration-180 ease-out-strong motion-reduce:transition-none [html[data-reduced-motion=true]_&]:transition-none ${
              checked ? "translate-x-3 bg-on-accent" : "translate-x-0 bg-surface-raised"
            }`}
          />
        </button>
      </span>
      {blocked && (
        <span
          id={reasonId}
          data-testid="account-enable-blocked"
          className="max-w-[14rem] text-right text-micro text-muted"
        >
          {blocked}
        </span>
      )}
    </span>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
      className={`size-3 transition-transform duration-180 ease-out-strong motion-reduce:transition-none [html[data-reduced-motion=true]_&]:transition-none ${open ? "rotate-180" : ""}`}
    >
      <path
        d="m4 6 4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="M13 8a5 5 0 1 1-1.46-3.54M13 3v2.5h-2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

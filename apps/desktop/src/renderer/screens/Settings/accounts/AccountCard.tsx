import { AnimatePresence, motion } from "motion/react";
import { type KeyboardEvent, useCallback, useId, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CueLight } from "../../../components/CueLight";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import { type AccountCardView, removeCopy } from "./accounts-model";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

/** Which of the card's actions is waiting on main. */
export type AccountBusy = "default" | "toggle" | "remove";

export interface AccountCardProps {
  view: AccountCardView;
  busy?: AccountBusy;
  /** The last action's failure, in plain words. */
  error?: string;
  onSetDefault: () => void;
  onToggle: (enabled: boolean) => void;
  onRefresh: () => void;
  onRemove: (deleteFolder: boolean) => void;
  /** Stories: open with the remove confirm showing. */
  defaultConfirmOpen?: boolean;
}

const FOLDER_KIND = { managed: "Made by the app", external: "Your folder", inherited: "" } as const;

/**
 * One Claude account (M10 WO10.4): name, cue light + state, plan / org / masked email, CLI and folder, and its
 * simple actions. The email unmasks only while the pointer is over the card or focus is inside it.
 */
export function AccountCard({
  view,
  busy,
  error,
  onSetDefault,
  onToggle,
  onRefresh,
  onRemove,
  defaultConfirmOpen = false,
}: AccountCardProps) {
  const reduced = useMotionReduced();
  const uid = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [confirming, setConfirming] = useState(defaultConfirmOpen);
  const [deleteFolder, setDeleteFolder] = useState(false);
  // DOM focus only: into the confirm once it has mounted (it waits for the actions to leave), back to Remove after.
  // Ref callbacks, because with `mode="wait"` neither button exists yet when `confirming` changes.
  const focusOnMount = useRef<"cancel" | "remove" | null>(null);
  const cancelRef = useCallback((el: HTMLButtonElement | null) => {
    if (el && focusOnMount.current === "cancel") {
      focusOnMount.current = null;
      el.focus({ preventScroll: true });
    }
  }, []);
  const removeRef = useCallback((el: HTMLButtonElement | null) => {
    if (el && focusOnMount.current === "remove") {
      focusOnMount.current = null;
      el.focus({ preventScroll: true });
    }
  }, []);

  const reveal = hovered || focused;
  const copy = removeCopy(view, deleteFolder);
  const fade = reduced
    ? { initial: false as const, transition: { duration: 0 } }
    : {
        initial: { opacity: 0, y: -4 },
        transition: { duration: 0.18, ease: EASE_OUT_STRONG },
      };

  function openConfirm() {
    focusOnMount.current = "cancel";
    setConfirming(true);
  }

  function closeConfirm() {
    focusOnMount.current = "remove";
    setConfirming(false);
    setDeleteFolder(false);
  }

  function onConfirmKey(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    // Handled here, so Settings' Esc-to-go-back leaves it alone.
    e.preventDefault();
    closeConfirm();
  }

  const meta = [view.plan, view.org].filter(Boolean).join(" · ");

  return (
    <article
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
            <span
              data-testid="account-status"
              className={
                view.status.cue === "error"
                  ? "font-medium text-danger"
                  : view.status.cue === "go"
                    ? "font-medium text-text"
                    : ""
              }
            >
              {view.status.label}
            </span>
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
          onChange={onToggle}
        />
      </div>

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

      {error && (
        <p
          role="alert"
          data-testid="account-error"
          className="m-0 mt-3 pl-[21px] text-ui-sm text-danger"
        >
          {error}
        </p>
      )}

      <div className="mt-3 border-line-soft border-t pt-3">
        <AnimatePresence mode="wait" initial={false}>
          {confirming ? (
            <motion.div
              key="confirm"
              role="group"
              aria-labelledby={`${uid}-confirm`}
              data-testid="account-remove-confirm"
              onKeyDown={onConfirmKey}
              initial={fade.initial}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0 }}
              transition={reduced ? fade.transition : { duration: 0.15, ease: EASE_OUT_STRONG }}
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
                <Button ref={cancelRef} size="sm" variant="ghost" onClick={closeConfirm}>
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
          ) : (
            <motion.div
              key="actions"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
              transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              {/* Sign in / Sign out and Edit land here (next work orders). */}
              <div data-slot="account-primary" className="flex min-h-7 items-center gap-2" />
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
                    aria-label={`Refresh ${view.name}`}
                    loading={view.checking}
                    loadingLabel="Checking…"
                    onClick={onRefresh}
                    leadingIcon={<RefreshIcon />}
                  >
                    Refresh
                  </Button>
                )}
                <Button
                  ref={removeRef}
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${view.name}`}
                  disabled={busy !== undefined}
                  onClick={openConfirm}
                  className="hover:bg-danger/10 hover:text-danger"
                >
                  Remove
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </article>
  );
}

/** On/off switch. The thumb moves on transform only (quick); reduced motion snaps it. */
function EnableSwitch({
  name,
  checked,
  busy,
  onChange,
}: {
  name: string;
  checked: boolean;
  busy: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-ui-sm text-muted">
      <span aria-hidden className="w-[1.75em] text-right">
        {checked ? "On" : "Off"}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={`Use ${name}`}
        aria-busy={busy || undefined}
        data-testid="account-enable"
        onClick={() => {
          if (!busy) onChange(!checked);
        }}
        className={`relative inline-flex h-[18px] w-[30px] items-center rounded-full border transition-[background-color,border-color] duration-180 ease-out-strong active:scale-[.97] aria-busy:cursor-progress ${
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

/* The account picker on the start screen (WO10.5): which Claude account runs this build. The trigger shows the
   account with its cue light and state; the menu lists the enabled accounts (each with its cue and state, the default
   marked) and "Manage accounts…". The pick is per build: nothing is saved. Keyboard: Enter/Space/↓ open, ↑/↓ move,
   Esc closes and returns focus to the trigger. The menu opens upward (over the prompt box) when there is room. */
import type { ClaudeAccount } from "@ce/contracts";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CueLight } from "../components/CueLight";
import type { AccountCheck } from "./studio-model";

type Cue = "go" | "standby" | "off" | "error";

/** An account's state in two words, with its cue (colour is never the only signal: DESIGN.md 5). */
function accountState(check: AccountCheck): { cue: Cue; label: string } {
  if (check === undefined || check === "checking") return { cue: "standby", label: "Checking…" };
  if (!check.installed) return { cue: "error", label: "CLI missing" };
  if (check.error) return { cue: "error", label: "Couldn't check" };
  return check.loggedIn ? { cue: "go", label: "Signed in" } : { cue: "off", label: "Signed out" };
}

export interface AccountPickerProps {
  accounts: readonly ClaudeAccount[];
  defaultId?: string;
  /** The account this build will use. */
  selectedId: string | null;
  checks: Readonly<Record<string, AccountCheck>>;
  onSelect: (id: string) => void;
  onManage: () => void;
  disabled?: boolean;
}

function Chevron() {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0 text-muted">
      <path
        d="M3 4.5 6 7.5l3-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AccountPicker({
  accounts,
  defaultId,
  selectedId,
  checks,
  onSelect,
  onManage,
  disabled = false,
}: AccountPickerProps) {
  const enabled = accounts.filter((a) => a.enabled);
  const selected = enabled.find((a) => a.id === selectedId) ?? null;
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const state = accountState(selected ? checks[selected.id] : undefined);

  // Close on a click outside (the trigger toggles itself).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Room below? Otherwise open upward. Then focus the selected item.
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const r = trigger.current.getBoundingClientRect();
    const h = menu.current.offsetHeight;
    // Up when there is room above: the start screen's content below (the examples) never sits under the menu's edge.
    setUp(r.top - 6 - h > 8 || r.bottom + 6 + h > window.innerHeight - 8);
    const items = menu.current.querySelectorAll<HTMLElement>("[role^=menuitem]");
    const current = menu.current.querySelector<HTMLElement>("[aria-checked=true]");
    (current ?? items[0])?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = items.length;
      const next = e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n;
      items[next]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <button
        ref={trigger}
        type="button"
        data-testid="account-picker"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={
          selected ? `Account: ${selected.displayName}, ${state.label}` : "Choose an account"
        }
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex h-8 max-w-[15rem] items-center gap-2 rounded-md border border-line bg-surface px-2.5 font-ui text-ui text-text shadow-1 transition-[border-color,background-color] duration-120 ease-out-strong hover:border-faint hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:text-faint"
      >
        <CueLight state={selected ? state.cue : "off"} decorative />
        <span className="min-w-0 truncate">{selected ? selected.displayName : "No account"}</span>
        <Chevron />
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Claude accounts"
          data-testid="account-menu"
          data-check-frame="Account menu"
          data-check-layer=""
          onKeyDown={onMenuKey}
          className={`absolute right-0 z-40 w-[20rem] rounded-md border border-line bg-surface-raised p-1 shadow-3 ${up ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}
        >
          {enabled.length === 0 ? (
            <p className="m-0 px-2.5 py-2 font-ui text-ui-sm text-muted">
              No account is turned on.
            </p>
          ) : (
            enabled.map((a) => {
              const s = accountState(checks[a.id]);
              const on = a.id === selected?.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  data-testid="account-option"
                  onClick={() => {
                    onSelect(a.id);
                    close();
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left font-ui text-ui outline-none transition-colors duration-120 ease-out-strong focus-visible:bg-accent-wash hover:bg-accent-wash ${on ? "text-accent" : "text-text"}`}
                >
                  <CueLight state={s.cue} decorative />
                  <span className="min-w-0 flex-1 truncate">{a.displayName}</span>
                  {a.id === defaultId ? (
                    <span className="shrink-0 font-ui text-micro font-semibold uppercase tracking-[0.06em] text-muted">
                      Default
                    </span>
                  ) : null}
                  <span className="w-[5.5rem] shrink-0 text-right font-ui text-ui-sm text-muted">
                    {s.label}
                  </span>
                </button>
              );
            })
          )}
          <div aria-hidden className="mx-1 my-1 h-px bg-line-soft" />
          <button
            type="button"
            role="menuitem"
            data-testid="account-manage"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
            className="flex w-full items-center rounded-sm px-2.5 py-2 text-left font-ui text-ui text-text outline-none transition-colors duration-120 ease-out-strong hover:bg-accent-wash focus-visible:bg-accent-wash"
          >
            Manage accounts…
          </button>
        </div>
      ) : null}
    </div>
  );
}

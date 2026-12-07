import type { StatusResponse } from "@ce/contracts";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { DotDetailToggle } from "../../burrow/dots/DotDetailToggle";
import { Button } from "../../components/Button";
import { CueLight } from "../../components/CueLight";
import { type ClaudeStatus, describeClaudeStatus } from "../../lib/status";
import { MotionToggle } from "../../theme/MotionToggle";
import { ThemeToggle } from "../../theme/ThemeToggle";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { AccountsSection } from "./accounts/AccountsSection";
import { moveSection, SETTINGS_SECTIONS, type SettingsSection } from "./settings-nav";

/** DESIGN.md 4: the screen enters on the ui token (240 ms), a section on quick (180 ms); both ease-out-strong. */
const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

export interface SettingsProps {
  /** Esc or the Back control: return to the screen Settings was opened from. */
  onBack: () => void;
  /** Name of that screen, for the Back control ("Studio", "World"). */
  returnTo?: string;
  /** Section shown when the screen opens. */
  defaultSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  /** App version (window.ce.version in the app). */
  version: string;
  /** Claude Code detection (window.ce.getStatus in the app). Called when About opens. */
  loadStatus: () => Promise<StatusResponse>;
  id?: string;
}

/**
 * Settings (M10 decision 1): a full screen in the main window. Section list on the left, the section on the right;
 * the two stack below the md breakpoint. Esc returns to the previous screen unless a control inside already handled it.
 */
export function Settings({
  onBack,
  returnTo = "Studio",
  defaultSection = "general",
  onSectionChange,
  version,
  loadStatus,
  id,
}: SettingsProps) {
  const reduced = useMotionReduced();
  const [section, setSection] = useState<SettingsSection>(defaultSection);
  const content = useRef<HTMLDivElement>(null);
  const tabs = useRef(new Map<SettingsSection, HTMLButtonElement>());
  const uid = useId();
  const headingId = `${uid}-heading`;
  const panelId = `${uid}-panel`;

  // On open, focus lands on the section's first control, or its heading when it has none (DOM focus only).
  useEffect(() => {
    const root = content.current;
    if (!root) return;
    // Selector lists match in document order, so ask for the checked option before any control.
    const target =
      root.querySelector<HTMLElement>("input:checked") ??
      root.querySelector<HTMLElement>("input, button, select, textarea, a[href]") ??
      root.querySelector<HTMLElement>("h2");
    target?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  function select(next: SettingsSection) {
    setSection(next);
    onSectionChange?.(next);
  }

  function onListKey(e: React.KeyboardEvent) {
    const next = moveSection(section, e.key);
    if (next === null) return;
    e.preventDefault();
    select(next);
    tabs.current.get(next)?.focus();
  }

  const label = SETTINGS_SECTIONS.find((s) => s.id === section)?.label ?? "General";

  return (
    <motion.main
      id={id}
      data-testid="settings-panel"
      aria-labelledby={`${uid}-title`}
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduced ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT_STRONG }}
      className="mx-auto w-full max-w-[960px] px-[22px] pt-6 pb-16 text-text"
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-6">
        <Button
          variant="ghost"
          size="sm"
          data-testid="settings-back"
          aria-keyshortcuts="Escape"
          onClick={onBack}
          leadingIcon={<BackIcon />}
          trailingIcon={
            <kbd
              aria-hidden
              className="rounded-xs border border-line bg-surface px-1 py-[2px] font-ui text-micro font-semibold text-muted"
            >
              Esc
            </kbd>
          }
        >
          Back to {returnTo}
        </Button>
        <h1 id={`${uid}-title`} className="m-0 font-text text-heading font-medium text-text">
          Settings
        </h1>
      </header>

      <div className="grid gap-6 md:grid-cols-[12.5rem_minmax(0,1fr)] md:gap-10">
        <nav aria-label="Settings sections" className="md:sticky md:top-[76px] md:self-start">
          <ul
            onKeyDown={onListKey}
            className="m-0 flex list-none flex-wrap gap-1 p-0 md:flex-col md:gap-0.5"
          >
            {SETTINGS_SECTIONS.map((s) => {
              const current = s.id === section;
              return (
                <li key={s.id}>
                  <button
                    ref={(el) => {
                      if (el) tabs.current.set(s.id, el);
                      else tabs.current.delete(s.id);
                    }}
                    type="button"
                    data-testid={`settings-section-${s.id}`}
                    aria-current={current ? "page" : undefined}
                    aria-controls={panelId}
                    onClick={() => select(s.id)}
                    className={`relative flex h-8 w-full items-center rounded-md px-3 text-left text-ui font-medium transition-[background-color,color,transform] duration-120 ease-out-strong active:scale-[.97] before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-0.5 before:rounded-full before:transition-opacity before:duration-120 before:content-[''] ${
                      current
                        ? "bg-surface text-text shadow-1 before:bg-thread before:opacity-100"
                        : "text-muted before:opacity-0 hover:bg-surface/60 hover:text-text"
                    }`}
                  >
                    {s.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div ref={content} id={panelId}>
          <motion.section
            key={section}
            aria-labelledby={headingId}
            data-testid={`settings-content-${section}`}
            initial={reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={reduced ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT_STRONG }}
          >
            <h2
              id={headingId}
              tabIndex={-1}
              className="m-0 font-text text-heading font-medium text-text focus:outline-none"
            >
              {label}
            </h2>
            {section === "general" && <General />}
            {section === "accounts" && <Accounts headingId={headingId} />}
            {section === "roles" && (
              <Later
                testId="settings-roles"
                lede="Which provider runs each Dot role: Claude or Codex."
                detail="Each Dot role will run on the provider you pick here. Claude stays the default."
              />
            )}
            {section === "media" && (
              <Later
                testId="settings-media"
                lede="Optional AI audio for your games, with your own key."
                detail="Music and sound from an audio provider you choose. It stays off until you add your own key."
              />
            )}
            {section === "about" && <About version={version} loadStatus={loadStatus} />}
          </motion.section>
        </div>
      </div>
    </motion.main>
  );
}

function BackIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none">
      <path
        d="M9.5 3.5 5 8l4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Lede({ children }: { children: ReactNode }) {
  return <p className="m-0 mt-1.5 max-w-[56ch] font-text text-read text-muted">{children}</p>;
}

/** A group of setting rows on one surface, rows split by a soft rule. */
function Rows({ children }: { children: ReactNode }) {
  return (
    <div className="mt-5 divide-y divide-line-soft rounded-lg border border-line-soft bg-surface shadow-1">
      {children}
    </div>
  );
}

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3 px-5 py-4">
      <div className="min-w-[12rem] flex-1">
        <h3 className="m-0 text-ui font-medium text-text">{title}</h3>
        {hint && <p className="m-0 mt-1 text-ui-sm text-muted">{hint}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end text-right">{children}</div>
    </div>
  );
}

function General() {
  return (
    <div data-testid="settings-general">
      <Lede>How the studio looks and moves on this computer.</Lede>
      <Rows>
        <Row title="Appearance" hint="System follows your operating system.">
          <ThemeToggle />
        </Row>
        <Row title="Motion">
          <MotionToggle />
        </Row>
        <Row title="Dots" hint="How fine the particles that make up each Dot are.">
          <DotDetailToggle />
        </Row>
      </Rows>
    </div>
  );
}

function Accounts({ headingId }: { headingId: string }) {
  return (
    <>
      <Lede>The Claude accounts your Dots run on.</Lede>
      <section data-testid="settings-accounts" aria-label="Accounts" className="mt-5">
        <AccountsSection headingId={headingId} />
      </section>
    </>
  );
}

function Later({ testId, lede, detail }: { testId: string; lede: string; detail: string }) {
  return (
    <div data-testid={testId}>
      <Lede>{lede}</Lede>
      <div className="mt-5 max-w-[60ch] rounded-lg border border-line-soft border-dashed px-5 py-4">
        <p className="m-0 inline-flex items-center gap-2 text-ui-sm font-medium text-muted">
          <CueLight state="off" decorative />
          Coming with the new Studio
        </p>
        <p className="m-0 mt-2 text-ui-sm text-muted">{detail}</p>
        <p className="m-0 mt-2 text-ui-sm text-muted">There is nothing to set here yet.</p>
      </div>
    </div>
  );
}

function About({
  version,
  loadStatus,
}: {
  version: string;
  loadStatus: () => Promise<StatusResponse>;
}) {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadStatus()
      .then((s) => {
        if (!cancelled) setClaude(describeClaudeStatus(s));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [loadStatus]);

  const label = failed
    ? "Claude Code status unavailable"
    : (claude?.label ?? "Checking Claude Code…");
  const cue = failed || claude?.available === false ? "error" : claude ? "clear" : "standby";

  return (
    <div data-testid="settings-about">
      <Lede>Character Engine, an AI game studio on your desktop.</Lede>
      <Rows>
        <Row title="Version">
          <span data-testid="settings-version" className="text-ui text-text">
            {version}
          </span>
        </Row>
        <Row title="Claude Code" hint="Found on this computer when the app starts.">
          <span className="inline-flex items-center gap-2 text-ui text-text">
            <CueLight state={cue} decorative />
            <span data-testid="settings-claude-status" aria-live="polite">
              {label}
            </span>
          </span>
        </Row>
      </Rows>
    </div>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../components/Button";
import { MotionToggle } from "../theme/MotionToggle";
import { ThemeToggle } from "../theme/ThemeToggle";

function GearIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Settings popover (DESIGN.md 2.2): the System / Light / Dark control. Ctrl/Cmd+, toggles it; Esc closes. */
export function SettingsPopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);

  // Focus moves into the panel on open (first control) and back to the trigger on close, however it closed.
  useEffect(() => {
    if (open) {
      panel.current?.querySelector<HTMLElement>("input:checked, input, button")?.focus();
    } else if (wasOpen.current) {
      trigger.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  return (
    <div ref={root} className="relative">
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        data-testid="settings-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        leadingIcon={<GearIcon />}
        onClick={() => setOpen((o) => !o)}
      >
        Settings
      </Button>
      {open && (
        <section
          ref={panel}
          id={panelId}
          aria-label="Settings"
          data-testid="settings-panel"
          className="absolute top-full right-0 z-40 mt-2 w-72 origin-top-right rounded-lg border border-line-soft bg-surface-raised p-4 shadow-2"
        >
          <h2 className="m-0 mb-2.5 font-text text-read font-medium text-text">Appearance</h2>
          <ThemeToggle />
          <p className="m-0 mt-2.5 text-ui-sm text-muted">System follows your operating system.</p>
          <h2 className="m-0 mt-4 mb-2.5 font-text text-read font-medium text-text">Motion</h2>
          <MotionToggle />
        </section>
      )}
    </div>
  );
}

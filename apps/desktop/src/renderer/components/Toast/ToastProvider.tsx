import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Toast, type ToastVariant } from "./Toast";
import { useMotionReduced } from "./use-motion-reduced";

export type ToastPlacement = "bottom-center" | "top-right";

export interface ToastOptions {
  variant?: ToastVariant;
  message: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  /** ms before it dismisses itself; 0 keeps it until dismissed. Defaults by variant. */
  duration?: number;
}

export interface ToastApi {
  show: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
}

interface Item extends ToastOptions {
  id: string;
}

const ToastContext = createContext<ToastApi | null>(null);

const MAX_VISIBLE = 3;
/** DESIGN.md 4: toast 400 ms `ease`, in and out on the same edge. Reduced motion: a 200 ms cross-fade. */
const EASE = [0.25, 0.1, 0.25, 1] as const;

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

/**
 * Owns the toast queue and the viewport: bottom-centre in the shell, top-right in play (near the notebook).
 * Only transform and opacity animate. At most three show at once; the oldest makes room.
 */
export function ToastProvider({
  children,
  placement = "bottom-center",
}: {
  children: ReactNode;
  placement?: ToastPlacement;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const counter = useRef(0);
  const reduced = useMotionReduced();

  const dismiss = useCallback((id: string) => {
    setItems((list) => list.filter((i) => i.id !== id));
  }, []);

  const show = useCallback((options: ToastOptions) => {
    counter.current += 1;
    const id = `toast-${counter.current}`;
    setItems((list) => [...list, { ...options, id }].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  const top = placement === "top-right";
  const offset = top ? { x: 24 } : { y: 16 };
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, ...offset };
  const shown = reduced ? { opacity: 1 } : { opacity: 1, x: 0, y: 0 };
  const transition = { duration: reduced ? 0.2 : 0.4, ease: EASE };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section
        aria-label="Notifications"
        data-placement={placement}
        className={`pointer-events-none fixed z-50 flex gap-2 ${top ? "top-5 right-5 flex-col items-end" : "inset-x-0 bottom-5 flex-col-reverse items-center"}`}
      >
        <AnimatePresence initial={false}>
          {items.map((item) => (
            <motion.div
              key={item.id}
              layout={reduced ? false : "position"}
              initial={hidden}
              animate={shown}
              exit={hidden}
              transition={transition}
              className="flex justify-center will-change-[transform,opacity]"
            >
              <Toast
                variant={item.variant}
                actionLabel={item.actionLabel}
                onAction={item.onAction}
                duration={item.duration}
                onDismiss={() => dismiss(item.id)}
              >
                {item.message}
              </Toast>
            </motion.div>
          ))}
        </AnimatePresence>
      </section>
    </ToastContext.Provider>
  );
}

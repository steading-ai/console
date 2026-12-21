import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { CircleCheck, CircleX, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { cn } from "./cn";
import { createToaster, type Toast, type ToastInput, type ToastType, type Toaster } from "./toastQueue";

export type { ToastInput, ToastType } from "./toastQueue";

// Each type's background, border and icon, from the theme's status pairs:
// text on every background is well over 4.5:1, and every icon over 3:1
// (WCAG AA). Warn takes the amber pair (`live`), the one that reads as a
// warning.
const looks: Record<ToastType, { icon: LucideIcon; box: string; mark: string }> = {
  info: { icon: Info, box: "bg-accent-soft border-accent/40", mark: "text-accent" },
  warn: { icon: TriangleAlert, box: "bg-live-soft border-live/40", mark: "text-live" },
  error: { icon: CircleX, box: "bg-bad-soft border-bad/40", mark: "text-bad" },
  success: { icon: CircleCheck, box: "bg-ok-soft border-ok/40", mark: "text-ok" },
};

const ToasterContext = createContext<Toaster | undefined>(undefined);

// `toast({ type, message, duration? })` shows a toast and returns its id.
// Stable across renders, so it can sit in a callback's dependencies.
export function useToast(): (input: ToastInput) => number {
  const toaster = useContext(ToasterContext);
  if (!toaster) throw new Error("useToast must be used within ToastProvider");
  return toaster.show;
}

// Mounted once, in AppShell. Renders the stack: bottom-right on desktop,
// across the bottom on a phone, newest at the bottom, above every sheet and
// popover. It never takes focus; its X buttons can be tabbed to.
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toaster] = useState(createToaster);
  useEffect(() => () => toaster.stop(), [toaster]);
  const toasts = useSyncExternalStore(toaster.subscribe, toaster.toasts);

  return (
    <ToasterContext.Provider value={toaster}>
      {children}
      {/* The one live region. Info and success are read when the reader is
          free; warn and error carry role="alert", which interrupts. */}
      <div
        aria-live="polite"
        data-testid="toasts"
        className="pointer-events-none fixed inset-x-2 bottom-2 z-[60] flex flex-col gap-2 md:inset-x-auto md:right-4 md:bottom-4 md:w-80"
      >
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} toaster={toaster} />
        ))}
      </div>
    </ToasterContext.Provider>
  );
}

function ToastItem({ toast, toaster }: { toast: Toast; toaster: Toaster }) {
  const { icon: Icon, box, mark } = looks[toast.type];
  // Hover and focus each hold the clock; it runs again only when both have
  // left.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  useEffect(() => {
    if (held) toaster.pause(toast.id);
    else toaster.resume(toast.id);
  }, [held, toaster, toast.id]);

  return (
    <div
      role={toast.type === "warn" || toast.type === "error" ? "alert" : "status"}
      data-testid="toast"
      data-type={toast.type}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
      className={cn(
        "pointer-events-auto flex items-start gap-2 rounded-md border py-2 pr-1.5 pl-3 text-text shadow-xl",
        "transition-[opacity,translate] duration-150 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none",
        box,
      )}
    >
      <Icon aria-hidden className={cn("mt-px size-4 shrink-0", mark)} />
      <p className="min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]">{toast.message}</p>
      <button
        type="button"
        onClick={() => toaster.dismiss(toast.id)}
        aria-label="Dismiss notification"
        className="-my-0.5 shrink-0 rounded-sm p-1 text-text/70 hover:bg-black/20 hover:text-text focus-visible:outline-2 focus-visible:outline-text"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

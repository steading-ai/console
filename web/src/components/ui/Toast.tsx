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

// How long a toast takes to fade in, and to fade out once it has gone.
const FADE_MS = 150;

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
  const shown = useLeaving(toasts);

  return (
    <ToasterContext.Provider value={toaster}>
      {children}
      {/* The one live region. Info and success are read when the reader is
          free; warn and error carry role="alert", which interrupts. */}
      <div
        aria-live="polite"
        data-testid="toasts"
        className="pointer-events-none fixed inset-x-2 bottom-2 z-[60] flex flex-col md:inset-x-auto md:right-4 md:bottom-4 md:w-80"
      >
        {shown.map(({ toast, leaving }) => (
          <ToastItem key={toast.id} toast={toast} leaving={leaving} toaster={toaster} />
        ))}
      </div>
    </ToasterContext.Provider>
  );
}

// The queue's toasts, plus those that just left it, kept for FADE_MS so they
// can fade out rather than vanish. The queue knows nothing of this: a toast
// is gone from it the moment it is dismissed or expires. Worked out during
// render, so the toast's element stays mounted and its opacity can
// transition; an effect would come a commit too late and mount a new one.
// Ids only grow and the queue is oldest first, so sorting by id puts a
// leaving toast back where it was.
function useLeaving(toasts: readonly Toast[]): { toast: Toast; leaving: boolean }[] {
  const [prev, setPrev] = useState(toasts);
  const [leaving, setLeaving] = useState<readonly { toast: Toast; until: number }[]>([]);
  if (toasts !== prev) {
    setPrev(toasts);
    const until = Date.now() + FADE_MS;
    const gone = prev.filter((p) => !toasts.some((t) => t.id === p.id));
    if (gone.length > 0) setLeaving((l) => [...l, ...gone.map((toast) => ({ toast, until }))]);
  }
  useEffect(() => {
    if (leaving.length === 0) return;
    const next = Math.min(...leaving.map((l) => l.until));
    const timer = setTimeout(() => setLeaving((l) => l.filter((x) => x.until > Date.now())), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [leaving]);
  return [...toasts.map((toast) => ({ toast, leaving: false })), ...leaving.map(({ toast }) => ({ toast, leaving: true }))].sort(
    (a, b) => a.toast.id - b.toast.id,
  );
}

function ToastItem({ toast, leaving, toaster }: { toast: Toast; leaving: boolean; toaster: Toaster }) {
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

  // The row collapses as the toast fades, so the ones above glide down into
  // its place instead of dropping when it goes. The gap between toasts is
  // padding inside the row, so it collapses with it. Clipped only while
  // leaving: otherwise the clip would cut off the toast's shadow.
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows] duration-150 ease-out motion-reduce:transition-none",
        leaving ? "grid-rows-[0fr]" : "grid-rows-[1fr]",
      )}
    >
      <div className={cn("min-h-0", leaving && "overflow-hidden")}>
        <div className="pt-2">
          <div
            role={toast.type === "warn" || toast.type === "error" ? "alert" : "status"}
            data-testid="toast"
            data-type={toast.type}
            data-leaving={leaving || undefined}
            aria-hidden={leaving || undefined}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
            }}
            className={cn(
              "flex items-start gap-2 rounded-md border py-2 pr-1.5 pl-3 text-text shadow-xl",
              "transition-[opacity,translate] duration-150 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none",
              leaving ? "pointer-events-none opacity-0" : "pointer-events-auto",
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
        </div>
      </div>
    </div>
  );
}

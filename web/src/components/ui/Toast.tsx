import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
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
// popover. It never takes focus when a toast arrives; its X buttons can be
// tabbed to, and a toast that goes while holding focus hands it on.
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toaster] = useState(createToaster);
  // start as well as stop: a Fast Refresh runs the cleanup and then the
  // effect again on the same toaster, which would otherwise be left with no
  // timer.
  useEffect(() => {
    toaster.start();
    return toaster.stop;
  }, [toaster]);
  const toasts = useSyncExternalStore(toaster.subscribe, toaster.toasts);
  const shown = useLeaving(toasts);
  // Where focus was before it entered the stack, to give it back when the
  // toast that holds it goes and no other toast can take it.
  const returnFocus = useRef<HTMLElement | null>(null);

  return (
    <ToasterContext.Provider value={toaster}>
      {children}
      {/* The one live region. Info and success are read when the reader is
          free; warn and error carry role="alert", which interrupts. */}
      <div
        aria-live="polite"
        data-testid="toasts"
        onFocus={(e) => {
          // A refocused window says nothing (relatedTarget null): keep what
          // was recorded.
          if (e.relatedTarget instanceof HTMLElement && !e.currentTarget.contains(e.relatedTarget)) returnFocus.current = e.relatedTarget;
        }}
        // Focus that leaves the stack within the window forgets where it came
        // from, so a later visit never sends it back there. Checked once the
        // blur has settled: leaving for another window keeps it.
        onBlur={(e) => {
          const stack = e.currentTarget;
          if (stack.contains(e.relatedTarget)) return;
          setTimeout(() => {
            if (document.hasFocus() && !stack.contains(document.activeElement)) returnFocus.current = null;
          });
        }}
        className="pointer-events-none fixed inset-x-2 bottom-2 z-[60] flex flex-col md:inset-x-auto md:right-4 md:bottom-4 md:w-80"
      >
        {shown.map(({ toast, leaving }) => (
          <ToastItem key={toast.id} toast={toast} leaving={leaving} toaster={toaster} returnFocus={returnFocus} />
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

function ToastItem({
  toast,
  leaving,
  toaster,
  returnFocus,
}: {
  toast: Toast;
  leaving: boolean;
  toaster: Toaster;
  returnFocus: React.RefObject<HTMLElement | null>;
}) {
  // Hover and focus each hold the clock; it runs again only when both have
  // left.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  useEffect(() => {
    if (held) toaster.pause(toast.id);
    else toaster.resume(toast.id);
  }, [held, toaster, toast.id]);

  // A leaving toast is inert: out of the tab order and the accessibility
  // tree, and its X can't be pressed twice. If it holds focus that came from
  // the keyboard (:focus-visible), focus moves first, since inert would drop
  // it on <body>: to the next toast's X, or the one before, or with no toast
  // left back to where it was before the stack. Focus a click or a tap put
  // there is let go instead: refocusing a text field would bring a phone's
  // keyboard back up. Set here
  // rather than as a prop so the focus moves before the toast goes inert.
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!leaving || !el) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) {
      const xs = [...(el.parentElement?.querySelectorAll<HTMLElement>("[data-toast-dismiss]") ?? [])].filter((b) => !el.contains(b) && !b.closest("[inert]"));
      const after = (b: HTMLElement) => (el.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      const back = returnFocus.current?.isConnected ? returnFocus.current : undefined;
      const target = active.matches(":focus-visible") ? (xs.find(after) ?? xs.findLast((b) => !after(b)) ?? back) : undefined;
      if (target) target.focus();
      else active.blur();
    }
    el.inert = true;
  }, [leaving, returnFocus]);

  // The row collapses as the toast fades, so the ones above glide down into
  // its place instead of dropping when it goes. The gap between toasts is
  // padding inside the row, so it collapses with it. Clipped only while
  // leaving: otherwise the clip would cut off the toast's shadow.
  return (
    <div
      ref={row}
      className={cn(
        "grid transition-[grid-template-rows] duration-150 ease-out motion-reduce:transition-none",
        leaving ? "grid-rows-[0fr]" : "grid-rows-[1fr]",
      )}
    >
      <div className={cn("min-h-0", leaving && "overflow-hidden")}>
        <div className="pt-2">
          <ToastCard
            type={toast.type}
            message={toast.message}
            leaving={leaving}
            onDismiss={() => toaster.dismiss(toast.id)}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
            }}
          />
        </div>
      </div>
    </div>
  );
}

// One toast as drawn, with no clock or queue: its type sets the background,
// border and icon. A leaving toast carries its own test id, so a spec that
// looks for a toast never finds one that is fading out.
export function ToastCard({
  type,
  message,
  leaving = false,
  onDismiss,
  ...handlers
}: {
  type: ToastType;
  message: string;
  leaving?: boolean;
  onDismiss: () => void;
} & Pick<React.HTMLAttributes<HTMLDivElement>, "onPointerEnter" | "onPointerLeave" | "onFocus" | "onBlur">) {
  const { icon: Icon, box, mark } = looks[type];
  return (
    <div
      {...handlers}
      role={type === "warn" || type === "error" ? "alert" : "status"}
      data-testid={leaving ? "toast-leaving" : "toast"}
      data-type={type}
      className={cn(
        "flex items-start gap-2 rounded-md border py-2 pr-1.5 pl-3 text-text shadow-xl",
        "transition-[opacity,translate] duration-150 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none",
        leaving ? "pointer-events-none opacity-0" : "pointer-events-auto",
        box,
      )}
    >
      <Icon aria-hidden className={cn("mt-px size-4 shrink-0", mark)} />
      {/* A long message scrolls inside the toast rather than pushing the
          stack, and the X of the toast above it, off the screen: at most
          10rem, or a fifth of a short screen (svh: with a phone's toolbars
          showing), so three always fit. */}
      <p className="max-h-[min(10rem,20svh)] min-w-0 flex-1 overflow-y-auto text-[13px] leading-5 [overflow-wrap:anywhere]">{message}</p>
      <button
        type="button"
        data-toast-dismiss
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="-my-0.5 shrink-0 rounded-sm p-1 text-text/70 hover:bg-white/10 hover:text-text focus-visible:outline-2 focus-visible:outline-text"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

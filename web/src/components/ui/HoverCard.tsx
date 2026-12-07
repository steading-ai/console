import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// A card that opens under whatever it wraps, on hover or keyboard focus,
// after a short pause so sweeping the mouse across a row does not flicker.
// It is rendered on a portal at a fixed position so no scroll container or
// table cell can clip it, and it flips above the anchor when the viewport
// below is too short.
//
// closeDelay keeps it open briefly after the pointer leaves the anchor, so
// the pointer can cross into a card that holds something to click. A change
// in closeKey closes it at once: a canvas that pans or zooms passes a value
// that changes when it moves, so a card never floats where its anchor was.
//
// While `suppressed` is true it neither opens nor stays open: a canvas whose
// cards are gliding to new places passes it, because a browser updates hover
// as a card slides under a resting pointer, firing mouseenter on whatever
// arrives there; without it, a popover would open on a card the user never
// pointed at.
export function HoverCard({
  children,
  card,
  delay = 120,
  closeDelay = 0,
  closeKey,
  suppressed = false,
  className,
}: {
  children: ReactNode;
  card: ReactNode;
  delay?: number;
  closeDelay?: number;
  closeKey?: unknown;
  suppressed?: boolean;
  className?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean }>({ left: 0, top: 0, above: false });

  const show = () => {
    window.clearTimeout(timer.current);
    if (suppressed) return;
    timer.current = window.setTimeout(() => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const above = window.innerHeight - r.bottom < 300 && r.top > 300;
      setPos({ left: Math.min(Math.max(8, r.left), window.innerWidth - 392), top: above ? r.top - 6 : r.bottom + 6, above });
      setOpen(true);
    }, delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    if (closeDelay > 0) timer.current = window.setTimeout(() => setOpen(false), closeDelay);
    else setOpen(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, [closeKey]);
  useEffect(() => {
    if (!suppressed) return;
    window.clearTimeout(timer.current);
    setOpen(false);
  }, [suppressed]);

  return (
    <span ref={anchor} className={className} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {open &&
        createPortal(
          <div
            role="tooltip"
            className="fixed z-50 w-96 rounded-md border border-border-strong bg-surface p-3 text-xs shadow-xl"
            style={{ left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined }}
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={hide}
          >
            {card}
          </div>,
          document.body,
        )}
    </span>
  );
}

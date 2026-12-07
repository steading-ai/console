import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Where the pointer rested when the last close signal came (see closeKey
// below), and where it really is, from actual pointer movement. Shared by
// every HoverCard on the page: there is one pointer.
type Spot = { x: number; y: number };
let pointer: Spot | undefined;
let restSpot: Spot | undefined;
// A hand on a mouse twitches; moving less than this from the resting spot
// is still resting.
const REST_TOLERANCE = 4;
const nearRest = (e: { clientX: number; clientY: number }) =>
  !!restSpot && Math.hypot(e.clientX - restSpot.x, e.clientY - restSpot.y) <= REST_TOLERANCE;
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointermove",
    (e) => {
      pointer = { x: e.clientX, y: e.clientY };
      if (restSpot && !nearRest(e)) restSpot = undefined;
    },
    { capture: true, passive: true },
  );
}

// A card that opens under whatever it wraps, on hover or keyboard focus,
// after a short pause so sweeping the mouse across a row does not flicker.
// It is rendered on a portal at a fixed position so no scroll container or
// table cell can clip it, and it flips above the anchor when the viewport
// below is too short.
//
// closeDelay keeps it open briefly after the pointer leaves the anchor, so
// the pointer can cross into a card that holds something to click. A change
// in closeKey closes it at once: a canvas passes a value that changes
// whenever its cards may move under the pointer (a pan, a click, a new
// layout), so a card never floats where its anchor was.
//
// A popover closed that way doesn't come back on its own. When cards move
// under a resting pointer, a browser updates hover and fires mouseenter on
// whatever arrives there, though the user pointed at nothing; it does the
// same when a hand twitches. So a close notes where the pointer rests, and
// an enter within a few pixels of that spot doesn't open the card: it is
// latched shut until the pointer really leaves it and comes back. Real
// movement away from the spot forgets it, so pointing at another card
// works at once. Keyboard focus is always deliberate and always opens.
export function HoverCard({
  children,
  card,
  delay = 120,
  closeDelay = 0,
  closeKey,
  className,
}: {
  children: ReactNode;
  card: ReactNode;
  delay?: number;
  closeDelay?: number;
  closeKey?: unknown;
  className?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean }>({ left: 0, top: 0, above: false });

  // Entered at the resting spot after a close: shut until a real leave.
  const latched = useRef(false);

  const show = () => {
    window.clearTimeout(timer.current);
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
  const enter = (e: MouseEvent) => {
    if (nearRest(e)) {
      latched.current = true;
      return;
    }
    if (latched.current) return;
    show();
  };
  const leave = (e: MouseEvent) => {
    // A card moving out from under a resting pointer isn't the user leaving.
    if (!nearRest(e)) latched.current = false;
    hide();
  };
  const closeKeyRef = useRef(closeKey);
  useEffect(() => {
    if (Object.is(closeKeyRef.current, closeKey)) return;
    closeKeyRef.current = closeKey;
    window.clearTimeout(timer.current);
    setOpen(false);
    restSpot = pointer;
  }, [closeKey]);

  return (
    <span ref={anchor} className={className} onMouseEnter={enter} onMouseLeave={leave} onFocus={show} onBlur={hide}>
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

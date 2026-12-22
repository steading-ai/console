import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Where the pointer rested when the last close signal came (noteRest), and
// where it really is, from actual pointer movement and presses. Shared by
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
  const track = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (restSpot && !nearRest(e)) restSpot = undefined;
  };
  // pointerdown too: a touch tap moves no pointer before it lands.
  window.addEventListener("pointermove", track, { capture: true, passive: true });
  window.addEventListener("pointerdown", track, { capture: true, passive: true });
  // Leaving the window is really leaving: coming back, even at the same
  // point, is a deliberate return, so the resting spot is forgotten.
  document.addEventListener("pointerout", (e) => {
    // Not touch: a touch tap also ends in a pointerout with no related
    // target, which would forget the position the tap just recorded. A
    // mouse or a hovering pen leaving the window is really leaving.
    if (e.relatedTarget === null && e.pointerType !== "touch") {
      restSpot = undefined;
      pointer = undefined;
    }
  });
}

// Notes where the pointer rests now: until it really moves away, an enter
// near this spot opens no popover. A canvas calls it, at once and before it
// moves anything, whenever its cards may move under the pointer (a pan, a
// click, a new layout), so it holds however many cards are replaced.
export function noteRest(): void {
  restSpot = pointer;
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
// same when a hand twitches. So the canvas notes where the pointer rests
// (noteRest), and an enter within a few pixels of that spot opens nothing.
// Moving inside the card fires no new enter, so it stays shut; leaving and
// coming back is an enter away from the spot, so it opens. Real movement
// away from the spot forgets it, so pointing at another card works at
// once. Keyboard focus is always deliberate and always opens.
//
// While `moving` is true (the canvas's cards or camera are in motion) a
// popover never opens: it would be placed where its anchor is mid-move
// and left behind. A deliberate hover during the motion isn't lost: its
// open waits, and happens as soon as `moving` turns false, at the
// anchor's resting place, if the pointer is still on it.
//
// While `disabled` is true it never opens, on hover or keyboard focus, and
// turning it on closes an open one at once: for an anchor whose content is
// already shown in full elsewhere (the focused node's card, console#75).
//
// With `keepPinch`, a pinch (a wheel with ctrlKey) over the open popover
// doesn't zoom the page: for a popover floating over a canvas that zooms on
// a pinch itself (console#119).
//
// With `closeOnScroll`, a scroll anywhere but inside the popover closes it:
// it is placed once, at a fixed position, so an anchor in a scrolling list
// (the side panel's reference links, console#143) would leave it behind.
//
// Escape closes an open popover, however it opened, and the Escape goes
// no further: with a popover open, Escape dismisses it and nothing behind
// it (WCAG 1.4.13). Like a close signal, it stays shut until the pointer
// leaves and comes back, or focus does. Two Escapes it leaves alone: one
// that ends an IME composition, and one for an open control elsewhere with
// focus in it that handles Escape itself, which closes that control first:
// an expanded combobox (the project switcher, a facet's dropdown), or
// anything marked data-escape-first (an open nav flyout). A disclosure
// toggle (a section's fold) is expanded too, but has no Escape of its own:
// Escape closes the popover with focus on one.
// Controls that handle Escape themselves while open (above).
const ESCAPE_FIRST = '[role="combobox"][aria-expanded="true"], [data-escape-first]';

export function HoverCard({
  children,
  card,
  delay = 120,
  closeDelay = 0,
  closeKey,
  moving = false,
  disabled = false,
  keepPinch = false,
  closeOnScroll = false,
  className,
}: {
  children: ReactNode;
  card: ReactNode;
  delay?: number;
  closeDelay?: number;
  closeKey?: unknown;
  moving?: boolean;
  disabled?: boolean;
  keepPinch?: boolean;
  closeOnScroll?: boolean;
  className?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean }>({ left: 0, top: 0, above: false });

  // `moving` as of now, for the open timer, which reads it when it fires.
  const movingRef = useRef(moving);
  movingRef.current = moving;
  // `disabled` as of now, for the same timer.
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  // The pointer is on the anchor by the user's doing (an enter away from
  // the resting spot, or keyboard focus), and an open is due.
  const wanted = useRef(false);
  // The open delay passed while things were moving: open when they stop.
  const deferred = useRef(false);

  // Whether the user is on the anchor at this moment: the pointer inside
  // it, or keyboard focus in it. Checked whenever an open is about to
  // happen, because a browser reports hover late when the anchor itself
  // moves: it may have glided away from a still pointer without a
  // mouseleave yet. With no pointer position known, trust the enter.
  const stillOn = () => {
    const a = anchor.current;
    if (!a) return false;
    if (a.contains(document.activeElement)) return true;
    if (!pointer) return true;
    const r = a.getBoundingClientRect();
    return pointer.x >= r.left && pointer.x <= r.right && pointer.y >= r.top && pointer.y <= r.bottom;
  };
  const place = () => {
    if (disabledRef.current) return;
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const above = window.innerHeight - r.bottom < 300 && r.top > 300;
    setPos({ left: Math.min(Math.max(8, r.left), window.innerWidth - 392), top: above ? r.top - 6 : r.bottom + 6, above });
    setOpen(true);
  };
  const show = () => {
    if (disabledRef.current) return;
    window.clearTimeout(timer.current);
    wanted.current = true;
    deferred.current = false;
    timer.current = window.setTimeout(() => {
      if (!wanted.current) return;
      if (movingRef.current) deferred.current = true;
      else if (stillOn()) place();
    }, delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    wanted.current = false;
    deferred.current = false;
    if (closeDelay > 0) timer.current = window.setTimeout(() => setOpen(false), closeDelay);
    else setOpen(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // A native listener: React's onWheel is passive and can't prevent.
  useEffect(() => {
    const el = popover.current;
    if (!open || !keepPinch || !el) return;
    const keep = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    el.addEventListener("wheel", keep, { passive: false });
    return () => el.removeEventListener("wheel", keep);
  }, [open, keepPinch]);
  // Closes at once, and drops any open that was due: a close signal, an
  // Escape, a scroll.
  const dismiss = () => {
    window.clearTimeout(timer.current);
    wanted.current = false;
    deferred.current = false;
    setOpen(false);
  };
  // Escape, while open: on the window, in capture, so it is seen wherever
  // focus is (a popover opened by hover leaves it elsewhere), and stopped
  // there, before the page's own Escape handlers.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // An IME composition's Escape: WebKit ends the composition before
      // the keydown, which then carries only keyCode 229.
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      // Focus in an open control elsewhere that handles Escape itself:
      // its Escape closes that first, and the next one this popover
      // (console#143's audits, L6 and M4).
      const active = document.activeElement;
      const own = active && (anchor.current?.contains(active) || popover.current?.contains(active));
      if (!own && active?.closest(ESCAPE_FIRST)) return;
      e.stopPropagation();
      dismiss();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open]);
  // A scroll, while open, with closeOnScroll: scroll events don't bubble,
  // so in capture on the document, which sees every scroller's.
  useEffect(() => {
    if (!open || !closeOnScroll) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popover.current?.contains(e.target)) return;
      dismiss();
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [open, closeOnScroll]);
  const enter = (e: MouseEvent) => {
    if (nearRest(e)) return;
    show();
  };
  // Motion has stopped: an open that came due during it happens now, if
  // the pointer is still on the anchor (or focus is in it). The anchor may
  // have glided away from a still pointer before the browser said so.
  useEffect(() => {
    if (moving || !deferred.current) return;
    deferred.current = false;
    if (wanted.current && stillOn()) place();
  }, [moving]);
  // A close signal (cards about to move): close, and drop any open that was
  // due; the pointer is resting now, as far as this card is concerned.
  const closeKeyRef = useRef(closeKey);
  useEffect(() => {
    if (Object.is(closeKeyRef.current, closeKey)) return;
    closeKeyRef.current = closeKey;
    dismiss();
  }, [closeKey]);
  // Disabled: close at once, and drop any open that was due.
  useEffect(() => {
    if (!disabled) return;
    window.clearTimeout(timer.current);
    wanted.current = false;
    deferred.current = false;
    setOpen(false);
  }, [disabled]);

  return (
    <span ref={anchor} className={className} onMouseEnter={enter} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {open &&
        createPortal(
          <div
            ref={popover}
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

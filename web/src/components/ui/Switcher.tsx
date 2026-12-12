import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/components/ui/cn";

// One choice in a Switcher. `text` is what typing matches, each string on
// its own (a query never matches across two); `current` is the choice
// already in force: listed, dimmed, never selectable.
export interface SwitcherItem {
  key: string;
  label: ReactNode;
  text: readonly string[];
  current?: boolean;
}

// The items one of whose texts holds the query, case ignored, in their
// order. An empty (or blank) query keeps them all.
export function filterItems<T extends { text: readonly string[] }>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? items.filter((i) => i.text.some((t) => t.toLowerCase().includes(q))) : [...items];
}

// The input's width at most (w-56), and how far it reaches left of the
// name (-left-1.5). The list's height at most (max-h-80), its least on a
// screen too short for that, and its gap below the name (mt-1).
const INPUT_WIDTH = 224;
const INPUT_INSET = 6;
const LIST_HEIGHT = 320;
const LIST_MIN_HEIGHT = 96;
const LIST_GAP = 4;

// The next selectable index from `from`, stepping by `step` and wrapping;
// -1 when nothing is selectable.
function step<T extends { current?: boolean }>(items: readonly T[], from: number, by: 1 | -1): number {
  for (let i = 1; i <= items.length; i++) {
    const at = (((from + by * i) % items.length) + items.length) % items.length;
    if (!items[at].current) return at;
  }
  return -1;
}

// A heading-sized name that turns into a type-to-filter combobox when
// clicked (ARIA combobox with a listbox popup). Picking an item calls
// onSelect at once and returns focus to the name, as Escape does; leaving
// it any other way (a click outside, Tab) just closes it.
export function Switcher({
  value,
  items,
  onSelect,
  label,
  placeholder,
  empty = "No match",
  status,
  heading = false,
  onOpenChange,
  className,
}: {
  // What the closed control shows: the current choice.
  value: ReactNode;
  items: readonly SwitcherItem[];
  onSelect: (key: string) => void;
  // Accessible name of the control, e.g. "Switch project".
  label: string;
  placeholder?: string;
  empty?: string;
  // Shown in place of the list while the items aren't there: loading, or an error.
  status?: string;
  // Wrap the name in the page's h1. The input that covers it while open
  // stays outside, so the heading never reads as the typed text.
  heading?: boolean;
  // Told when the switcher opens and closes, e.g. to read its items only
  // while it is open.
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = filterItems(items, query);
  // The highlighted item, by key: the one the arrows or the pointer chose
  // since the last keystroke, if it is still a selectable match, else the
  // first selectable match. Each keystroke forgets the choice.
  const [chosen, setChosen] = useState<string>();
  const kept = shown.findIndex((i) => i.key === chosen && !i.current);
  const active = kept >= 0 ? kept : step(shown, -1, 1);
  const activeId = active >= 0 ? optionId(active) : undefined;
  // Where the input and the list fit on screen, kept 8px clear of its
  // edges. The input lies over the name's first line, as wide as the room
  // to the right allows. The list hangs from the name's left edge, moves
  // left as far as it would run off the right, and is no taller than the
  // room below it (at least a few rows, on a screen too short for that).
  const [fit, setFit] = useState({ shift: 0, inputWidth: INPUT_WIDTH, listHeight: LIST_HEIGHT });
  useLayoutEffect(() => {
    const el = list.current;
    const anchor = el?.parentElement;
    if (!open || !el || !anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const right = window.innerWidth - 8;
      const over = r.left + el.offsetWidth - right;
      setFit({
        shift: over > 0 ? Math.max(0, Math.min(over, r.left - 8)) : 0,
        inputWidth: Math.max(0, Math.min(INPUT_WIDTH, right - (r.left - INPUT_INSET))),
        listHeight: Math.max(LIST_MIN_HEIGHT, Math.min(LIST_HEIGHT, window.innerHeight - 8 - (r.bottom + LIST_GAP))),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  useEffect(() => onOpenChange?.(open), [open, onOpenChange]);
  // The window coming back (from another app, a notification shade) while
  // the switcher is open puts the cursor back in it: the blur that came
  // with leaving kept it open (see onBlur), and a browser that doesn't
  // restore focus would leave it open with nothing able to close it.
  useEffect(() => {
    if (!open) return;
    const back = () => {
      if (document.activeElement !== input.current) input.current?.focus({ preventScroll: true });
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [open]);
  // Focused without scrolling: on a narrow screen the browser would scroll
  // the header row sideways to show the input, and leave it there.
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
  // The highlighted option is scrolled into the list's view, by the list
  // alone: scrollIntoView would also scroll the page's own containers.
  useLayoutEffect(() => {
    const ul = list.current;
    const li = activeId ? ul?.querySelector<HTMLElement>(`#${CSS.escape(activeId)}`) : null;
    if (!ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight;
  }, [activeId]);

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery("");
    setChosen(undefined);
    if (refocus) requestAnimationFrame(() => button.current?.focus());
  };
  const pick = (i: number) => {
    const item = shown[i];
    if (!item || item.current) return;
    close(true);
    onSelect(item.key);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const to = step(shown, active, e.key === "ArrowDown" ? 1 : -1);
      if (to >= 0) setChosen(shown[to].key);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Escape") {
      // Marked as used, so the page's own Escape (closing filter mode) leaves it.
      e.preventDefault();
      close(true);
    }
  };

  const Name = heading ? "h1" : "span";
  // The name always holds its place in the layout; while the switcher is
  // open the input lies over it (outside the heading), so opening moves
  // nothing. Meanwhile the button is hidden from sight and from assistive
  // technology (a screen reader's cursor pressing it would close and reopen
  // the switcher), and the heading reads the name from a visually hidden copy.
  return (
    <div className={cn("relative", className)}>
      <Name className="flex">
        {open && <span className="sr-only">{value}</span>}
        <button
          ref={button}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={false}
          aria-hidden={open || undefined}
          title={label}
          tabIndex={open ? -1 : undefined}
          onClick={() => setOpen(true)}
          className={cn("group -mx-1.5 flex items-center gap-1 rounded-md px-1.5 hover:bg-surface-3", open && "pointer-events-none opacity-0")}
        >
          {value}
          <ChevronDown aria-hidden className="h-4 w-4 text-faint group-hover:text-text" />
        </button>
      </Name>
      {open && (
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          value={query}
          placeholder={placeholder}
          onChange={(e) => {
            setQuery(e.target.value);
            setChosen(undefined);
          }}
          onKeyDown={onKey}
          // The window losing focus (another app, a notification shade)
          // blurs it too; that keeps it open, typed text and all.
          onBlur={() => document.hasFocus() && close(false)}
          style={{ width: fit.inputWidth }}
          className="absolute top-0 -left-1.5 z-10 box-border h-7 rounded-md border border-accent bg-surface px-1.5 py-0 text-lg font-semibold text-text placeholder:font-normal placeholder:text-faint focus:outline-none"
        />
      )}
      {open && (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={label}
          // A press on the list mustn't blur the input before the click lands.
          onMouseDown={(e) => e.preventDefault()}
          style={{ maxHeight: fit.listHeight, transform: fit.shift ? `translateX(-${fit.shift}px)` : undefined }}
          className="absolute top-full left-0 z-50 mt-1 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border border-border-strong bg-surface py-1 text-sm font-normal shadow-xl"
        >
          {status ? (
            <li className="px-3 py-1.5 text-faint">{status}</li>
          ) : shown.length === 0 ? (
            <li className="px-3 py-1.5 text-faint">{empty}</li>
          ) : (
            shown.map((item, i) => (
              <li
                key={item.key}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                aria-disabled={item.current || undefined}
                aria-current={item.current ? "page" : undefined}
                onMouseMove={() => !item.current && setChosen(item.key)}
                onClick={() => pick(i)}
                className={cn(
                  "px-3 py-1.5",
                  item.current ? "cursor-default opacity-50" : "cursor-pointer",
                  i === active && "bg-surface-3",
                )}
              >
                {item.label}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

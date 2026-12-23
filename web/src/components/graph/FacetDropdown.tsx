import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check, Minus, X } from "lucide-react";
import { modeOf, type Facet, type ValueMode } from "@/domain/filter";
import { filterItems } from "@/components/ui/Switcher";
import { cn } from "@/components/ui/cn";

// A facet's value as the dropdown offers it: its name, how many loaded nodes
// carry it, and the strings typing matches (its name when not given).
export interface FacetOption<T> {
  value: T;
  label: string;
  count: number;
  text?: readonly string[];
}

// What the dropdown calls a value, for its placeholder and accessible names:
// "label" gives "Filter labels…" and "Remove label ui".
export interface FacetNoun {
  one: string;
  many: string;
}

const nodes = (n: number) => `${n} node${n === 1 ? "" : "s"}`;
const modeName: Record<ValueMode, string> = { off: "not filtered", include: "included", exclude: "excluded" };

// The list's height at most, so a long facet scrolls inside it.
const LIST_HEIGHT = 240;

// A facet's values as a type-to-filter, multi-select list (console#127):
// an ARIA combobox whose listbox stays open across picks, until Escape, a
// click outside or Tab (a click outside closes it once the click is done).
// Picking an option includes it, or clears it if it is chosen already;
// each option's own control excludes it, and back. From the keyboard: the
// arrows move, Enter picks, Shift+Enter excludes.
// Escape is marked as used, so the page's own Escape (closing filter mode)
// leaves it while the list is open.
//
// Every change goes through onSet, the value's new mode: the facet itself
// is the address's, never this control's.
export function FacetDropdown<T extends string | number>({
  id,
  noun,
  options,
  facet,
  onSet,
  inputRef,
}: {
  // The facet's key, for test ids: "labels".
  id: string;
  noun: FacetNoun;
  options: readonly FacetOption<T>[];
  facet: Facet<T>;
  onSet: (value: T, mode: ValueMode) => void;
  // The text box, for a caller to put the cursor in (FacetChips, when the
  // last chip goes).
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const uid = useId();
  const listId = `${uid}-list`;
  const hintId = `${uid}-hint`;
  const optionId = (i: number) => `${uid}-opt-${i}`;
  const ownInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownInput;
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = filterItems(
    options.map((o) => ({ ...o, text: o.text ?? [o.label] })),
    query,
  );
  // The highlighted option, by value: the one the arrows or the pointer
  // chose since the last keystroke while it still matches, else the first.
  const [chosen, setChosen] = useState<T>();
  const kept = shown.findIndex((o) => o.value === chosen);
  const active = shown.length === 0 ? -1 : kept >= 0 ? kept : 0;
  const activeId = open && active >= 0 ? optionId(active) : undefined;

  // Whether a pointer is pressed, while the list is open, and the close
  // waiting for it to be released. A press outside blurs the box at once,
  // but the list, in the panel's flow, mustn't go until the click is done:
  // closing it moves what lies below it up, and the release would land on
  // something else, losing the click.
  const pressed = useRef(false);
  const waiting = useRef<{ finish: () => void; drop: () => void }>(undefined);
  useEffect(() => {
    if (!open) return;
    const down = () => void (pressed.current = true);
    const up = () => void (pressed.current = false);
    // A release the browser may swallow: a context menu, which takes the
    // click outside as done, and the window losing focus, which keeps the
    // list open (see onBlur).
    const menu = () => {
      pressed.current = false;
      waiting.current?.finish();
    };
    const away = () => {
      pressed.current = false;
      waiting.current?.drop();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("contextmenu", menu, true);
    window.addEventListener("blur", away);
    return () => {
      away();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("contextmenu", menu, true);
      window.removeEventListener("blur", away);
    };
  }, [open]);
  // The window coming back while the list is open puts the cursor back in
  // the box: the blur that came with leaving kept it open (see onBlur), and
  // a browser that doesn't restore focus would leave it open with nothing
  // able to close it. As the project switcher does.
  useEffect(() => {
    if (!open) return;
    const back = () => {
      if (document.activeElement !== input.current) input.current?.focus({ preventScroll: true });
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [open]);
  // The highlighted option is scrolled into the list's view, by the list
  // alone: scrollIntoView would also scroll the side panel. That covers the
  // arrows, and typing, which highlights the first match (so it runs on each
  // keystroke, even when the first match was highlighted already, as the
  // wheel may have scrolled it away). The first and last options take the
  // list's padding with them, so it reaches its very top and bottom. One the pointer
  // highlights is left where it is: scrolling it whole into view would put
  // another option under the pointer, which the browser then highlights in
  // turn, and the list would run away down to its end.
  // The option the pointer last highlighted; the arrows and typing forget it.
  const pointed = useRef<{ value: T }>(undefined);
  useLayoutEffect(() => {
    if (pointed.current && active >= 0 && shown[active].value === pointed.current.value) return;
    const ul = list.current;
    const li = activeId ? ul?.querySelector<HTMLElement>(`#${CSS.escape(activeId)}`) : null;
    if (!ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = active === 0 ? 0 : li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = active === shown.length - 1 ? ul.scrollHeight : li.offsetTop + li.offsetHeight - ul.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, query]);

  // Blurred: closes the list a moment later, unless the cursor is back in
  // the box by then. A moment, not at once: a tap sends its press and
  // release first, then blurs the box with its mouse events, and its click
  // comes in the same task, so the close after it lets the click land. A
  // mouse press outside still holds, so its close waits for the release.
  const onBlur = () => {
    // The window losing focus (another app) blurs it too; that keeps it
    // open, as the project switcher does.
    if (!document.hasFocus()) return;
    const soon = () => window.setTimeout(() => document.activeElement !== input.current && close());
    if (!pressed.current) return soon();
    const drop = () => {
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      waiting.current = undefined;
    };
    const finish = () => {
      drop();
      soon();
    };
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    waiting.current = { finish, drop };
  };
  const close = () => {
    setOpen(false);
    setQuery("");
    setChosen(undefined);
    pointed.current = undefined;
  };
  // Enter or a click: an option not chosen is included; a chosen one,
  // included or excluded, is cleared.
  const pick = (o: FacetOption<T>) => {
    setChosen(o.value);
    onSet(o.value, modeOf(facet, o.value) === "off" ? "include" : "off");
  };
  // Shift+Enter or the option's own control: excluded, or back to included.
  const exclude = (o: FacetOption<T>) => {
    setChosen(o.value);
    onSet(o.value, modeOf(facet, o.value) === "exclude" ? "include" : "exclude");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (shown.length === 0) return;
      const by = e.key === "ArrowDown" ? 1 : -1;
      pointed.current = undefined;
      setChosen(shown[(active + by + shown.length) % shown.length].value);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!open) return setOpen(true);
      const o = shown[active];
      if (o) (e.shiftKey ? exclude : pick)(o);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      close();
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <input
        ref={input}
        data-testid={`filter-${id}-input`}
        role="combobox"
        aria-label={`Filter ${noun.many}`}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        aria-describedby={hintId}
        value={query}
        placeholder={`Filter ${noun.many}…`}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setChosen(undefined);
          pointed.current = undefined;
          setOpen(true);
        }}
        onKeyDown={onKey}
        onBlur={onBlur}
        // Back in the box mid-press: nothing to close.
        onFocus={() => waiting.current?.drop()}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
      <span id={hintId} className="sr-only">
        Arrow keys move, Enter includes or clears, Shift+Enter excludes, Escape closes.
      </span>
      {open && (
        <div
          // A press anywhere in the list's box mustn't blur the input before
          // the click lands.
          onMouseDown={(e) => e.preventDefault()}
          className="rounded-md border border-border-strong bg-surface shadow-xl"
        >
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={noun.many}
            aria-multiselectable
            data-testid={`filter-${id}-list`}
            // Not a tab stop, though it scrolls: Tab goes on from the box to
            // the next control.
            tabIndex={-1}
            style={{ maxHeight: LIST_HEIGHT }}
            // Positioned (relative), so each option's offsetTop, which the
            // scrolling into view reads, counts from the list's top.
            className="relative overflow-y-auto py-1 text-xs"
          >
            {shown.length === 0 ? (
              <li className="px-2 py-1 text-faint">No {noun.one} matches</li>
            ) : (
              shown.map((o, i) => {
                const mode = modeOf(facet, o.value);
                return (
                  <li
                    key={String(o.value)}
                    id={optionId(i)}
                    role="option"
                    data-value={String(o.value)}
                    data-mode={mode}
                    aria-selected={mode !== "off"}
                    aria-label={`${o.label}, ${nodes(o.count)}, ${modeName[mode]}`}
                    onMouseMove={() => {
                      if (i === active) return;
                      pointed.current = { value: o.value };
                      setChosen(o.value);
                    }}
                    onClick={() => {
                      // The pointer's, even with no move first (the wheel
                      // brought it under a resting pointer): picked, it
                      // stays where it is.
                      pointed.current = { value: o.value };
                      pick(o);
                    }}
                    className={cn("flex cursor-pointer items-center gap-1.5 px-2 py-1", i === active && "bg-surface-3")}
                  >
                    <span aria-hidden className={cn("flex size-3.5 shrink-0 items-center justify-center rounded-sm border", mode === "include" && "border-accent bg-accent/30", mode === "exclude" && "border-state-blocked/60 bg-state-blocked/10", mode === "off" && "border-border")}>
                      {mode === "include" && <Check strokeWidth={3} className="size-2.5" />}
                      {mode === "exclude" && <Minus strokeWidth={3} className="size-2.5 text-state-blocked" />}
                    </span>
                    <span title={o.label} className={cn("min-w-0 flex-1 truncate", mode === "exclude" ? "text-muted line-through" : "text-text")}>
                      {o.label}
                    </span>
                    <span className="mono text-faint">{o.count}</span>
                    {/* For the pointer: the keyboard's way is Shift+Enter on the
                        option, whose name says whether it is excluded, so it is
                        no tab stop and hidden from assistive technology (an
                        option's content is presentational). */}
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-hidden
                      data-testid={`filter-${id}-exclude`}
                      aria-pressed={mode === "exclude"}
                      title={mode === "exclude" ? "excluded: click to include" : "exclude (Shift+Enter)"}
                      onClick={(e) => {
                        e.stopPropagation();
                        exclude(o);
                      }}
                      className={cn(
                        "rounded px-1 text-[10px]",
                        mode === "exclude" ? "bg-state-blocked/20 text-state-blocked" : "text-faint hover:bg-surface-2 hover:text-text",
                      )}
                    >
                      exclude
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          <p aria-hidden className="border-t border-border px-2 py-1 text-[10px] text-faint">
            Enter includes or clears · Shift+Enter excludes · Esc closes
          </p>
        </div>
      )}
    </div>
  );
}

// The values a facet has chosen, each a chip with its count, in the order
// the options give: a click toggles include ↔ exclude, its X removes it.
// An excluded one is red, with a minus, struck through, as the chip groups'.
// A chip's X, pressed from the keyboard, takes focus with it, so focus
// moves on to the chip that takes its place, else the one before, else
// `fallback` puts it somewhere. A click or tap moves no focus: on a touch
// screen, focus in the text box would bring up the keyboard.
export function FacetChips<T extends string | number>({
  id,
  noun,
  options,
  facet,
  onSet,
  fallback,
}: {
  id: string;
  noun: FacetNoun;
  options: readonly FacetOption<T>[];
  facet: Facet<T>;
  onSet: (value: T, mode: ValueMode) => void;
  fallback?: () => void;
}) {
  const chosen = options.filter((o) => modeOf(facet, o.value) !== "off");
  const box = useRef<HTMLDivElement>(null);
  // Where the removed chip was, until the address has removed it.
  const refocus = useRef<number>(undefined);
  const values = chosen.map((o) => String(o.value)).join("\u0000");
  useLayoutEffect(() => {
    const at = refocus.current;
    if (at === undefined) return;
    refocus.current = undefined;
    const toggles = box.current?.querySelectorAll<HTMLElement>("[data-chip-toggle]") ?? [];
    const next = toggles[Math.min(at, toggles.length - 1)];
    if (next) next.focus();
    else fallback?.();
  }, [values, fallback]);
  if (chosen.length === 0) return null;
  return (
    <div ref={box} data-testid={`filter-${id}-chips`} className="mt-1 -mb-1 flex min-w-0 flex-wrap">
      {chosen.map((o, i) => {
        const mode = modeOf(facet, o.value);
        return (
          <ChosenChip
            key={String(o.value)}
            testId={`filter-${id}-chip-${o.value}`}
            mode={mode}
            label={o.label}
            count={o.count}
            removeLabel={`Remove ${noun.one} ${o.label}`}
            onToggle={() => onSet(o.value, mode === "include" ? "exclude" : "include")}
            onRemove={(byKeyboard) => {
              if (byKeyboard) refocus.current = i;
              onSet(o.value, "off");
            }}
            className="mr-1 mb-1 max-w-full min-w-0"
          />
        );
      })}
    </div>
  );
}

// One chosen value, below its dropdown or in Find's header: its name (or
// icon, the name then in the tooltip) and count, and an X that removes it.
export function ChosenChip({
  testId,
  mode,
  label,
  icon,
  count,
  hint = mode === "include" ? "included: click to exclude" : "excluded: click to include",
  removeLabel,
  onToggle,
  onRemove,
  className,
  ...rest
}: {
  testId: string;
  mode: ValueMode;
  label: string;
  icon?: ReactNode;
  count: number;
  hint?: string;
  removeLabel: string;
  onToggle: () => void;
  onRemove: (byKeyboard: boolean) => void;
  className?: string;
  "data-find-chip"?: string;
}) {
  return (
    <span
      {...rest}
      className={cn(
        "flex items-center rounded border text-[11px]",
        mode === "include" && "border-accent bg-accent/20 text-text",
        mode === "exclude" && "border-state-blocked/60 bg-state-blocked/10 text-muted",
        className,
      )}
    >
      <button
        type="button"
        data-testid={testId}
        data-chip-toggle
        data-mode={mode}
        onClick={onToggle}
        // The whole name too, as a long one (an epic's title) is cut.
        title={`${label} (${hint})`}
        aria-label={`${label}, ${nodes(count)}, ${modeName[mode]}`}
        aria-pressed={mode === "include" ? true : "mixed"}
        className="flex min-w-0 items-center gap-1 py-0.5 pl-1.5"
      >
        {mode === "exclude" && <span aria-hidden>−</span>}
        {icon ? (
          <span className={cn("flex", mode === "exclude" && "opacity-50")}>{icon}</span>
        ) : (
          <span className={cn("truncate", mode === "exclude" && "line-through")}>{label}</span>
        )}
        <span className="mono text-faint">{count}</span>
      </button>
      <button
        type="button"
        aria-label={removeLabel}
        title="remove"
        // detail 0: Enter or Space, not a click.
        onClick={(e) => onRemove(e.detail === 0)}
        className="flex self-stretch items-center px-1 text-faint hover:text-text"
      >
        <X aria-hidden className="size-3" />
      </button>
    </span>
  );
}

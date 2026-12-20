import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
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
// click outside or Tab. Picking an option includes it, or clears it if it
// is chosen already; each option's own control excludes it, and back. From
// the keyboard: the arrows move, Enter picks, Shift+Enter excludes.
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
  onOpenChange,
}: {
  // The facet's key, for test ids: "labels".
  id: string;
  noun: FacetNoun;
  options: readonly FacetOption<T>[];
  facet: Facet<T>;
  onSet: (value: T, mode: ValueMode) => void;
  // Told when the list opens and closes: the chips hide while it is open.
  onOpenChange?: (open: boolean) => void;
}) {
  const uid = useId();
  const listId = `${uid}-list`;
  const hintId = `${uid}-hint`;
  const optionId = (i: number) => `${uid}-opt-${i}`;
  const input = useRef<HTMLInputElement>(null);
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

  useEffect(() => onOpenChange?.(open), [open, onOpenChange]);
  // An option the arrows highlight is scrolled into the list's view, by the
  // list alone: scrollIntoView would also scroll the side panel. One the
  // pointer highlights is left where it is: scrolling it whole into view
  // would put another option under the pointer, which the browser then
  // highlights in turn, and the list would run away down to its end.
  const byArrow = useRef(false);
  useLayoutEffect(() => {
    if (!byArrow.current) return;
    byArrow.current = false;
    const ul = list.current;
    const li = activeId ? ul?.querySelector<HTMLElement>(`#${CSS.escape(activeId)}`) : null;
    if (!ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight;
  }, [activeId]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setChosen(undefined);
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
      byArrow.current = true;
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
          setOpen(true);
        }}
        onKeyDown={onKey}
        // The window losing focus (another app) blurs it too; that keeps it
        // open, as the project switcher does.
        onBlur={() => document.hasFocus() && close()}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
      <span id={hintId} className="sr-only">
        Arrow keys move, Enter includes or clears, Shift+Enter excludes, Escape closes.
      </span>
      {open && (
        <div className="rounded-md border border-border-strong bg-surface shadow-xl">
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={noun.many}
            aria-multiselectable
            data-testid={`filter-${id}-list`}
            // A press on the list mustn't blur the input before the click lands.
            onMouseDown={(e) => e.preventDefault()}
            style={{ maxHeight: LIST_HEIGHT }}
            className="overflow-y-auto py-1 text-xs"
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
                    onMouseMove={() => o.value !== chosen && setChosen(o.value)}
                    onClick={() => pick(o)}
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
                    {/* Reached from the keyboard by Shift+Enter on the option,
                        so it takes no tab stop of its own. */}
                    <button
                      type="button"
                      tabIndex={-1}
                      data-testid={`filter-${id}-exclude`}
                      aria-label={`Exclude ${noun.one} ${o.label}`}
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
            Enter includes · Shift+Enter excludes · Esc closes
          </p>
        </div>
      )}
    </div>
  );
}

// The values a facet has chosen, each a chip with its count, in the order
// the options give: a click toggles include ↔ exclude, its X removes it.
// An excluded one is red, with a minus, struck through, as the chip groups'.
export function FacetChips<T extends string | number>({
  id,
  noun,
  options,
  facet,
  onSet,
}: {
  id: string;
  noun: FacetNoun;
  options: readonly FacetOption<T>[];
  facet: Facet<T>;
  onSet: (value: T, mode: ValueMode) => void;
}) {
  const chosen = options.filter((o) => modeOf(facet, o.value) !== "off");
  if (chosen.length === 0) return null;
  return (
    <div data-testid={`filter-${id}-chips`} className="mt-1 -mb-1 flex min-w-0 flex-wrap">
      {chosen.map((o) => {
        const mode = modeOf(facet, o.value);
        return (
          <span
            key={String(o.value)}
            className={cn(
              "mr-1 mb-1 flex max-w-full min-w-0 items-center rounded border text-[11px]",
              mode === "include" && "border-accent bg-accent/20 text-text",
              mode === "exclude" && "border-state-blocked/60 bg-state-blocked/10 text-muted",
            )}
          >
            <button
              type="button"
              data-testid={`filter-${id}-${o.value}`}
              data-mode={mode}
              onClick={() => onSet(o.value, mode === "include" ? "exclude" : "include")}
              title={mode === "include" ? "included: click to exclude" : "excluded: click to include"}
              aria-label={`${o.label}, ${nodes(o.count)}, ${modeName[mode]}`}
              aria-pressed={mode === "include" ? true : "mixed"}
              className="flex min-w-0 items-center gap-1 py-0.5 pl-1.5"
            >
              {mode === "exclude" && <span aria-hidden>−</span>}
              <span className={cn("truncate", mode === "exclude" && "line-through")}>{o.label}</span>
              <span className="mono text-faint">{o.count}</span>
            </button>
            <button
              type="button"
              aria-label={`Remove ${noun.one} ${o.label}`}
              title="remove"
              onClick={() => onSet(o.value, "off")}
              className="flex self-stretch items-center px-1 text-faint hover:text-text"
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

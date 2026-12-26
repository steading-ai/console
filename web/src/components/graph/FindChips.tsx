import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { LabelsMode, ValueMode } from "@/domain/filter";
import { cn } from "@/components/ui/cn";
import { usePref } from "@/components/ui/prefs";
import { fitChips } from "./chipFit";
import { modeName, nodes } from "./FacetDropdown";

// One chosen criterion, as Find's header shows it.
export interface FindChip {
  // Unique among the chips, and its test id: "labels-ui".
  id: string;
  // What its remove button calls it: "label ui".
  name: string;
  // How "+N more" lists it while hidden: "Label: ui".
  listed: string;
  label: string;
  icon?: ReactNode;
  // How many nodes carry the value; the search text's chip has none.
  count?: number;
  mode: Exclude<ValueMode, "off">;
  // What a click on the chip does, for its tooltip.
  hint?: string;
  // The search text's: a click edits it, as text can't be excluded, and its
  // name shows beside its icon.
  text?: boolean;
  onToggle: () => void;
  onRemove: () => void;
}

const ALL_KEY = "steading.graph.findChipsAll";

// Every chosen criterion, on Find's title line, folded or not, in the
// panel's order: the search `text`, then `labels`, then the `others`. Two
// or more labels sit in a thin rectangle, dashed when a node needs any of
// them, solid when all.
//
// One line by default: the chips that don't fit wait behind "+N more",
// which wraps them all into view. That choice is this device's (ADR-005),
// like a long filter group's.
export function FindChips({ text, labels, labelsMode, others, fallback }: {
  text?: FindChip;
  labels: readonly FindChip[];
  labelsMode: LabelsMode;
  others: readonly FindChip[];
  // Puts focus somewhere once the last chip is removed by keyboard.
  fallback: () => void;
}) {
  const chips = [...(text ? [text] : []), ...labels, ...others];
  // Where the labels start, and their rectangle if they have one.
  const labelsAt = text ? 1 : 0;
  const groupAt = labels.length > 1 ? labelsAt : undefined;
  const [all, setAll] = usePref<boolean>(ALL_KEY, false);
  const [fit, setFit] = useState(chips.length);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);

  // Another tab chose otherwise: follow, as the filter groups do.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // A null key: another tab cleared storage.
      if (e.key === ALL_KEY || e.key === null) setAll(e.key !== null && e.newValue === "true");
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [setAll]);

  // Chips behind "+N more" aren't laid out, and a lone shown one may be cut
  // short, so data-measuring gives each its one-line width for the
  // moment it takes to read them. Nothing paints in between, and the row
  // keeps its height, so neither the panel nor the chips' own scroll moves.
  const measure = useCallback(() => {
    const el = box.current;
    if (!el || !list.current) return 0;
    const scrolled = list.current.scrollTop;
    el.style.height = `${el.getBoundingClientRect().height}px`;
    el.dataset.measuring = "";
    const widths = [...el.querySelectorAll<HTMLElement>("[data-find-chip]")].map((c) => c.getBoundingClientRect().width);
    delete el.dataset.measuring;
    el.style.height = "";
    list.current.scrollTop = scrolled;
    return fitChips(widths, groupAt, el.getBoundingClientRect().width);
  }, [groupAt]);

  // Takes a new fit. If it hides the chip that has focus (excluding it adds
  // a minus, or a count grew), "+N more" takes the focus once it is drawn.
  const toMore = useRef(false);
  const settle = (next: number) => {
    const focused = document.activeElement?.closest("[data-find-chip]");
    const at = focused && box.current ? [...box.current.querySelectorAll("[data-find-chip]")].indexOf(focused) : -1;
    if (!all && at >= next) toMore.current = true;
    setFit(next);
  };

  // The chip removed by keyboard: focus moves to the one that takes its
  // place, else the one before, once the address has let it go.
  const refocus = useRef<{ at: number; ids: string }>(undefined);
  const ids = chips.map((c) => c.id).join("\u0000");
  // Every render: a count, a name or the set of chips may have changed.
  useLayoutEffect(() => {
    const next = measure();
    // Focus waits for the render that settles which chips show.
    if (next !== fit) return settle(next);
    if (toMore.current) {
      toMore.current = false;
      more.current?.focus();
    }
    const from = refocus.current;
    if (!from || from.ids === ids) return;
    refocus.current = undefined;
    const toggles = [...(box.current?.querySelectorAll<HTMLElement>("[data-chip-toggle]") ?? [])].filter((t) => t.getClientRects().length > 0);
    const to = toggles[Math.min(from.at, toggles.length - 1)];
    if (to) to.focus();
    else fallback();
  });
  // The panel dragged wider or narrower.
  const resized = useRef(() => {});
  resized.current = () => settle(measure());
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => resized.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const over = fit < chips.length;
  const wrap = all && over;
  const draw = (c: FindChip, i: number) => (
    <ChosenChip
      key={c.id}
      testId={`find-chip-${c.id}`}
      mode={c.mode}
      label={c.label}
      icon={c.icon}
      count={c.count}
      hint={c.hint}
      text={c.text}
      removeLabel={`Remove ${c.name}`}
      onToggle={c.onToggle}
      onRemove={(byKeyboard) => {
        if (byKeyboard) refocus.current = { at: i, ids };
        c.onRemove();
      }}
      data-find-chip=""
      className={cn(
        "h-5 min-w-0",
        chips.length > 1 && !wrap ? "max-w-36" : "max-w-full",
        !wrap && i >= fit && "hidden",
        "group-data-[measuring]/chips:absolute group-data-[measuring]/chips:flex group-data-[measuring]/chips:w-max group-data-[measuring]/chips:max-w-36",
      )}
    />
  );
  return (
    <div
      ref={box}
      data-testid="find-chips"
      // Empty, it takes no room but stays mounted, to move focus on once the
      // last chip has gone.
      className={cn("group/chips relative min-h-[26px] min-w-0 flex-1 gap-1", chips.length > 0 ? "flex" : "hidden", wrap ? "flex-col items-start" : "items-center")}
    >
      {/* Wrapped, four rows at most, then the chips scroll: the header sticks,
          so its height is taken from everything below. "fewer" stays out of
          the scroll, always in view. Its 2px of padding, taken back by the
          margin, leaves room for the focus ring of a chip at its edge. */}
      <div
        ref={list}
        data-testid="find-list"
        className={cn("flex min-w-0 items-center gap-1", !wrap && "max-w-full", wrap && "-m-0.5 max-h-[102px] w-[calc(100%+4px)] flex-wrap overflow-y-auto p-0.5")}
      >
        {text && draw(text, 0)}
        {groupAt !== undefined ? (
          <div
            role="group"
            data-testid="find-labels"
            data-mode={labelsMode}
            aria-label={`Labels, match ${labelsMode}`}
            title={`Labels: match ${labelsMode}`}
            className={cn(
              // Not drawn empty, when no label fits on the line.
              !wrap && fit <= groupAt ? "hidden group-data-[measuring]/chips:flex" : "flex",
              "max-w-full min-w-0 items-center gap-1 rounded-md border border-faint px-[3px] py-0.5",
              labelsMode === "any" && "border-dashed",
              wrap && "flex-wrap",
            )}
          >
            {labels.map((c, i) => draw(c, labelsAt + i))}
          </div>
        ) : (
          labels.map((c, i) => draw(c, labelsAt + i))
        )}
        {others.map((c, i) => draw(c, labelsAt + labels.length + i))}
      </div>
      {over && (
        <button
          ref={more}
          type="button"
          data-testid="find-more"
          aria-expanded={all}
          // What's hidden, a line each, so a look doesn't take a click.
          title={all ? undefined : chips.slice(fit).map((c) => `${c.listed}${c.mode === "exclude" ? " (excluded)" : ""}`).join("\n")}
          onClick={() => setAll(!all)}
          className="w-14 shrink-0 text-left text-[11px] whitespace-nowrap text-accent hover:underline"
        >
          {all ? "fewer" : `+${chips.length - fit} more`}
        </button>
      )}
    </div>
  );
}

// One chosen value: its name (or icon, the name then in the tooltip) and
// count, and an X that removes it. The search text shows its icon and its
// name, and no count.
function ChosenChip({
  testId,
  mode,
  label,
  icon,
  count,
  hint = mode === "include" ? "included: click to exclude" : "excluded: click to include",
  text = false,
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
  count?: number;
  hint?: string;
  text?: boolean;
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
        aria-label={[text ? `Search: ${label}` : label, count !== undefined && nodes(count), text ? hint : modeName[mode]].filter(Boolean).join(", ")}
        aria-pressed={text ? undefined : mode === "include" ? true : "mixed"}
        className="flex h-full min-w-0 items-center gap-1 pl-1.5"
      >
        {mode === "exclude" && <span aria-hidden>−</span>}
        {icon && <span className={cn("flex shrink-0", mode === "exclude" && "opacity-50")}>{icon}</span>}
        {(!icon || text) && (
          <span className={cn("truncate", mode === "exclude" && "line-through")}>{label}</span>
        )}
        {count !== undefined && <span className="mono text-faint">{count}</span>}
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

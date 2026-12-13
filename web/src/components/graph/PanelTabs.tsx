import { useRef, type KeyboardEvent } from "react";
import { CircleCheckBig, FileText, ListTree, MessageSquare, Network, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui/cn";

// The focused node's panel, split into tabs (console#108) so a long body
// doesn't push the dependencies and comments out of reach. Which tab shows
// is address state (?nodeTab=), Body the default.
export const panelTabs = ["body", "result", "children", "dependency", "comments"] as const;
export type PanelTab = (typeof panelTabs)[number];

export const parsePanelTab = (v: unknown): PanelTab | undefined =>
  panelTabs.find((t) => t !== "body" && t === v);

const meta: Record<PanelTab, { name: string; icon: LucideIcon }> = {
  body: { name: "Body", icon: FileText },
  result: { name: "Result", icon: CircleCheckBig },
  children: { name: "Children", icon: ListTree },
  dependency: { name: "Dependency", icon: Network },
  comments: { name: "Comments", icon: MessageSquare },
};

export const tabId = (t: PanelTab) => `panel-tab-${t}`;
export const tabPanelId = (t: PanelTab) => `panel-tabpanel-${t}`;

// The strip of tabs, by the WAI-ARIA tabs pattern: one tab in the Tab
// order (the selected one), arrow keys, Home and End move between them and
// select as they go. Icons only in a narrow panel; the names show beside
// them once the panel is wide enough (a container query on the panel, so
// resizing it shows or hides them).
export function PanelTabs({
  tabs,
  selected,
  counts,
  onSelect,
}: {
  tabs: PanelTab[];
  selected: PanelTab;
  counts: Partial<Record<PanelTab, number>>;
  onSelect: (t: PanelTab) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent) => {
    const at = tabs.indexOf(selected);
    const to =
      e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    onSelect(tabs[to]);
    strip.current?.querySelector<HTMLElement>(`#${tabId(tabs[to])}`)?.focus();
  };
  return (
    // The strip scrolls sideways on its own if its tabs ever outgrow it
    // (large counts), never the whole panel. Its bottom line is drawn inside
    // it (an inset shadow, under the tabs), so nothing hangs below the
    // scroller to be clipped or scrolled: the selected tab's underline
    // covers the line in place.
    <div
      ref={strip}
      role="tablist"
      aria-label="Node details"
      data-testid="panel-tabs"
      onKeyDown={move}
      className="flex gap-0.5 overflow-x-auto overflow-y-hidden px-2 shadow-[inset_0_-1px_0_var(--color-border)]"
    >
      {tabs.map((t) => {
        const { name, icon: Icon } = meta[t];
        const count = counts[t];
        const on = t === selected;
        return (
          <button
            key={t}
            id={tabId(t)}
            role="tab"
            type="button"
            aria-selected={on}
            // Only the selected tab's panel is drawn.
            aria-controls={on ? tabPanelId(t) : undefined}
            aria-label={count === undefined ? name : `${name}, ${count}`}
            title={name}
            tabIndex={on ? 0 : -1}
            data-tab={t}
            onClick={() => onSelect(t)}
            className={cn(
              // The focus outline drawn inside the tab, so the scroller doesn't clip it.
              "flex shrink-0 items-center gap-1 border-b-2 px-2 py-1.5 text-xs outline-offset-[-2px]",
              on ? "border-accent text-text" : "border-transparent text-faint hover:text-text",
            )}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span data-testid="tab-name" className="hidden @min-[32rem]:inline">
              {name}
            </span>
            {count !== undefined && (
              <span data-testid="tab-count" className="mono text-[10px]">
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

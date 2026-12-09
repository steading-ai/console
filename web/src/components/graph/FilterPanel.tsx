import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { nodeState, nodeStates, type NodeState, type ProjectGraph } from "@/domain/graph";
import {
  cycleValue,
  kindOf,
  modeOf,
  priorityNames,
  priorityOf,
  type Facet,
  type GateMode,
  type GraphFilter,
  type LabelsMode,
} from "@/domain/filter";
import { kindGlyph, shortPrincipal } from "./attributes";
import { stateStyle } from "./state";
import { CollapseToggle, useCollapsed } from "./collapse";
import { cn } from "@/components/ui/cn";

// How long typing pauses before the text reaches the address.
const TEXT_DEBOUNCE_MS = 300;

interface Option<T> {
  value: T;
  label: string;
  count: number;
}

// The values a facet offers: those the loaded nodes carry, in `order`, plus
// any the filter already names that no node carries now, so it can be cleared.
function options<T>(values: T[], chosen: Facet<T>, label: (v: T) => string, order: (a: T, b: T) => number): Option<T>[] {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  for (const v of [...chosen.include, ...chosen.exclude]) if (!counts.has(v)) counts.set(v, 0);
  return [...counts].sort(([a], [b]) => order(a, b)).map(([value, count]) => ({ value, label: label(value), count }));
}

const byText = (a: string, b: string) => a.localeCompare(b);
const inOrder =
  <T,>(all: readonly T[]) =>
  (a: T, b: T) =>
    all.indexOf(a) - all.indexOf(b);

export interface FilterPanelProps {
  graph: ProjectGraph;
  filter: GraphFilter;
  // Drawn hits, and how many nodes are drawn. Undefined hits: nothing filters.
  hits?: number;
  drawn: number;
  // The search includes comments that aren't read: still loading, or the
  // read failed. Either way a word only in a comment can't match yet, so
  // the count says so (console#13).
  comments?: "loading" | "failed";
  // Bumped when the cursor is wanted in the text box; takeTextFocus says
  // whether it still is (an explicit open asked), once.
  textFocus: number;
  takeTextFocus: () => boolean;
  // The text box's text while it waits out its debounce, for a navigation
  // leaving filter mode to write first.
  pendingText: RefObject<string | undefined>;
  // Bumped to drop pending text and show the address's (reset).
  cancelText: number;
  // Applies a change to the filter in the address; `replace` for typing.
  onEdit: (edit: (f: GraphFilter) => void, replace?: boolean) => void;
  onReset: () => void;
  onClose: () => void;
}

// The side panel in filter mode (console#12): the filter's controls, every
// one of them a view of the address. The results list goes below them.
export function FilterPanel(props: FilterPanelProps) {
  const [collapsed, toggle] = useCollapsed("filter");
  const text = useRef<HTMLInputElement>(null);
  // An explicit open ("/" or the button) puts the cursor in the text box,
  // at once so no keystroke is lost; folded, it unfolds first and the
  // cursor follows a frame later. Coming back by Back does neither.
  const { textFocus, takeTextFocus } = props;
  const focusWhenOpen = useRef(false);
  useEffect(() => {
    if (!takeTextFocus()) return;
    if (!collapsed) return text.current?.focus();
    focusWhenOpen.current = true;
    toggle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textFocus]);
  // The unfold has rendered: the text box can take the cursor now.
  useLayoutEffect(() => {
    if (collapsed || !focusWhenOpen.current) return;
    focusWhenOpen.current = false;
    text.current?.focus();
  }, [collapsed]);
  return <FilterPanelBody {...props} collapsed={collapsed} toggle={toggle} textRef={text} />;
}

function FilterPanelBody({ graph, filter, hits, drawn, comments, textFocus, takeTextFocus, pendingText, cancelText, onEdit, onReset, onClose, collapsed, toggle, textRef }: FilterPanelProps & {
  collapsed: boolean;
  toggle: () => void;
  textRef: RefObject<HTMLInputElement | null>;
}) {
  const nodes = useMemo(() => [...graph.nodes.values()], [graph]);
  const epics = useMemo(
    () => new Map([...graph.children.keys()].flatMap((id) => (graph.nodes.has(id) ? [[Number(graph.nodes.get(id)!.number), graph.nodes.get(id)!]] : []))),
    [graph],
  );
  const facets: {
    key: "labels" | "kind" | "state" | "priority" | "epic" | "assignee";
    title: string;
    options: Option<string | number>[];
    // Shown in place of the value's name, which becomes the chip's tooltip
    // (console#87): kinds and states have icons the canvas already uses.
    icon?: (value: string | number) => ReactNode;
  }[] = [
    { key: "labels", title: "Labels", options: options(nodes.flatMap((n) => n.labels), filter.labels, String, byText) },
    {
      key: "kind",
      title: "Kind",
      options: options(nodes.map(kindOf), filter.kind, String, byText),
      icon: (k) => {
        const Icon = kindGlyph(String(k));
        return <Icon aria-hidden strokeWidth={2.5} className="size-3.5 text-muted" />;
      },
    },
    {
      key: "state",
      title: "State",
      options: options(nodes.map(nodeState), filter.state, String, inOrder(nodeStates)),
      icon: (s) => {
        const { icon: Icon, label } = stateStyle[s as NodeState];
        return <Icon aria-hidden data-state={s} strokeWidth={2.5} className={cn("size-3.5", label)} />;
      },
    },
    { key: "priority", title: "Priority", options: options(nodes.map(priorityOf), filter.priority, (p) => p.toUpperCase(), inOrder(priorityNames)) },
    {
      key: "epic",
      title: "Epic",
      options: options(
        nodes.flatMap((n) => {
          const p = graph.nodes.get(n.parentId);
          return p ? [Number(p.number)] : [];
        }),
        filter.epic,
        (e) => (epics.get(e) ? `#${e} ${epics.get(e)!.title}` : `#${e}`),
        (a, b) => a - b,
      ),
    },
    { key: "assignee", title: "Assignee", options: options(nodes.flatMap((n) => (n.assignee ? [n.assignee] : [])), filter.assignee, shortPrincipal, byText) },
  ];

  return (
    <div data-testid="filter-panel">
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        {/* Folds the controls away (console#52); the filter stays on and its
            count stays in view. */}
        <h2 className="min-w-0 flex-1 text-sm font-semibold">
          <CollapseToggle collapsed={collapsed} onToggle={toggle} controls="panel-section-filter">
            Search / filter
          </CollapseToggle>
        </h2>
        <button data-testid="filter-reset" onClick={onReset} className="text-xs text-faint hover:text-text">
          reset
        </button>
        <button data-testid="filter-close" onClick={onClose} aria-label="close filter" className="text-faint hover:text-text">
          <X className="size-4" />
        </button>
      </div>
      <p data-testid="filter-count" data-comments={comments} className="px-4 text-[11px] text-faint">
        {hits === undefined
          ? "Nothing is filtered: choose a value, or type to search titles."
          : comments === "loading"
            ? `Loading comments… ${hits} of ${drawn} drawn match so far`
            : comments === "failed"
              ? `Comments couldn't be read: ${hits} of ${drawn} drawn match without them`
              : `${hits} of ${drawn} drawn match`}
      </p>
      {/* Hidden, not unmounted, so text still waiting to reach the address
          isn't lost. */}
      <div id="panel-section-filter" hidden={collapsed} className="flex flex-col gap-3 px-4 pt-2 pb-3">
        <TextBox filter={filter} input={textRef} pending={pendingText} cancel={cancelText} onEdit={onEdit} />
        {facets.map(
          ({ key, title, options: opts, icon }) =>
            opts.length > 0 && (
              <Group key={key} title={title} extra={key === "labels" && <LabelsModePicker value={filter.labels.mode} onChange={(m) => onEdit((f) => (f.labels.mode = m))} />}>
                {opts.map((o) => (
                  <Chip
                    key={String(o.value)}
                    testId={`filter-${key}-${o.value}`}
                    mode={modeOf(filter[key] as Facet<string | number>, o.value)}
                    label={o.label}
                    icon={icon?.(o.value)}
                    count={o.count}
                    onClick={() => onEdit((f) => cycleValue(f[key] as Facet<string | number>, o.value))}
                  />
                ))}
              </Group>
            ),
        )}
        <Group title="Gates">
          <Segmented<GateMode>
            name="gate"
            value={filter.gate}
            choices={[
              ["any", "any"],
              ["only", "gates only"],
              ["none", "no gates"],
            ]}
            onChange={(g) => onEdit((f) => (f.gate = g))}
          />
        </Group>
      </div>
    </div>
  );
}

// The search text. It reaches the address after a pause in typing, and
// replaces the current history entry, so typing doesn't flood Back. A
// change to the address from elsewhere (reset, Back) shows here. Back or
// Forward mid-pause drops the pending text: it was typed on the entry just
// left, and must not land on the one arrived at.
function TextBox({
  filter,
  input,
  pending,
  cancel,
  onEdit,
}: {
  filter: GraphFilter;
  // The text box itself, for FilterPanel to put the cursor in.
  input: RefObject<HTMLInputElement | null>;
  pending: RefObject<string | undefined>;
  cancel: number;
  onEdit: FilterPanelProps["onEdit"];
}) {
  const query = filter.text.query;
  const [value, setValue] = useState(query);
  const sent = useRef(query);
  const timer = useRef<number | undefined>(undefined);
  const [popped, setPopped] = useState(0);
  const seenPop = useRef(0);
  // Drops the pending text and shows the address's: on Back or Forward, and
  // on reset.
  const drop = () => {
    window.clearTimeout(timer.current);
    pending.current = undefined;
    setPopped((k) => k + 1);
  };
  useEffect(() => {
    window.addEventListener("popstate", drop);
    return () => window.removeEventListener("popstate", drop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (cancel) drop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancel]);
  useEffect(() => {
    if (query === sent.current && popped === seenPop.current) return;
    seenPop.current = popped;
    sent.current = query;
    setValue(query);
  }, [query, popped]);
  useEffect(() => {
    if (value === sent.current) {
      pending.current = undefined;
      return;
    }
    pending.current = value;
    timer.current = window.setTimeout(() => {
      pending.current = undefined;
      sent.current = value;
      onEdit((f) => (f.text.query = value), true);
    }, TEXT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  // Leaving filter mode some other way (a link away) drops what's pending.
  useEffect(() => () => void (pending.current = undefined), [pending]);
  return (
    <div className="flex flex-col gap-1.5">
      <input
        ref={input}
        data-testid="filter-text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="search titles…"
        className="w-full rounded-md border border-border bg-bg px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
      <div className="flex gap-3 text-[11px] text-muted">
        {(
          [
            ["body", "include body"],
            ["comments", "include comments"],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="flex cursor-pointer items-center gap-1.5">
            <input data-testid={`filter-text-${k}`} type="checkbox" checked={filter.text[k]} onChange={(e) => onEdit((f) => (f.text[k] = e.target.checked))} />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

function Group({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex items-center gap-2">
        <h3 className="text-[11px] font-semibold tracking-wide text-muted uppercase">{title}</h3>
        {extra && <span className="ml-auto">{extra}</span>}
      </div>
      <div className="mt-1 flex flex-wrap gap-1">{children}</div>
    </section>
  );
}

const modeHint = { off: "click to include", include: "included: click to exclude", exclude: "excluded: click to clear" };

const modeName = { off: "not filtered", include: "included", exclude: "excluded" };

// A value's chip: its name, or with an icon the icon alone, the name then in
// the tooltip (console#87). The accessible name always spells it out.
function Chip({
  testId,
  mode,
  label,
  icon,
  count,
  onClick,
}: {
  testId: string;
  mode: "include" | "exclude" | "off";
  label: string;
  icon?: ReactNode;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      data-testid={testId}
      data-mode={mode}
      onClick={onClick}
      title={icon ? `${label} (${modeHint[mode]})` : modeHint[mode]}
      aria-label={`${label}, ${count} node${count === 1 ? "" : "s"}, ${modeName[mode]}`}
      aria-pressed={mode === "include" ? true : mode === "exclude" ? "mixed" : false}
      className={cn(
        "flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]",
        mode === "include" && "border-accent bg-accent/20 text-text",
        mode === "exclude" && "border-state-blocked/60 bg-state-blocked/10 text-muted",
        mode === "off" && "border-border text-muted hover:border-border-strong hover:text-text",
      )}
    >
      {mode === "exclude" && <span aria-hidden>−</span>}
      {icon ? (
        // An excluded icon can't be struck through, so it fades as well as
        // carrying the chip's minus and its red.
        <span className={cn("flex", mode === "exclude" && "opacity-50")}>{icon}</span>
      ) : (
        <span className={cn("truncate", mode === "exclude" && "line-through")}>{label}</span>
      )}
      <span className="mono text-faint">{count}</span>
    </button>
  );
}

function LabelsModePicker({ value, onChange }: { value: LabelsMode; onChange: (m: LabelsMode) => void }) {
  return (
    <Segmented<LabelsMode>
      name="labelsMode"
      value={value}
      choices={[
        ["any", "any"],
        ["all", "all"],
      ]}
      onChange={onChange}
    />
  );
}

function Segmented<T extends string>({ name, value, choices, onChange }: { name: string; value: T; choices: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-md border border-border text-[11px]">
      {choices.map(([v, label]) => (
        <button
          key={v}
          data-testid={`filter-${name}-${v}`}
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn("px-1.5 py-0.5", value === v ? "bg-surface-3 text-text" : "text-faint hover:text-text")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

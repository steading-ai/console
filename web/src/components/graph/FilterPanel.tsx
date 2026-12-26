import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { isGate, nodeState, nodeStates, type NodeState, type ProjectGraph } from "@/domain/graph";
import {
  activeFacets,
  cycleValue,
  kindOf,
  modeOf,
  priorityNames,
  priorityOf,
  setMode,
  type Facet,
  type GateMode,
  type GraphFilter,
  type LabelsMode,
} from "@/domain/filter";
import { kindGlyph, namedKinds, shortPrincipal } from "./attributes";
import { stateStyle } from "./state";
import { CollapseToggle, useCollapsed, useFoldedBody } from "./collapse";
import { FacetDropdown, type FacetNoun } from "./FacetDropdown";
import { FindChips, type FindChip } from "./FindChips";
import { cn } from "@/components/ui/cn";
import { readPref, usePref, writePref, type PrefValue } from "@/components/ui/prefs";

// How long typing pauses before the text reaches the address.
const TEXT_DEBOUNCE_MS = 300;

// A chip group with more values than this is long (console#76): it starts
// collapsed until this device's user opens it, and open, it shows this
// many chips, the most used first, plus a "+N more" that shows the rest.
export const LONG_GROUP = 12;

interface Option<T> {
  value: T;
  label: string;
  count: number;
}

// The values a facet offers: those the loaded nodes carry, in `order`, plus
// any the filter already names that no node carries now, so it can be
// cleared, plus every value in `always`, so a closed set (states, kinds skift
// names, priorities) keeps its shape at a count of 0 (console#121).
function options<T>(
  values: T[],
  chosen: Facet<T>,
  label: (v: T) => string,
  order: (a: T, b: T) => number,
  always: readonly T[] = [],
): Option<T>[] {
  const counts = new Map<T, number>(always.map((v) => [v, 0]));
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
  // The search includes comments or results that aren't read: still
  // loading, or the read failed. Either way a word only in one can't match
  // yet, so the count says so (console#13, console#123).
  texts?: "loading" | "failed";
  // How many of the project's nodes the search text matches on its own, for
  // its chip; undefined with no text, or while `texts` says it isn't known.
  textMatches?: number;
  // Bumped when the cursor is wanted in the panel; takeCursor says where,
  // once, if it still is (an explicit open asked): the text box, or the
  // Labels box for a label tag (console#131).
  cursor: number;
  takeCursor: () => CursorTarget | undefined;
  // The text box's text while it waits out its debounce, for a navigation
  // leaving filter mode to write first.
  pendingText: RefObject<string | undefined>;
  // Bumped to drop pending text and show the address's (reset).
  cancelText: number;
  // Applies a change to the filter in the address; `replace` for typing.
  onEdit: (edit: (f: GraphFilter) => void, replace?: boolean) => void;
  onReset: () => void;
  // Clears the search text alone, typed text still pending included.
  onClearText: () => void;
  onClose: () => void;
  // The fold, when the page decides it over the stored one: a node focused
  // in search folds the search to its header for that focus (console#125),
  // leaving this device's stored fold as it was.
  fold?: [boolean, () => void];
  // The sticky header (title, chips, close, count, reset), for the page to measure:
  // what sticks below it in the panel sticks that much lower (console#125).
  headRef?: Ref<HTMLDivElement>;
}

// Where an explicit open puts the cursor.
export type CursorTarget = "text" | "labels";

// The side panel in filter mode (console#12): the filter's controls, every
// one of them a view of the address. The results list goes below them.
export function FilterPanel(props: FilterPanelProps) {
  const stored = useCollapsed("filter");
  const [collapsed, toggle] = props.fold ?? stored;
  const text = useRef<HTMLInputElement>(null);
  const labels = useRef<HTMLInputElement>(null);
  // An explicit open ("/" or the button) puts the cursor in the text box,
  // at once so no keystroke is lost; folded, it unfolds first and the
  // cursor follows a frame later. Coming back by Back does neither. A label
  // tag puts it in the Labels box instead, or, with the Filters section or
  // the Labels group folded away, in the text box: those folds are the
  // reader's, kept on this device, and a tag doesn't undo them.
  const { cursor, takeCursor } = props;
  const focusWhenOpen = useRef<CursorTarget | undefined>(undefined);
  const place = (target: CursorTarget) => {
    if (target === "labels") labels.current?.focus();
    if (target === "text" || document.activeElement !== labels.current) text.current?.focus();
  };
  // Unfolding always shows the controls (console#125): with a focused node
  // below, the panel may be scrolled far past where they open, so it comes
  // back until they start right under the sticky header.
  const wasCollapsed = useRef(collapsed);
  useLayoutEffect(() => {
    const was = wasCollapsed.current;
    wasCollapsed.current = collapsed;
    if (collapsed || !was) return;
    const controls = document.getElementById("panel-section-filter");
    const panel = controls?.closest<HTMLElement>("[data-graph-panel]");
    const head = panel?.querySelector<HTMLElement>('[data-testid="filter-head"]');
    if (!controls || !panel || !head) return;
    const hidden = head.getBoundingClientRect().bottom - controls.getBoundingClientRect().top;
    if (hidden > 0) panel.scrollTop -= hidden;
  }, [collapsed]);
  useEffect(() => {
    const target = takeCursor();
    if (!target) return;
    if (!collapsed) return place(target);
    focusWhenOpen.current = target;
    toggle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor]);
  // The unfold has rendered: the box asked for can take the cursor now.
  useLayoutEffect(() => {
    const target = focusWhenOpen.current;
    if (collapsed || !target) return;
    focusWhenOpen.current = undefined;
    place(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed]);
  // The text's chip asks for its box: unfolded first, as an open does.
  const editText = () => {
    if (!collapsed) return place("text");
    focusWhenOpen.current = "text";
    toggle();
  };
  return <FilterPanelBody {...props} collapsed={collapsed} toggle={toggle} editText={editText} textRef={text} labelsRef={labels} />;
}

function FilterPanelBody({ graph, filter, hits, drawn, texts, textMatches, pendingText, cancelText, onEdit, onReset, onClearText, onClose, headRef, collapsed, toggle, editText, textRef, labelsRef }: FilterPanelProps & {
  collapsed: boolean;
  toggle: () => void;
  editText: () => void;
  textRef: RefObject<HTMLInputElement | null>;
  labelsRef: RefObject<HTMLInputElement | null>;
}) {
  const nodes = useMemo(() => [...graph.nodes.values()], [graph]);
  const epics = useMemo(
    () => new Map([...graph.children.keys()].flatMap((id) => (graph.nodes.has(id) ? [[Number(graph.nodes.get(id)!.number), graph.nodes.get(id)!]] : []))),
    [graph],
  );
  const facets: {
    key: "labels" | "kind" | "state" | "priority" | "epic" | "assignee";
    title: string;
    // One value of it, for its header chip's remove button.
    one: string;
    options: Option<string | number>[];
    // Shown in place of the value's name, which becomes the chip's tooltip
    // (console#87): kinds and states have icons the canvas already uses.
    icon?: (value: string | number) => ReactNode;
  }[] = [
    { key: "labels", title: "Labels", one: "label", options: options(nodes.flatMap((n) => n.labels), filter.labels, String, byText) },
    {
      key: "kind",
      title: "Kind",
      one: "kind",
      options: options(nodes.map(kindOf), filter.kind, String, byText, namedKinds),
      icon: (k) => {
        const Icon = kindGlyph(String(k));
        return <Icon aria-hidden strokeWidth={2.5} className="size-3.5 text-muted" />;
      },
    },
    {
      key: "state",
      title: "State",
      one: "state",
      options: options(nodes.map(nodeState), filter.state, String, inOrder(nodeStates), nodeStates),
      icon: (s) => {
        const { icon: Icon, label } = stateStyle[s as NodeState];
        return <Icon aria-hidden data-state={s} strokeWidth={2.5} className={cn("size-3.5", label)} />;
      },
    },
    { key: "priority", title: "Priority", one: "priority", options: options(nodes.map(priorityOf), filter.priority, (p) => p.toUpperCase(), inOrder(priorityNames), priorityNames) },
    {
      key: "epic",
      title: "Epic",
      one: "epic",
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
    { key: "assignee", title: "Assignee", one: "assignee", options: options(nodes.flatMap((n) => (n.assignee ? [n.assignee] : [])), filter.assignee, shortPrincipal, byText) },
  ];
  // The header's chips: every chosen value, in the order the groups stand
  // below and the values stand in each, after the search text's.
  const chosen = facets.map(({ key, one, options: opts, icon }) =>
    opts.flatMap((o): FindChip[] => {
      const facet = (f: GraphFilter) => f[key] as Facet<string | number>;
      const mode = modeOf(facet(filter), o.value);
      if (mode === "off") return [];
      return [
        {
          id: `${key}-${o.value}`,
          name: `${one} ${o.label}`,
          listed: `${capitalize(one)}: ${o.label}`,
          label: o.label,
          icon: icon?.(o.value),
          count: o.count,
          mode,
          onToggle: () => onEdit((f) => setMode(facet(f), o.value, mode === "include" ? "exclude" : "include")),
          onRemove: () => onEdit((f) => setMode(facet(f), o.value, "off")),
        },
      ];
    }),
  );
  const [labelChips, ...otherChips] = chosen;
  const { gate } = filter;
  const gateChips: FindChip[] =
    gate === "any"
      ? []
      : [
          {
            id: "gate",
            name: gate === "only" ? "gates only" : "no gates",
            listed: gate === "only" ? "Gates: only" : "Gates: none",
            label: gate === "only" ? "gates only" : "no gates",
            count: nodes.filter((n) => isGate(n) === (gate === "only")).length,
            mode: "include",
            hint: gate === "only" ? "click for no gates" : "click for gates only",
            onToggle: () => onEdit((f) => (f.gate = gate === "only" ? "none" : "only")),
            onRemove: () => onEdit((f) => (f.gate = "any")),
          },
        ];
  const headerChips = [...otherChips.flat(), ...gateChips];
  const query = filter.text.query.trim();
  const textChip: FindChip | undefined =
    query === ""
      ? undefined
      : {
          id: "text",
          name: `search ${query}`,
          listed: `Search: ${query}`,
          label: query,
          icon: <Search aria-hidden strokeWidth={2.5} className="size-3 text-muted" />,
          count: textMatches,
          mode: "include",
          hint: "click to edit",
          text: true,
          onToggle: editText,
          onRemove: onClearText,
        };
  const anyChip = !!textChip || labelChips.length + headerChips.length > 0;
  const head = useRef<HTMLHeadingElement>(null);

  return (
    // No box of its own (display: contents), so the header sticks against
    // the panel's whole content, not just this panel's part of it.
    <div data-testid="filter-panel" className="contents">
      {/* The header sticks at the panel's top while the controls, the
          results and a focused node's panel scroll under it (console#125). */}
      <div ref={headRef} data-testid="filter-head" className="sticky top-0 z-30 border-b border-border bg-surface pb-2">
      {/* The title line is as tall without chips as with one line of them. */}
      <div className="flex items-start gap-2 px-4 pt-2 pb-0.5">
        {/* Folds the controls away (console#52); the filter stays on, its
            chips and count in view. */}
        <h2 ref={head} className={cn("flex min-h-[26px] items-center text-sm font-semibold", anyChip ? "shrink-0" : "min-w-0 flex-1")}>
          <CollapseToggle collapsed={collapsed} onToggle={toggle} controls="panel-section-filter">
            Find
          </CollapseToggle>
        </h2>
        <FindChips
          text={textChip}
          labels={labelChips}
          labelsMode={filter.labels.mode}
          others={headerChips}
          fallback={() => head.current?.querySelector("button")?.focus()}
        />
        <button data-testid="filter-close" onClick={onClose} aria-label="close Find" className="flex h-[26px] shrink-0 items-center text-faint hover:text-text">
          <X className="size-4" />
        </button>
      </div>
      <div className="flex items-baseline gap-2 px-4 text-[11px] text-faint">
        <p data-testid="filter-count" data-texts={texts} className="min-w-0 flex-1">
          {hits === undefined
            ? `Nothing is filtered: choose a value, or type to search ${searched(filter)}.`
            : texts === "loading"
              ? `Loading ${readNoun(filter)}… ${hits} of ${drawn} drawn match so far`
              : texts === "failed"
                ? `${capitalize(readNoun(filter))} couldn't be read: ${hits} of ${drawn} drawn match without them`
                : `${hits} of ${drawn} drawn match`}
        </p>
        {!collapsed && (
          <button data-testid="filter-reset" onClick={onReset} className="shrink-0 hover:text-text">
            reset
          </button>
        )}
      </div>
      </div>
      {/* Hidden, not unmounted, so text still waiting to reach the address
          isn't lost. */}
      <div id="panel-section-filter" hidden={collapsed} className="filter-controls flex flex-col gap-3 px-4 pt-2 pb-3">
        <TextBox filter={filter} input={textRef} pending={pendingText} cancel={cancelText} onEdit={onEdit} />
        <FiltersSection filter={filter}>
          {facets.map(
            ({ key, title, options: opts, icon }) =>
              opts.length > 0 &&
              (key === "epic" ? (
                // Epics pick from the Labels dropdown (console#128): an epic
                // reads "#10 its title", and typing either part finds it.
                <DropdownGroup
                  key={key}
                  id={key}
                  title={title}
                  noun={{ one: "epic", many: "epics" }}
                  options={opts as Option<number>[]}
                  facet={filter.epic}
                  onSet={(v, mode) => onEdit((f) => setMode(f.epic, v, mode))}
                />
              ) : key === "labels" ? (
                <DropdownGroup
                  key={key}
                  id={key}
                  title={title}
                  noun={{ one: "label", many: "labels" }}
                  options={opts as Option<string>[]}
                  facet={filter.labels}
                  inputRef={labelsRef}
                  extra={<LabelsModePicker value={filter.labels.mode} onChange={(m) => onEdit((f) => (f.labels.mode = m))} />}
                  onSet={(v, mode) => onEdit((f) => setMode(f.labels, v, mode))}
                />
              ) : (
                <ChipGroup
                  key={key}
                  id={key}
                  title={title}
                  options={opts}
                  facet={filter[key] as Facet<string | number>}
                  icon={icon}
                  onCycle={(v) => onEdit((f) => cycleValue(f[key] as Facet<string | number>, v))}
                />
              )),
          )}
          <GateGroup value={filter.gate} onChange={(g) => onEdit((f) => (f.gate = g))} />
        </FiltersSection>
      </div>
    </div>
  );
}

// Every facet group, under one Filters heading that folds them as a whole
// (console#124), so a text-only search can put them out of the way. The
// fold is this device's, like the panel's other sections (ADR-005), and
// starts open; each group inside keeps its own. Folded, the heading counts
// the active groups, so it never hides a filter, and the body stays
// findable by find-in-page, which unfolds it.
function FiltersSection({ filter, children }: { filter: GraphFilter; children: ReactNode }) {
  const [folded, toggle] = useCollapsed("filters");
  const body = useRef<HTMLDivElement>(null);
  useFoldedBody(body, folded, () => folded && toggle());
  const active = activeFacets(filter);
  return (
    <section data-testid="filter-facets" data-folded={folded} className="border-t border-border pt-2">
      {/* The panel's section style, so Filters reads as a peer of the
          results list's heading. Its groups' headings sit a level down,
          smaller and fainter, and a slight indent (no more: the panel is
          narrow) (console#136). */}
      <h3 className="text-[11px] font-semibold tracking-wide text-muted uppercase">
        <CollapseToggle collapsed={folded} onToggle={toggle} controls="filter-facets-body" testId="filter-facets-toggle">
          <span>Filters</span>
          {folded && active > 0 && (
            <span data-testid="filter-facets-summary" className="truncate font-normal tracking-normal normal-case text-faint">
              · {active} active
            </span>
          )}
        </CollapseToggle>
      </h3>
      <div ref={body} id="filter-facets-body" className="mt-2 flex flex-col gap-3 pl-1">
        {children}
      </div>
    </section>
  );
}

// The sources the text box can also search, in the order the Include row
// shows them. Each names its GraphFilter.text toggle and its label.
const includeSources = [
  { key: "body", label: "Body" },
  { key: "result", label: "Result" },
  { key: "comments", label: "Comments" },
] as const satisfies readonly { key: keyof Omit<GraphFilter["text"], "query">; label: string }[];

// What typing searches beyond references, for the placeholder and the empty
// hint: titles always, bodies while Body is on (console#122).
const searched = (f: GraphFilter) => (f.text.body ? "titles and bodies" : "titles");

// What the per-node read brings, for the count line while it loads or
// after it fails: the comments and results the search includes.
const readNoun = (f: GraphFilter) =>
  f.text.comments && f.text.result ? "comments and results" : f.text.result ? "results" : "comments";
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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
      // The page already wrote or dropped this text (flushText, before a
      // focus, an open or a close; reset): writing it now would be a
      // second, late edit, or put reset text back (console#132).
      if (pending.current !== value) return;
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
        placeholder={`search ${searched(filter)}…`}
        className="w-full rounded-md border border-border bg-bg px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
      {/* What the text also searches (console#122): one "Include:" label,
          then a checkbox per source. Each checkbox's accessible name says
          what it includes, since "Body" alone is ambiguous read aloud. A
          new source is one more entry in includeSources. */}
      <div role="group" aria-label="Include" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <span aria-hidden>Include:</span>
        {includeSources.map(({ key, label }) => (
          <label key={key} className="flex cursor-pointer items-center gap-1.5">
            <input
              data-testid={`filter-text-${key}`}
              type="checkbox"
              aria-label={`Include ${label.toLowerCase()}`}
              checked={filter.text[key]}
              onChange={(e) => onEdit((f) => (f.text[key] = e.target.checked))}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

// How this device shows one filter group (console#76), a per-device view
// preference (ADR-005), one key per group: whether its user folded or
// opened it (unset: the group's default, folded if long), and whether a
// long group shows all its chips. Not the URL: it changes how the panel is
// laid out, never what the filter is.
// Stored as { fold?: "open" | "closed", all?: boolean }; anything else in
// it is ignored. Read once per group: the heading and the chips share it.
type GroupView = ReturnType<typeof useGroupView>;

type StoredView = Record<string, PrefValue>;

// The view as stored now. Another tab may have changed it since this one
// read it, so a change starts from here, not from this tab's copy (as
// console#52's sections do).
function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function storedView(key: string): StoredView {
  return readPref<StoredView>(deviceStorage(), key, {});
}

function useGroupView(id: string, long: boolean) {
  const key = `steading.graph.filterGroup.${id}` as const;
  const [view, setView] = usePref<StoredView>(key, {});
  // Untouched, a group is folded if it was long when it first showed, and
  // stays so: values arriving or going (the stream, console#42) never fold
  // or open it under the reader. Only the reader's own choice moves it.
  const [longAtFirst] = useState(long);
  // Another tab changed it: follow.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // A null key: another tab cleared storage.
      if (e.key === key || e.key === null) setView(storedView(key));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key, setView]);
  // Stored at once, not when React next commits: a find-in-page match
  // reveals a chip past the cutoff and its folded group in one go, and the
  // second change must build on the first.
  const write = (patch: StoredView) => {
    const next = { ...storedView(key), ...patch };
    writePref(deviceStorage(), key, next);
    setView(next);
  };
  const folded = view.fold === "open" ? false : view.fold === "closed" ? true : longAtFirst;
  return {
    folded,
    all: view.all === true,
    toggleFold: () => write({ fold: folded ? "open" : "closed" }),
    unfold: () => write({ fold: "open" }),
    showAll: (all: boolean) => write({ all }),
  };
}

// One facet's chips, in the facet's order. Long, it starts folded. Past its
// cutoff, LONG_GROUP, it shows that many of its most used values, and every chosen one wherever it ranks, then "+N more".
// Its heading counts the values, and how many are included and excluded,
// so a folded group never hides an active filter.
function ChipGroup({
  id,
  title,
  options: opts,
  facet,
  icon,
  extra,
  onCycle,
}: {
  id: string;
  title: string;
  options: Option<string | number>[];
  facet: Facet<string | number>;
  icon?: (value: string | number) => ReactNode;
  extra?: ReactNode;
  onCycle: (value: string | number) => void;
}) {
  const long = opts.length > LONG_GROUP;
  const view = useGroupView(id, long);
  const { all, showAll } = view;
  const cut = long;
  const included = facet.include.length;
  const excluded = facet.exclude.length;
  const summary = [String(opts.length), included > 0 && `${included} included`, excluded > 0 && `${excluded} excluded`].filter(Boolean).join(" · ");
  // Past its cutoff, use picks which values show: the most used (the
  // facet's own order breaks ties), and every chosen one. They show in the
  // facet's order (kinds and assignees by name), as all of them do
  // once shown, so a value is found where it reads.
  const chosen = (v: string | number) => facet.include.includes(v) || facet.exclude.includes(v);
  const top = new Set(
    [...opts]
      .sort((a, b) => b.count - a.count)
      .slice(0, LONG_GROUP)
      .map((o) => o.value),
  );
  const inCut = (o: Option<string | number>) => top.has(o.value) || chosen(o.value);
  const more = opts.filter((o) => !inCut(o)).length;
  // Every chip is rendered, in the facet's order, each in a slot of its own
  // that stays put: those past the cutoff are hidden "until found", so the
  // browser's find-in-page still finds them and, on a match, the group
  // shows all, with the matched chip still the element the browser found
  // (its highlight and scroll position hold). Spacing is each chip's own
  // margin, so a hidden slot takes no room.
  return (
    <Group id={id} view={view} title={title} summary={summary} extra={extra}>
      <div className="-mb-1 flex min-w-0 flex-wrap">
        {opts.map((o) => (
          <ChipSlot key={String(o.value)} hidden={cut && !all && !inCut(o)} onFound={() => showAll(true)}>
            <Chip
              testId={`filter-${id}-${o.value}`}
              mode={modeOf(facet, o.value)}
              label={o.label}
              icon={icon?.(o.value)}
              count={o.count}
              onClick={() => onCycle(o.value)}
            />
          </ChipSlot>
        ))}
        {cut && more > 0 && (
          // One control that stays where it is, so keyboard focus does too.
          // Its test id can't be a value's: a value never starts with "-".
          <button
            data-testid={`filter-${id}--all`}
            aria-expanded={all}
            aria-controls={`filter-group-${id}`}
            onClick={() => showAll(!all)}
            className="mb-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:underline"
          >
            {all ? "fewer" : `+${more} more`}
          </button>
        )}
      </div>
    </Group>
  );
}

// A facet whose values are picked from a dropdown rather than shown as
// chips (console#127): no cut, and it never starts folded, since the list
// scrolls. What it has chosen shows in Find's header (console#147), and
// its heading counts it.
function DropdownGroup<T extends string | number>({
  id,
  title,
  noun,
  options: opts,
  facet,
  extra,
  inputRef,
  onSet,
}: {
  id: string;
  title: string;
  noun: FacetNoun;
  options: Option<T>[];
  facet: Facet<T>;
  extra?: ReactNode;
  // The box, for the panel to put the cursor in (console#131).
  inputRef?: RefObject<HTMLInputElement | null>;
  onSet: Parameters<typeof FacetDropdown<T>>[0]["onSet"];
}) {
  const view = useGroupView(id, false);
  const included = facet.include.length;
  const excluded = facet.exclude.length;
  const summary = [String(opts.length), included > 0 && `${included} included`, excluded > 0 && `${excluded} excluded`].filter(Boolean).join(" · ");
  return (
    <Group id={id} view={view} title={title} summary={summary} extra={extra}>
      <div className="w-full min-w-0">
        <FacetDropdown id={id} noun={noun} options={opts} facet={facet} onSet={onSet} inputRef={inputRef} />
      </div>
    </Group>
  );
}

// One chip's place in its group: hidden until found while it is past the
// cutoff; a find-in-page match inside fires beforematch, and the group
// shows all.
function ChipSlot({ hidden, onFound, children }: { hidden: boolean; onFound: () => void; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useFoldedBody(ref, hidden, onFound);
  return (
    <span ref={ref} className="flex max-w-full min-w-0">
      <span className="mr-1 mb-1 flex max-w-full min-w-0">{children}</span>
    </span>
  );
}

// The gates control, folding like the chip groups; folded, its heading says
// which choice holds unless it is "any".
function GateGroup({ value, onChange }: { value: GateMode; onChange: (g: GateMode) => void }) {
  const view = useGroupView("gates", false);
  return (
    <Group id="gates" view={view} title="Gates" summary={value === "only" ? "gates only" : value === "none" ? "no gates" : undefined}>
      <Segmented<GateMode>
        name="gate"
        value={value}
        choices={[
          ["any", "any"],
          ["only", "gates only"],
          ["none", "no gates"],
        ]}
        onChange={onChange}
      />
    </Group>
  );
}

// A filter group: its heading folds it (console#76, with console#52's
// toggle), and says what it holds; the body stays findable while folded.
function Group({
  id,
  view,
  title,
  summary,
  extra,
  children,
}: {
  id: string;
  view: GroupView;
  title: string;
  summary?: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const { folded, toggleFold, unfold } = view;
  const body = useRef<HTMLDivElement>(null);
  useFoldedBody(body, folded, unfold);
  const bodyId = `filter-group-${id}`;
  return (
    <section data-testid={`filter-group-${id}`} data-folded={folded}>
      <div className="flex items-center gap-2">
        <h4 className="min-w-0 flex-1 text-[10px] font-medium tracking-wide text-faint uppercase">
          <CollapseToggle collapsed={folded} onToggle={toggleFold} controls={bodyId} testId="filter-group-toggle">
            <span>{title}</span>
            {summary && (
              <span data-testid="filter-group-summary" className="truncate font-normal tracking-normal normal-case text-faint">
                · {summary}
              </span>
            )}
          </CollapseToggle>
        </h4>
        {extra && <span className="shrink-0">{extra}</span>}
      </div>
      <div ref={body} id={bodyId} className="mt-1 flex flex-wrap gap-1">
        {children}
      </div>
    </section>
  );
}

const modeHint = { off: "click to include", include: "included: click to exclude", exclude: "excluded: click to clear" };

const modeName = { off: "not filtered", include: "included", exclude: "excluded" };

// A value's chip: its name, or with an icon the icon alone, the name then in
// the tooltip (console#87). The accessible name always spells it out. At a
// count of 0 it is dimmed.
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
      data-empty={count === 0 || undefined}
      onClick={onClick}
      title={icon ? `${label} (${modeHint[mode]})` : modeHint[mode]}
      aria-label={`${label}, ${count} node${count === 1 ? "" : "s"}, ${modeName[mode]}`}
      aria-pressed={mode === "include" ? true : mode === "exclude" ? "mixed" : false}
      className={cn(
        "flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]",
        mode === "include" && "border-accent bg-accent/20 text-text",
        mode === "exclude" && "border-state-blocked/60 bg-state-blocked/10 text-muted",
        mode === "off" && "border-border text-muted hover:border-border-strong hover:text-text",
        // A value no node has reads as empty, yet stays clickable: the one
        // style for a 0 count, whatever the cause (console#121, console#77).
        count === 0 && "opacity-50 hover:opacity-100",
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

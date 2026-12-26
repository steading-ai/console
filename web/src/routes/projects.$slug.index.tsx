import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from "react";
import { Search as SearchIcon } from "lucide-react";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Switcher, type SwitcherItem } from "@/components/ui/Switcher";
import type { Node } from "@/gen/skift/v1/skift_pb";
import { AssigneeIcon, KindIcon, NodeTags, Principal } from "@/components/graph/attributes";
import { ChildCounts } from "@/components/graph/ChildCounts";
import { exactTime, timeAgo, toMs } from "@/domain/time";
import { Markdown } from "@/components/ui/Markdown";
import {
  buildGraph,
  chainEdges,
  childCount,
  foldHeld,
  groupByParent,
  isClosed,
  longestOpenChain,
  mostBlocking,
  nodeState,
  nodeStates,
  satisfied,
  unblocks,
  visibleIds,
  type NodeState,
  type ProjectGraph,
  waitedOnBy,
  waitsOn,
  type Held,
} from "@/domain/graph";
import {
  emptyFilter,
  filterFromSearch,
  filterHits,
  searchText,
  filterParams,
  filterToSearch,
  hiddenBy,
  isEmpty,
  matches,
  modeOf,
  nextHitsFit,
  orderHits,
  type HiddenBy,
  type HitsFitState,
  parseFilterSearch,
  setMode,
  showsClosed,
  type FilterSearch,
  type GraphFilter,
} from "@/domain/filter";
import { FilterPanel, type CursorTarget } from "@/components/graph/FilterPanel";
import { FilterResults, type MatchedIn } from "@/components/graph/FilterResults";
import { CommentList } from "@/components/graph/CommentList";
import { PanelFrame, usePanelWidth } from "@/components/graph/PanelFrame";
import { PanelTabs, parsePanelTab, tabId, tabPanelId, type PanelTab } from "@/components/graph/PanelTabs";
import { GraphProjectContext, NodeRef } from "@/components/graph/NodeRef";
import { RefText, markdownRefs, type RefLinker } from "@/components/graph/RefLinks";
import { OtherProjectSummary } from "@/components/graph/RefPopover";
import { NodeSummary } from "@/components/graph/NodeSummary";
import { noteRest } from "@/components/ui/HoverCard";
import type { NodeRefMatch } from "@/domain/nodeRefs";
import { CollapsedSections, CollapseToggle, useCollapsed, useFoldedBody } from "@/components/graph/collapse";
import { nodeTextsScope, useNodeDetail, useNodeTexts, useProjectGraph, useProjects } from "@/services/skift/graph";
import { useSkiftWatchState } from "@/services/skift/watch";
import { GraphCanvas } from "@/components/graph/GraphCanvas";
import { PANEL_HIGHLIGHT, firstMatch, useMarkedText } from "@/components/graph/highlight";
import { namesNode, searchTerms, textMatches } from "@/domain/search";
import { StateIcon, stateStyle } from "@/components/graph/state";
import { cn } from "@/components/ui/cn";
import { headLayout, type HeadLayout } from "@/components/ui/stickyHead";

// Hops shown around a focused node, each way. "all" is every hop.
type Depth = 1 | 2 | 3 | "all";
const depths: Depth[] = [1, 2, 3, "all"];
const parseDepth = (v: unknown): Depth | undefined =>
  v === "all" ? "all" : ([1, 3] as const).find((d) => d === Number(v));

// docs/domain-model.md reserves ?view=epics|board|graph on this address.
// Only the graph exists yet, so the parameter is left out until a second
// view gives it something to choose between.
// The filter params (q, labels, kind, state, ...) are domain/filter.ts's.
// The search text, q, is highlighted on the canvas, and qComments and
// qResult read every node's comments and every done node's result for it
// to search.
interface Search extends FilterSearch {
  // Filter mode is open: the side panel holds the filter's controls.
  filter?: true;
  // The focused node's number within the project.
  focus?: number;
  up?: Depth;
  down?: Depth;
  // Show done and dropped nodes.
  closed?: true;
  // Without a focus, show nodes with no edge to another drawn node.
  isolated?: true;
  // Draw nodes loose instead of inside the epics they belong to.
  flat?: true;
  // A node focused in filter mode keeps the search open (console#125): its
  // panel highlights the live search's text, and these two say how its
  // visit opens. Where the reader asked to open at the match: the body,
  // result or a comment line of a search result, double-clicked
  // (console#108, console#123).
  hlIn?: MatchedIn;
  // The reader picked a tab on this focus's visit: the address's tab wins,
  // and Back or a reload doesn't open at the match again.
  hlSeen?: true;
  // The focused node's panel tab (console#108); Body when left out. Kept
  // as the focus moves, so a reader walking the dependencies stays on them.
  // Not "tab": the run step page's own tab param shares the router's
  // search type, which links between run pages pass through whole.
  nodeTab?: PanelTab;
}

const flag = (v: unknown): true | undefined => (v === true || v === "1" || v === 1 ? true : undefined);

// The project page (docs/domain-model.md §Addresses). Only the graph view
// exists yet; epics and board are the other two the address reserves.
export const Route = createFileRoute("/projects/$slug/")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    focus: Number.isInteger(Number(s.focus)) && Number(s.focus) > 0 ? Number(s.focus) : undefined,
    up: parseDepth(s.up),
    down: parseDepth(s.down),
    closed: flag(s.closed),
    isolated: flag(s.isolated),
    flat: flag(s.flat),
    filter: flag(s.filter),
    hlIn: s.hlIn === "body" || s.hlIn === "result" || s.hlIn === "comments" ? s.hlIn : undefined,
    hlSeen: flag(s.hlSeen),
    nodeTab: parsePanelTab(s.nodeTab),
    ...parseFilterSearch(s),
  }),
  component: ProjectPage,
});

const hops = (d: Depth | undefined) => (d === "all" ? Infinity : (d ?? 2));

// The search without its filter params, and so without the visit marks
// that only mean something beside a search.
function withoutFilterParams(s: Search): Search {
  const out = { ...s };
  for (const k of filterParams) delete out[k];
  return out;
}

// The search without filter mode, any filter param, or a search visit's
// marks.
function withoutFilter(s: Search): Search {
  const out = withoutFilterParams(s);
  delete out.filter;
  delete out.hlIn;
  delete out.hlSeen;
  return out;
}

// The address a focus on node n produces from the address s, before any
// search visit's marks: in filter mode the search stays (console#125),
// outside it the filter goes. The whole project has no tabs, so clearing
// the focus drops the tab, and a node focused from the search alone starts
// on Body; a walk from one focus to the next keeps the tab, as it does
// without a search. A node reference's link (console#141) points
// here, and focusNumber starts from it.
// No n clears the focus, and with it the tab.
function focusSearch(s: Search, n: number | undefined): Search {
  const out: Search = s.filter ? { ...s, focus: n } : { ...withoutFilter(s), focus: n };
  delete out.hlIn;
  delete out.hlSeen;
  if (!n || (s.filter && !s.focus)) delete out.nodeTab;
  return out;
}

// Inputs that take no typed text: a key press on one is not typing.
const untyped = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

// Whether a key press belongs to a field being typed in.
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    t.tagName === "TEXTAREA" ||
    t.tagName === "SELECT" ||
    (t instanceof HTMLInputElement && !untyped.has(t.type)));

function ProjectPage() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data, error, isPending, dataUpdatedAt } = useProjectGraph(slug);
  // Every node's comments, and every done node's result, are read beside
  // the graph by one per-node read, only while the search includes them and
  // there is something to search for (console#123).
  const textsScope =
    (search.q ?? "").trim() !== "" ? nodeTextsScope({ comments: !!search.qComments, result: !!search.qResult }) : "off";
  const wantTexts = textsScope !== "off";
  const textsRead = useNodeTexts(slug, data?.nodes, textsScope);
  // Texts that are wanted but not read, still or after a failure: a word
  // only in a comment or result can't match, so the count says so. A failed
  // read's old texts aren't searched; they stopped being current.
  const textsState = !wantTexts ? undefined : textsRead.isError ? "failed" : textsRead.isPending ? "loading" : undefined;
  const texts = wantTexts && !textsRead.isError ? textsRead.data : undefined;
  const textsNoun = search.qComments && search.qResult ? "comments and results" : search.qResult ? "results" : "comments";

  const graph = useMemo(() => (data ? buildGraph(data.nodes, data.edges) : undefined), [data]);
  const byNumber = useMemo(() => {
    const m = new Map<number, Node>();
    for (const n of data?.nodes ?? []) m.set(Number(n.number), n);
    return m;
  }, [data]);
  // The filter applies whenever the address carries one, filter mode open or
  // not: a shared link applies on a phone, where the panel is hidden.
  const filter = useMemo(() => filterFromSearch(search), [search]);
  const filtering = !isEmpty(filter);
  const open = !!search.filter;
  // A focus in filter mode keeps the search (console#125): the canvas draws
  // the focus's neighborhood, and the filter dims and highlights inside it.
  const focusNode = search.focus ? byNumber.get(search.focus) : undefined;
  const focus = focusNode?.id;
  const closedWanted = !!search.closed || (filtering && showsClosed(filter));

  const ids = useMemo(
    () =>
      graph
        ? visibleIds(graph, {
            focus,
            up: hops(search.up),
            down: hops(search.down),
            showClosed: closedWanted,
            showIsolated: !!focus || !!search.isolated,
          })
        : new Set<string>(),
    [graph, focus, search.up, search.down, closedWanted, search.isolated],
  );
  // "Group by epic" boxes every epic. With it off, a focused epic is still
  // drawn as the box of its own work (console#60); the rest stays flat.
  const grouping = useMemo(() => {
    if (!graph) return undefined;
    if (!search.flat) return groupByParent(graph, ids);
    if (focus && graph.children.has(focus)) return groupByParent(graph, ids, focus);
    return undefined;
  }, [graph, ids, search.flat, focus]);
  const lit = useMemo(
    () =>
      graph && filtering
        ? filterHits(grouping?.ids ?? ids, filter, { graph, texts }, grouping?.boxes)
        : undefined,
    [graph, filtering, filter, grouping, ids, texts],
  );
  // The nodes the search text matches on its own, drawn or not, as a filter
  // chip counts the nodes with its value (console#148). Unknown while the
  // texts it searches are unread.
  const textMatchCount = useMemo(() => {
    const query = filter.text.query.trim();
    if (!graph || query === "" || textsState) return undefined;
    return [...graph.nodes.values()].filter((n) => searchText(n, { ...filter.text, query }, texts)).length;
  }, [graph, filter, texts, textsState]);
  // The camera fits a settled filter's hits (console#65). The text reaches
  // the address only once typing pauses, so the key changes once per
  // settled query; it names the project too, so another project's same
  // filter is a new one. While comments or results load the hits aren't settled yet.
  // Hits count as fitted only once the canvas has fitted them, and a
  // request still waiting for its layout is dropped when the next settled
  // filter asks for nothing.
  const hitsFitState = useRef<HitsFitState>({ key: "", hits: "" });
  const [fitHits, setFitHits] = useState<{ key: string; ids: string[] }>();
  const fitHitsRef = useRef(fitHits);
  fitHitsRef.current = fitHits;
  const filterKey = filtering ? `${slug}?${new URLSearchParams(filterToSearch(filter) as Record<string, string>).toString()}` : "";
  useEffect(() => {
    if (!lit) {
      // The filter stopped applying: no fit waits any more, and the next
      // filter is a new one, measured against the hits last fitted.
      hitsFitState.current = { ...hitsFitState.current, key: "" };
      setFitHits(undefined);
      return;
    }
    // A focus moves the camera as a focus does, search or none
    // (console#125): while a node is focused, the hits never steer it, and
    // the filter counts as settled, so refocusing within the same search
    // (or the comments and results arriving) isn't a new filter to fit.
    if (focus) {
      hitsFitState.current = { ...hitsFitState.current, key: filterKey };
      setFitHits(undefined);
      return;
    }
    if (textsState === "loading") return;
    const last = hitsFitState.current;
    const { state, fit } = nextHitsFit(last, filterKey, lit.hits);
    if (state === last) return;
    hitsFitState.current = { key: state.key, hits: last.hits };
    setFitHits(fit ? { key: filterKey, ids: fit } : undefined);
  }, [lit, filterKey, textsState, focus]);
  const onHitsFitted = (key: string) => {
    const asked = fitHitsRef.current;
    if (asked?.key === key) hitsFitState.current = { ...hitsFitState.current, hits: asked.ids.join(",") };
  };
  // The results list (console#64): the drawn hits in the canvas's reading
  // order, and the hits a view toggle keeps off the canvas, by toggle.
  const [order, setOrder] = useState<string[]>([]);
  const results = useMemo(() => (graph && lit ? orderHits(lit.hits, order, graph) : []), [graph, lit, order]);
  // With a node focused in search, the list still names the project-wide
  // hits (console#125): what the search draws without the focus. Those
  // outside the focus's neighborhood can't be located; they're listed apart.
  const searchDrawn = useMemo(() => {
    if (!graph || !open || !filtering || !focus) return undefined;
    const shown = visibleIds(graph, { up: 0, down: 0, showClosed: closedWanted, showIsolated: !!search.isolated });
    return search.flat ? shown : groupByParent(graph, shown).ids;
  }, [graph, open, filtering, focus, closedWanted, search.isolated, search.flat]);
  const outside = useMemo(() => {
    if (!graph || !searchDrawn) return [];
    const drawnNow = grouping?.ids ?? ids;
    const num = (id: string) => Number(graph.nodes.get(id)?.number ?? 0);
    return [...searchDrawn]
      .filter((id) => !drawnNow.has(id) && matches(graph.nodes.get(id)!, filter, { graph, texts }))
      .sort((a, b) => num(a) - num(b));
  }, [graph, searchDrawn, grouping, ids, filter, texts]);
  const hidden = useMemo(() => {
    if (!graph || !open || !filtering) return undefined;
    const drawnNow = grouping?.ids ?? ids;
    const undrawn = [...graph.nodes.values()]
      .filter((n) => !drawnNow.has(n.id) && !searchDrawn?.has(n.id) && matches(n, filter, { graph, texts }))
      .map((n) => n.id);
    if (undrawn.length === 0) return { done: [], unconnected: [], both: [] };
    // What turning on Show done alone would draw. Closed nodes a state
    // filter already draws aren't kept off by Show done.
    const shown = visibleIds(graph, { up: 0, down: 0, showClosed: true, showIsolated: !!search.isolated });
    const withDone = search.flat ? shown : groupByParent(graph, shown).ids;
    return hiddenBy(undrawn, (id) => !closedWanted && isClosed(graph.nodes.get(id)), withDone);
  }, [graph, open, filtering, grouping, ids, searchDrawn, search.flat, search.isolated, closedWanted, filter, texts]);
  // The node the canvas was last centered on from the list. Camera position
  // isn't address state, so neither is this; it goes with filter mode.
  const [located, setLocated] = useState<{ id: string; key: number }>();
  // The row under the pointer and the row with keyboard focus, whose node
  // the canvas points out, the pointer's first: a filter result's, or any
  // node row in the side panel's lists (console#110).
  const [hovered, setHovered] = useState<string>();
  const [focusedRow, setFocusedRow] = useState<string>();
  // Opening or closing filter mode, or focusing another node, swaps the
  // panel's rows for others, and a row that unmounts sends no leave or blur.
  useEffect(() => {
    if (!open) setLocated(undefined);
    setHovered(undefined);
    setFocusedRow(undefined);
  }, [open, focus]);
  const drawnHit = (id: string | undefined) => (id && lit?.hits.has(id) ? id : undefined);
  // A row's node can be previewed only while it is drawn: in filter mode,
  // as a hit; otherwise, as any card or box on the canvas. A row can go, or
  // its node leave the canvas, while it is hovered or focused (the filter
  // changes, a refresh drops it, a view toggle hides it), and then no leave
  // or blur event comes: so each counts only while its node still is.
  const drawnNow = grouping?.ids ?? ids;
  // With a node focused, its panel's rows preview any drawn card, as
  // without a search.
  const hitsOnly = open && !focus;
  const previewable = (id: string | undefined) => (hitsOnly ? drawnHit(id) : id && drawnNow.has(id) ? id : undefined);
  const previewed = previewable(hovered) ?? previewable(focusedRow);
  // And once gone, they're forgotten: the row coming back later (typed back,
  // matching again, drawn again) mustn't bring a preview with it the pointer
  // or the keyboard has long since left.
  useEffect(() => {
    const still = (id: string) => (hitsOnly ? !!lit?.hits.has(id) : drawnNow.has(id));
    if (hovered && !still(hovered)) setHovered(undefined);
    if (focusedRow && !still(focusedRow)) setFocusedRow(undefined);
  }, [hitsOnly, lit, drawnNow, hovered, focusedRow]);
  const rowPreview = useMemo(() => ({ onHover: setHovered, onFocusRow: setFocusedRow }), []);
  // Locating takes the camera from the filter's hits, as a user's own move
  // would: a hits fit still to come for this filter (waiting on comments or results,
  // or on a layout that draws every hit) is dropped, and the filter counts
  // as settled, so it doesn't pull the camera away once it would land.
  const locate = (id: string) => {
    hitsFitState.current = { ...hitsFitState.current, key: filterKey };
    setFitHits(undefined);
    setLocated((l) => ({ id, key: (l?.key ?? 0) + 1 }));
  };
  const showHidden = (by: HiddenBy) =>
    set({ closed: by === "unconnected" ? search.closed : true, isolated: by === "done" ? search.isolated : true });
  const chain = useMemo(() => (graph && focus ? longestOpenChain(graph, focus) : []), [graph, focus]);
  // Another node in the panel starts at its top, however far down the last
  // one was read (console#58): on a change of the focused id, to or from
  // the whole project included, and so on Back and Forward too. A refresh
  // of the same node keeps the reader's place.
  const panelRef = useRef<HTMLElement>(null);
  // Its width, dragged and snapped (console#36): a per-device preference.
  const panelWidth = usePanelWidth();
  useLayoutEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
  }, [focus]);
  const chainKeys = useMemo(() => chainEdges(chain), [chain]);
  // The legend is drawn over the canvas; the canvas fits clear of it.
  const legendRef = useRef<HTMLDivElement>(null);
  // What the user chose to draw. The canvas refits when it changes, and
  // only then: a refresh that adds a node keeps the user's pan and zoom.
  // Closed nodes a filter brings in or takes out don't change the view:
  // the filter's hits steer the camera then (console#65), and closing the
  // filter leaves it where it is.
  const view = [slug, focus, search.up, search.down, search.closed, search.isolated, search.flat].join("|");

  const set = (patch: Partial<Search>) => void navigate({ search: (s) => ({ ...s, ...patch }) });
  // The focused node's panel opens at its first match only for a focus
  // that arrived in search (following a hit, a link or a reload of one,
  // Back to one): a search opened over a focus (console#132), or a focus
  // that turns into a hit as the reader types, is marked but scrolls
  // nothing, so the panel stays at the text box being typed in. A result's
  // match line double-clicked asks for the opening, on the focused node
  // too.
  const arrivalKey = `${slug}#${focus ?? ""}`;
  const [arrivedAt, setArrivedAt] = useState(arrivalKey);
  const [arrivedInSearch, setArrivedInSearch] = useState(open);
  if (arrivedAt !== arrivalKey) {
    setArrivedAt(arrivalKey);
    setArrivedInSearch(open);
  }
  // The reader's first change to the search (an explicit open, typing, a
  // toggle, a facet, reset) spends the arrival's opening: editing never
  // scrolls the panel, whether or not the node was a hit before. Back to a
  // search on the same focus then opens nothing either; another focus, or
  // a reload, arrives again.
  const spendArrival = () => setArrivedInSearch(false);
  // A match line asked again where the address already points (the same
  // node, the same field) counts here: the same visit opens anew. Another
  // line or another node is a new visit already (console#132).
  const [asks, setAsks] = useState(0);
  // Focusing a node in filter mode keeps the search open, filter and all
  // (console#125): the canvas draws the focus's neighborhood with the
  // filter applied inside it, and the panel shows the search folded above
  // the node. Each focus is a history entry, so Back returns to the one
  // before, or to the search with none. Pending text is written first.
  // Outside filter mode (below md, a shared link's filter) a focus leaves
  // the filter, as it always has.
  // Where the reader asked the match to open (a result's body or comment
  // line) is kept only for a hit of the whole filter: a highlight marks a
  // hit (console#84).
  const focusNumber = (n: number | undefined, at?: MatchedIn) => {
    // Asked again where the address already says (the same node, the same
    // field): the visit is the same, so the ask itself opens it anew.
    let again = false;
    void flushText().then(async () => {
      // After the flush, which spends the arrival: this ask restores it.
      if (at) setArrivedInSearch(true);
      await navigate({
        search: (s) => {
          const target = n ? byNumber.get(n) : undefined;
          const hit = !!graph && !!target && matches(target, filterFromSearch(s), { graph, texts });
          // The tab follows focusSearch's rule: a node focused from the
          // search alone starts on Body unless a match opens another.
          const out = focusSearch(s, n);
          if (s.filter && at && hit && (s.q ?? "").trim() !== "") out.hlIn = at;
          again = !!out.hlIn && s.focus === n && s.hlIn === out.hlIn;
          return out;
        },
      });
      if (again) setAsks((k) => k + 1);
    });
  };
  const focusOn = (id: string | undefined, at?: MatchedIn) => {
    const n = id ? graph?.nodes.get(id) : undefined;
    focusNumber(n ? Number(n.number) : undefined, at);
  };
  // The tab is in the address (a reload or a shared link keeps it), but
  // switching tabs replaces the history entry rather than adding one: Back
  // goes to the node before, on the tab last left there, not through every
  // tab looked at on this one.
  // A pick while the search is open is marked (hlSeen), so Back or a reload
  // of this entry shows the reader's tab, not the match's again. Whether
  // the node is a hit yet doesn't matter: a match only in a comment is
  // known once the project's comments are read, and a tab picked before
  // that is still the reader's.
  const setTab = (tab: PanelTab, picked = false) =>
    void navigate({
      search: (s) => ({ ...s, nodeTab: tab === "body" ? undefined : tab, hlSeen: s.filter && (s.q ?? "").trim() !== "" && (picked || s.hlSeen) ? true : undefined }),
      replace: true,
    });
  // Asking for the cursor in the filter panel: set by an explicit open (the
  // button, "/": the text box; a label tag: the Labels box), taken once by
  // the panel. Coming back to filter mode by Back doesn't move the cursor.
  const [cursor, setCursor] = useState(0);
  const wantCursor = useRef<CursorTarget | undefined>(undefined);
  const takeCursor = () => {
    const want = wantCursor.current;
    wantCursor.current = undefined;
    return want;
  };
  // Text typed but not yet in the address (the text box's debounce).
  const pendingText = useRef<string | undefined>(undefined);
  // Writes pending text into the current history entry before a navigation
  // that adds a history entry (a focus, an open, closing), so Back to this entry
  // keeps it.
  const flushText = async () => {
    const text = pendingText.current;
    pendingText.current = undefined;
    if (text === undefined || !open) return;
    // Typed text is a change to the search, as through editFilter.
    spendArrival();
    await navigate({
      replace: true,
      search: (s) => {
        const f = filterFromSearch(s);
        f.text.query = text;
        return { ...withoutFilterParams(s), ...filterToSearch(f) };
      },
    });
  };
  // An explicit open: the cursor goes to the text box (or `at`), and the
  // search opens over what is shown (console#132). A focus stays, with its
  // tab and neighborhood, and the canvas doesn't move: the search is
  // applied inside the neighborhood and the results list names the hits
  // outside it, as after following a hit (console#125). Folded for this
  // focus, the search unfolds for it (the cursor asks to), leaving the
  // stored fold alone.
  // `edit`, if given, changes the filter as it opens, or as it stands if the
  // search is open already: a way in with a filter in hand. Text still
  // typing is written into the entry left first, so Back keeps it.
  // `unfocus` opens over the whole project instead: the focus and its tab
  // clear, as "clear focus" does, and a search unfolded for the focus, or
  // asked to unfold by the cursor, stays unfolded past it without writing
  // the stored fold (console#131).
  const askCursor = (at: CursorTarget) => {
    wantCursor.current = at;
    setCursor((k) => k + 1);
  };
  const openFilter = (edit?: (f: GraphFilter) => void, { at = "text", unfocus = false }: { at?: CursorTarget; unfocus?: boolean } = {}) => {
    askCursor(at);
    spendArrival();
    if (open && !edit && !unfocus) return;
    if (unfocus) setCarryTo(`${slug}#`);
    void flushText().then(() =>
      navigate({
        // A filter the address already applies (a shared link, or the
        // search open) is kept; with none, the search starts empty: closing
        // cleared the last one (console#126), and Back is the way to it.
        search: (s) => {
          const f = filterFromSearch(s);
          edit?.(f);
          // Edited in place, the search keeps the panel's opening at its
          // match (hlIn, hlSeen), as editFilter does; an open from closed,
          // or over the whole project, has none.
          const out: Search = { ...(s.filter && !unfocus ? withoutFilterParams(s) : withoutFilter(s)), filter: true, ...filterToSearch(f) };
          if (unfocus) {
            delete out.focus;
            delete out.nodeTab;
          }
          return out;
        },
      }),
    );
  };
  // A label tag in the focused panel (console#131), the cursor to the
  // Labels box. A click asks what else carries that label, across the
  // project: the focus clears and the search starts over on that label
  // alone, whatever it held. Shift adds instead, keeping the focus: open,
  // the label is included alongside what is chosen (switched from
  // excluded, or left be if included); closed, the search opens on that
  // label alone. Either way, one history entry at most, and Back returns to
  // what was there.
  const filterByLabel = (label: string, add: boolean) => {
    const only = (f: GraphFilter) => {
      Object.assign(f, emptyFilter());
      setMode(f.labels, label, "include");
    };
    if (!add) return openFilter(only, { at: "labels", unfocus: true });
    if (!open) return openFilter(only, { at: "labels" });
    openFilter(modeOf(filter.labels, label) === "include" ? undefined : (f) => setMode(f.labels, label, "include"), { at: "labels" });
  };
  // Closing clears the whole filter (console#126): text, facets, the
  // Include toggles and the labels mode all leave the address, so reopening
  // starts empty. It adds a history entry, and pending text is written into
  // the one it leaves, so Back returns to the search as it was. Closing
  // keeps the focus, if there is one (console#125): what is left is
  // exactly a focus without a search, its panel and the camera where they
  // were. Without one, the whole project.
  const closeFilter = () =>
    void flushText().then(() =>
      navigate({
        search: (s) => {
          const out: Search = withoutFilter(s);
          if (!out.focus) delete out.nodeTab;
          return out;
        },
      }),
    );
  // Reset drops text still waiting to reach the address, too.
  const [cancelText, setCancelText] = useState(0);
  const dropText = () => {
    pendingText.current = undefined;
    setCancelText((k) => k + 1);
  };
  const resetFilter = () => {
    dropText();
    editFilter((f) => Object.assign(f, emptyFilter()));
  };
  const clearText = () => {
    dropText();
    editFilter((f) => (f.text.query = ""));
  };
  // Changes the filter from the address as it stands when the navigation
  // runs, so a debounced text change never undoes a click made meanwhile.
  const editFilter = (edit: (f: GraphFilter) => void, replace = false) => {
    spendArrival();
    void navigate({
      replace,
      search: (s) => {
        const f = filterFromSearch(s);
        edit(f);
        return { ...withoutFilterParams(s), filter: true, ...filterToSearch(f) };
      },
    });
  };
  // "/" opens filter mode and puts the cursor in its text box (not while
  // typing elsewhere); Escape closes it. Cmd/Ctrl+F stays the browser's.
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  keys.current = (e) => {
    // An input method composing text, or a control that already used the
    // key (Escape closing a menu), keeps it.
    if (e.isComposing || e.defaultPrevented) return;
    // No filter mode below md, where the side panel is hidden: "/" from a
    // hardware keyboard on a phone would open it unseen.
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) && window.matchMedia("(min-width: 48rem)").matches) {
      e.preventDefault();
      openFilter();
    } else if (e.key === "Escape" && open) {
      closeFilter();
    }
  };
  // A focus in search folds the search to its header (console#125), over
  // the stored fold, which it leaves alone: the reader may unfold it for
  // this focus, and another focus folds it again. Without a focus, the
  // stored fold applies, except that a focus cleared while its search was
  // unfolded leaves it unfolded (console#132): the reader may be typing in
  // it. That lasts until the search closes, another node is focused, or
  // the reader folds it, and the stored fold is never written.
  const foldKey = `${slug}#${search.focus ?? ""}`;
  const [unfolded, setUnfolded] = useState(false);
  const [unfoldedAt, setUnfoldedAt] = useState(foldKey);
  const [carried, setCarried] = useState(false);
  // An open that clears the focus (a label tag, console#131) carries the
  // unfold its cursor asks for to the address it goes to, folded there or
  // not: the reader asked for the search, not for the stored fold to change.
  const [carryTo, setCarryTo] = useState<string | undefined>(undefined);
  if (unfoldedAt !== foldKey) {
    setUnfoldedAt(foldKey);
    setCarried(open && !search.focus && ((unfoldedAt.startsWith(`${slug}#`) && (unfolded || carried)) || carryTo === foldKey));
    setCarryTo(undefined);
    setUnfolded(false);
  }
  if (carried && !open) setCarried(false);
  const searchFold: [boolean, () => void] | undefined = open && focusNode ? [!unfolded, () => setUnfolded((u) => !u)] : undefined;
  // The search's sticky header, measured: the results' headings and a
  // focused node's sticky parts stick below it (console#125). Rounded down,
  // as every sticky offset in the panel is, so the next sticky part tucks
  // under a fraction of a pixel rather than leaving a seam that what
  // scrolls beneath shows through.
  const [searchHead, setSearchHead] = useState(0);
  const searchHeadRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => setSearchHead(Math.floor(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el, { box: "border-box" });
    return () => {
      ro.disconnect();
      setSearchHead(0);
    };
  }, []);
  // The focused node's panel highlights the live search (console#125), and
  // only on a hit of the whole filter, as everywhere (console#84).
  const query = (search.q ?? "").trim() !== "" ? search.q : undefined;
  const panelSearch: PanelSearch | undefined =
    open && query && focus && lit?.hits.has(focus)
      ? { query, body: filter.text.body, result: filter.text.result, comments: filter.text.comments, in: search.hlIn, seen: !!search.hlSeen, opens: arrivedInSearch, asks }
      : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current?.(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    // Every node this graph draws is in this project: references show as
    // "#12" (NodeRef, console#99).
    <GraphProjectContext.Provider value={slug}>
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2.5 md:px-5">
        <div className="flex items-baseline gap-2">
          <Link to="/projects" className="text-lg font-semibold text-muted hover:text-text">Projects</Link>
          <span className="text-lg text-faint">/</span>
          <ProjectSwitcher slug={slug} />
          <span className="text-xs text-faint">blocking graph, from skift</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs">
          <FindNode onFind={focusNumber} />
          {focus && (
            <>
              <DepthPicker label="waits on" value={search.up ?? 2} onChange={(d) => set({ up: d === 2 ? undefined : d })} />
              <DepthPicker label="waited on by" value={search.down ?? 2} onChange={(d) => set({ down: d === 2 ? undefined : d })} />
            </>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-muted">
            <input type="checkbox" checked={!search.flat} onChange={(e) => set({ flat: e.target.checked ? undefined : true })} />
            group by epic
          </label>
          {!focus && (
            <label className="flex cursor-pointer items-center gap-1.5 text-muted">
              <input type="checkbox" checked={!!search.isolated} onChange={(e) => set({ isolated: e.target.checked ? true : undefined })} />
              show unconnected
            </label>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-muted">
            <input type="checkbox" checked={!!search.closed} onChange={(e) => set({ closed: e.target.checked ? true : undefined })} />
            show done
          </label>
          {filtering && lit && (
            <span data-testid="filter-chip" className={cn("flex items-center gap-1.5 rounded-md border border-accent/50 px-2 py-0.5 text-text", open && "md:hidden")}>
              Filtered ·{" "}
              {textsState === "loading"
                ? `loading ${textsNoun}…`
                : `${lit.hits.size} match${lit.hits.size === 1 ? "" : "es"}${textsState === "failed" ? `, ${textsNoun} unread` : ""}`}{" "}
              ·
              <button onClick={closeFilter} className="text-accent hover:underline">
                clear
              </button>
            </span>
          )}
          {/* No side panel below md, so no filter mode either. */}
          <button
            data-testid="filter-toggle"
            onClick={open ? closeFilter : () => openFilter()}
            aria-pressed={open}
            aria-label="Find"
            title="Find (/)"
            className={cn(
              "hidden items-center rounded-md border p-1.5 md:flex",
              open ? "border-accent bg-accent/15 text-text" : "border-border text-muted hover:text-text",
            )}
          >
            <SearchIcon className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {error ? (
            <Centered>skift could not be read: {error.message}</Centered>
          ) : isPending || !graph ? (
            <Centered>Loading {slug}…</Centered>
          ) : ids.size === 0 ? (
            <Centered>Nothing to draw with these filters. Tick "show done" or "show unconnected" to see more.</Centered>
          ) : (
            <GraphCanvas
              graph={graph}
              ids={ids}
              grouping={grouping}
              focus={focus}
              chain={chainKeys}
              onSelect={(id) => focusOn(id === focus ? undefined : id)}
              overlays={[legendRef, panelWidth.tabRef]}
              view={view}
              project={slug}
              dimmed={lit?.dimmed}
              hits={lit?.hits}
              fitHits={fitHits}
              onHitsFitted={onHitsFitted}
              steer={!focus}
              highlight={search.q}
              highlightBody={filter.text.body}
              locate={located}
              onOrder={setOrder}
              preview={previewed}
            />
          )}
          <Legend ref={legendRef} />
        </div>
        {graph && (
          <PanelFrame panel={panelWidth}>
          {/* A column: the content, then the footer (console#118), which
              sticks to the panel's bottom while the content scrolls under
              it and sits at the bottom when there is little to show. The
              panel stays the one scroll container everything measures; its
              bottom scroll padding keeps a match scrolled into view from
              landing under the footer. */}
          <aside
            ref={panelRef}
            id="graph-panel"
            data-testid="graph-panel"
            data-graph-panel
            className="@container flex h-full w-full flex-col overflow-y-auto scroll-pb-10 border-l border-border bg-surface"
          >
            <div className="shrink-0">
            <CollapsedSections>
            <RowPreview.Provider value={rowPreview}>
            {open && (
              // No box (display: contents), so the search's header sticks
              // past it, over the focused node's panel too.
              <div className="contents" style={{ "--panel-head": `${searchHead}px` } as CSSProperties}>
                <CarriedUnfold carried={carried && !searchFold} onEnd={() => setCarried(false)}>
                  {(carriedFold) => (
                    <FilterPanel
                      graph={graph}
                      filter={filter}
                      hits={lit?.hits.size}
                      texts={textsState}
                      textMatches={textMatchCount}
                      drawn={(grouping?.ids ?? ids).size}
                      cursor={cursor}
                      takeCursor={takeCursor}
                      pendingText={pendingText}
                      onEdit={editFilter}
                      cancelText={cancelText}
                      onReset={resetFilter}
                      onClearText={clearText}
                      onClose={closeFilter}
                      fold={searchFold ?? carriedFold}
                      headRef={searchHeadRef}
                    />
                  )}
                </CarriedUnfold>
                {lit && hidden && !searchFold?.[0] && (
                  <Section id="results" title={matchesTitle(lit.hits.size + outside.length + hidden.done.length + hidden.unconnected.length + hidden.both.length)}>
                    <FilterResults
                      graph={graph}
                      filter={filter}
                      hits={results}
                      outside={outside}
                      focused={focusNode && `#${focusNode.number}`}
                      hidden={hidden}
                      texts={texts}
                      current={drawnHit(located?.id)}
                      onLocate={locate}
                      onOpen={(id, at) => focusOn(id, at)}
                      onHover={setHovered}
                      onFocusRow={setFocusedRow}
                      onShow={showHidden}
                      onReset={resetFilter}
                    />
                  </Section>
                )}
                {/* Where the search ends and the focused node begins. It
                    sticks under the search's header once scrolled to, the
                    node's sticky parts below it, so it keeps its height. */}
                {focusNode && (
                  <div
                    data-testid="search-focus-divider"
                    className="sticky z-20 border-b border-border bg-surface-3"
                    style={{ top: searchHead, height: DIVIDER }}
                  />
                )}
              </div>
            )}
            {focusNode ? (
              <FocusPanel
                graph={graph}
                node={focusNode}
                chain={chain}
                onFocus={focusOn}
                search={panelSearch}
                tab={search.nodeTab}
                onTab={setTab}
                onLabel={filterByLabel}
                beforeLeave={flushText}
                top={open ? searchHead + DIVIDER : 0}
              />
            ) : (
              !open && <SummaryPanel graph={graph} shown={(grouping?.ids ?? ids).size} onFocus={focusOn} />
            )}
            </RowPreview.Provider>
            </CollapsedSections>
            </div>
            <PanelFooter read={dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : "—"} />
          </aside>
          </PanelFrame>
        )}
      </div>
    </div>
    </GraphProjectContext.Provider>
  );
}

// The band between the search and the focused node (console#125), in px.
const DIVIDER = 8;

// The results list's heading: every match, drawn or hidden by a view toggle,
// so the hidden lines below it account for the rows it doesn't show.
const matchesTitle = (n: number) => `${n} match${n === 1 ? "" : "es"}`;

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-faint">{children}</div>;
}

// The project name in the header: click it to jump to another project,
// typing to narrow the list (console#100). The address of the new project
// starts clean: this one's focus, filter and toggles name its own nodes.
// The list is read once when the page opens, so typing and Enter work at
// once, then kept up to date only while the switcher is open: closed, it
// would be read again on every change the stream reports, for nothing on
// screen. Opening shows what was read and refreshes it if it went stale.
function ProjectSwitcher({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { data, error } = useProjects({ live: open });
  const items: SwitcherItem[] = (data?.projects ?? []).map((p) => ({
    key: p.slug,
    text: [p.slug, p.title],
    current: p.slug === slug,
    label: (
      // A slug too long for the row is cut short (it keeps the row; the
      // title then gets what is left, possibly nothing).
      <span className="flex min-w-0 items-baseline gap-2">
        <span title={p.slug} className="mono max-w-full shrink-0 truncate text-accent">{p.slug}</span>
        <span className="min-w-0 truncate text-text">{p.title}</span>
      </span>
    ),
  }));
  return (
    <Switcher
      heading
      onOpenChange={setOpen}
      label="Switch project"
      placeholder={slug}
      empty="No project matches"
      // A list already read stays up through a failed refresh.
      status={data ? undefined : error ? `skift could not be read: ${error.message}` : "Loading…"}
      value={<span className="text-lg font-semibold">{slug}</span>}
      items={items}
      onSelect={(to) => void navigate({ to: "/projects/$slug", params: { slug: to }, search: {} })}
    />
  );
}

function FindNode({ onFind }: { onFind: (n: number) => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(value.replace(/^.*#/, ""));
        if (Number.isInteger(n) && n > 0) onFind(n);
        setValue("");
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="focus #…"
        className="mono w-24 rounded-md border border-border bg-surface px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
    </form>
  );
}

function DepthPicker({ label, value, onChange }: { label: string; value: Depth; onChange: (d: Depth) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-muted">{label}</span>
      <div className="flex rounded-md border border-border">
        {depths.map((d) => (
          <button
            key={d}
            onClick={() => onChange(d)}
            className={cn("mono px-1.5 py-0.5", value === d ? "bg-surface-3 text-text" : "text-faint hover:text-text")}
          >
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}

function Legend({ ref }: { ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} data-testid="graph-legend" className="pointer-events-none absolute top-3 left-3 flex gap-3 rounded-md border border-border bg-surface/90 px-2.5 py-1.5 text-[11px]">
      {nodeStates.map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <StateIcon state={s} />
          <span className="text-muted">{s}</span>
        </span>
      ))}
      <span className="flex items-center gap-1.5 whitespace-nowrap text-muted">
        <span className="h-0.5 w-4 bg-accent" /> longest open chain
      </span>
    </div>
  );
}

// Where a node row in the side panel reports the pointer and keyboard
// focus, so the canvas previews its card as a filter result's does
// (console#110). The route's state, shared with the filter results.
const RowPreview = createContext<{ onHover: (id: string | undefined) => void; onFocusRow: (id: string | undefined) => void } | undefined>(undefined);

function NodeLink({ graph, id, onFocus, extra }: { graph: ProjectGraph; id: string; onFocus: (id: string) => void; extra?: ReactNode }) {
  const preview = useContext(RowPreview);
  // Whether this row set the hover or the keyboard preview and hasn't let it
  // go. A row can leave its list while its node stays drawn (another
  // blocker appears, the ranking moves), and an unmounted row sends no
  // leave or blur: so it lets go of what it set itself. Per row, not per
  // node, since one node can be listed in several sections.
  const owns = useRef({ hover: false, focus: false });
  useEffect(() => {
    const own = owns.current;
    return () => {
      if (own.hover) preview?.onHover(undefined);
      if (own.focus) preview?.onFocusRow(undefined);
    };
  }, [preview]);
  const n = graph.nodes.get(id);
  if (!n) return null;
  const state = nodeState(n);
  return (
    <button
      onClick={() => onFocus(id)}
      onMouseEnter={() => {
        owns.current.hover = true;
        preview?.onHover(id);
      }}
      onMouseLeave={() => {
        owns.current.hover = false;
        preview?.onHover(undefined);
      }}
      // Keyboard focus only, as in the filter results: a click's preview
      // ends with the pointer.
      onFocus={(e) => {
        if (!e.currentTarget.matches(":focus-visible")) return;
        owns.current.focus = true;
        preview?.onFocusRow(id);
      }}
      onBlur={() => {
        owns.current.focus = false;
        preview?.onFocusRow(undefined);
      }}
      data-testid="node-link"
      data-reference={n.reference}
      className="flex w-full items-start gap-2 rounded px-1.5 py-1 text-left hover:bg-surface-2"
    >
      <StateIcon state={state} className="mt-1" />
      <span className="min-w-0 flex-1">
        <NodeRef reference={n.reference} className="text-[11px]" />{" "}
        <span className={cn("text-xs", isClosed(n) ? "text-muted line-through" : "text-text")}>{n.title}</span>
      </span>
      {extra && <span className="mono shrink-0 text-[11px] text-faint">{extra}</span>}
    </button>
  );
}

// The side panel's sticky parts (console#51). The panel scrolls as one
// block; its top block (the focused node's header, or the whole-project
// summary) sticks at the top, and each section's heading sticks just below
// it while its section is in view, until the next section's heading pushes
// it away. The top block's height varies (title, tags, hold), so it is
// measured and handed to the headings as --panel-head.
const stickyTop = "sticky top-0 z-20 border-b border-border bg-surface";

function useStickyHead() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setHeight(el.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  return { ref, style: { "--panel-head": `${height}px` } as CSSProperties };
}

// A section of the side panel. Its heading's height is measured too, so a
// link or button reached by Tab scrolls into view below both sticky parts
// (styles.css, .panel-section-body), not under them. The heading folds the
// section away (console#52): collapsed, its hint and body hide, and a count
// still says what is inside.
// `open`: shown unfolded whatever the reader's fold, while the focused
// node's panel is opening at a search match in it (console#85). Unfolded
// before it is ever drawn folded: unfolding a body Chrome had hidden
// (hidden="until-found") left it painting out of step with the sticky header
// mid-scroll. The panel then keeps the unfold, or lets the fold return.
// While it is open so, a toggle by the reader folds it (whatever their
// stored fold) and ends the opening (`onSettle`): theirs is the last word.
function Section({
  id,
  title,
  count,
  hint,
  open,
  onSettle,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  hint?: string;
  open?: boolean;
  onSettle?: () => void;
  children: ReactNode;
}) {
  const [folded, toggle] = useCollapsed(id);
  const collapsed = folded && !open;
  const body = `panel-section-${id}`;
  const section = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useFoldedBody(bodyRef, collapsed, () => {
    if (collapsed) toggle();
  });
  // Folding a section whose heading is stuck would take its body out from
  // under the reader and leave the heading (and keyboard focus) scrolled
  // off above the panel. So after a fold or an unfold, a section that
  // starts above the sticky header is brought back to sit just under it.
  const toggled = useRef(false);
  useLayoutEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    const el = section.current;
    const panel = el?.closest<HTMLElement>("[data-graph-panel]");
    if (!el || !panel) return;
    const pin = panel.getBoundingClientRect().top + (parseFloat(getComputedStyle(el).getPropertyValue("--panel-head")) || 0);
    const top = el.getBoundingClientRect().top;
    if (top < pin) panel.scrollTop -= pin - top;
  }, [collapsed]);
  const heading = useRef<HTMLElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = heading.current;
    if (!el) return;
    const measure = () => setHeight(el.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  return (
    <section ref={section} data-testid="panel-section" className="border-t border-border first-of-type:border-t-0" style={{ "--section-head": `${height}px` } as CSSProperties}>
      {/* One element for the heading and its hint, so it can stick. The
          toggle is a button inside the h2 (a button may hold only phrasing
          content, and the h2 must stay a heading); the hint stays outside. */}
      <header
        ref={heading}
        data-testid="section-heading"
        data-section={id}
        className="sticky z-10 border-b border-border bg-surface px-3 pt-3 pb-1.5"
        style={{ top: "var(--panel-head, 0px)" }}
      >
        <h2 className="text-[11px] font-semibold tracking-wide text-muted uppercase">
          <CollapseToggle
            collapsed={collapsed}
            onToggle={() => {
              toggled.current = true;
              if (!open) return toggle();
              if (!folded) toggle();
              onSettle?.();
            }}
            controls={body}
            className="px-0.5"
          >
            {title}
            {count !== undefined && ` · ${count}`}
          </CollapseToggle>
        </h2>
        {/* In line with the title, past the chevron. */}
        {hint && !collapsed && <p className="pt-0.5 pr-1.5 pl-[1.125rem] text-[11px] text-faint">{hint}</p>}
      </header>
      {/* Folded, it keeps a box (hidden "until-found" skips only its
          contents), so its padding goes too. */}
      <div ref={bodyRef} id={body} className={cn("panel-section-body px-3", collapsed ? "p-0" : "pt-1.5 pb-3")}>
        {children}
      </div>
    </section>
  );
}

function List({ graph, ids, onFocus, empty }: { graph: ProjectGraph; ids: string[]; onFocus: (id: string) => void; empty: string }) {
  if (ids.length === 0) return <p className="px-1.5 text-xs text-faint">{empty}</p>;
  return (
    <>
      {ids.map((id) => (
        <NodeLink key={id} graph={graph} id={id} onFocus={onFocus} />
      ))}
    </>
  );
}

// A "Waits on" or "Waited on by" list (console#109): nearest first, and a
// node further than one hop says how far, so direct neighbors stand out.
function HeldList({
  graph,
  held,
  onFocus,
  empty,
  name,
}: {
  graph: ProjectGraph;
  held: Held[];
  onFocus: (id: string) => void;
  empty: string;
  // The section's name, so its button says which list it unfolds.
  name: string;
}) {
  // A long tail past the direct neighbors is folded behind "show N more"
  // (console#112). Unfolding is view state for the current focus only: the
  // panel stays mounted as the focus moves (and across projects, whose
  // node numbers repeat), so any change of the focused project and number
  // folds it again, coming back to a node included.
  const { slug } = Route.useParams();
  const { focus } = Route.useSearch();
  const at = `${slug}#${focus ?? ""}`;
  const [open, setOpen] = useState(false);
  const [openAt, setOpenAt] = useState(at);
  if (openAt !== at) {
    setOpenAt(at);
    setOpen(false);
  }
  const { shown, folded } = foldHeld(held);
  // A live update can shrink the list until nothing is folded, which takes
  // the button away: it folds too, so growing again shows it folded.
  if (open && folded.length === 0) setOpen(false);
  // "show fewer" takes the rows above it away: keep it in view, rather than
  // leave the reader far below the list.
  const button = useRef<HTMLButtonElement>(null);
  const folding = useRef(false);
  useLayoutEffect(() => {
    if (open || !folding.current) return;
    folding.current = false;
    button.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  if (held.length === 0) return <p className="px-1.5 text-xs text-faint">{empty}</p>;
  const row = ({ id, hops }: Held) => (
    <NodeLink key={id} graph={graph} id={id} onFocus={onFocus} extra={hops > 1 ? <span data-testid="hops">{hops} hops</span> : undefined} />
  );
  const label = open ? "show fewer" : `show ${folded.length} more`;
  return (
    <>
      {shown.map(row)}
      {open && folded.map(row)}
      {folded.length > 0 && (
        <button
          ref={button}
          type="button"
          data-testid="held-more"
          aria-expanded={open}
          // Both lists can have one: the name says which.
          aria-label={`${name}: ${label}`}
          onClick={() => {
            if (open) folding.current = true;
            setOpen(!open);
          }}
          className="w-full rounded px-1.5 py-1 text-left text-[11px] text-muted hover:bg-surface-2 hover:text-text"
        >
          {label}
        </button>
      )}
    </>
  );
}

// The focused node's header in its two sticky blocks, the name and the
// rest, measured for the headings' offset (--panel-head) and laid out by
// headLayout (stickyHead.ts): clamped when tall, and only the name sticking
// when compact. Measured afresh for each node, since the panel stays
// mounted as the focus moves.
// `top`: where the header sticks, below the search's sticky header when a
// search is open (console#125). The rest of the header sticks at the
// name's height rounded down, so it tucks under the name's clear bottom
// border by a fraction of a pixel instead of leaving a seam the scrolling
// body shows through.
function useNodeHead(nodeId: string, top: number) {
  const topRef = useRef(top);
  topRef.current = top;
  const name = useRef<HTMLDivElement>(null);
  const rest = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState({ name: 0, rest: 0 });
  const [layout, setLayout] = useState<HeadLayout>({ tall: false, compact: false });
  useLayoutEffect(() => {
    const n = name.current;
    const r = rest.current;
    const panel = n?.closest<HTMLElement>("[data-graph-panel]");
    if (!n || !r || !panel) return;
    const measure = () => {
      const now = { name: n.getBoundingClientRect().height, rest: r.getBoundingClientRect().height };
      let hidden = 0;
      for (const c of [...n.querySelectorAll<HTMLElement>("[data-clamp]"), ...r.querySelectorAll<HTMLElement>("[data-clamp]")]) {
        hidden += c.scrollHeight - c.clientHeight;
      }
      setSizes((prev) => (prev.name === now.name && prev.rest === now.rest ? prev : now));
      setLayout((prev) => {
        const next = headLayout(prev, { ...now, hidden, panel: panel.clientHeight - topRef.current });
        return next.tall === prev.tall && next.compact === prev.compact ? prev : next;
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    // Border boxes: padding and borders count toward what sticks.
    ro.observe(n, { box: "border-box" });
    ro.observe(r, { box: "border-box" });
    ro.observe(panel, { box: "border-box" });
    return () => ro.disconnect();
  }, [nodeId]);
  // What sticks at the top, from the panel's top: anything above (`top`),
  // the name, and the rest unless compact.
  const height = top + (layout.compact ? sizes.name : Math.floor(sizes.name) + sizes.rest);
  const style = {
    "--head-top": `${top}px`,
    "--head-name": `${top + Math.floor(sizes.name)}px`,
    "--panel-head": `${height}px`,
  } as CSSProperties;
  return { name, rest, style, height, ...layout };
}

// Where a search result's line asked to open, as the match's field, and a
// match's field as the tab that shows it; the text marked in each opening
// tab (console#108, console#123).
const matchField = { body: "body", result: "result", comments: "comment" } as const satisfies Record<MatchedIn, string>;
const tabOf = { body: "body", result: "result", comment: "comments" } as const satisfies Record<string, PanelTab>;
const openingIn: Partial<Record<PanelTab, string>> = {
  body: '[data-testid="node-body"]',
  result: '[data-testid="node-result"]',
  comments: '[data-testid="comment-body"]',
};

// The search unfolded past its focus (console#132), read inside
// CollapsedSections, where the stored fold lives: shown unfolded while the
// stored fold is folded, and folding it ends the carry, leaving the stored
// fold to show. The stored fold unfolded ends the carry at once.
function CarriedUnfold({ carried, onEnd, children }: { carried: boolean; onEnd: () => void; children: (fold?: [boolean, () => void]) => ReactNode }) {
  const [folded] = useCollapsed("filter");
  // Unfolded, the stored fold ends the carry: a fold the reader makes
  // later (here or in another tab) is theirs to see at once.
  useEffect(() => {
    if (carried && !folded) onEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carried, folded]);
  return children(carried && folded ? [false, onEnd] : undefined);
}

// The live search, while the focused node is one of its hits, for its
// panel to highlight (console#85, console#125): the text and its toggles.
interface PanelSearch {
  query: string;
  body: boolean;
  result: boolean;
  comments: boolean;
  // Where to open at, when the reader said (a search result's body, result
  // or comment line); otherwise the first match outside the title.
  in?: MatchedIn;
  // The reader picked a tab on this history entry (hlSeen): open at
  // nothing, and show their tab over one an opening kept.
  seen?: boolean;
  // Bumped when a match line is asked again where the address already
  // points: the same visit opens anew.
  asks: number;
  // Whether the focus arrived in search, so the panel opens at its match;
  // if not (the search was opened over it, or it became a hit as the
  // reader typed), the match is marked and nothing scrolls (console#132).
  opens: boolean;
}

// The panel's footer (console#118): when the graph was read and how
// skift's stream stands. It sticks to the panel's bottom, and stays one
// line so its height is what the panel's bottom scroll padding allows for:
// a long locale time or a large font cuts it, with the whole as its
// tooltip, rather than wrapping it under content scrolled into view.
function PanelFooter({ read }: { read: string }) {
  const { label } = useStreamState();
  return (
    <div
      data-testid="graph-footer"
      title={`read ${read}, ${label}`}
      className="sticky bottom-0 z-20 mt-auto shrink-0 truncate border-t border-border bg-surface px-4 py-2 text-[10px] text-faint"
    >
      read {read}, <StreamState />
    </div>
  );
}

// What the footer says about skift's stream (console#42): live while it
// holds a position, reconnecting while it is down (changes made meanwhile
// arrive once it is back), unreachable while it has never connected, and
// resynced for a moment after its cursor was refused and everything was
// read again.
function useStreamState() {
  const { ready, stale, resynced } = useSkiftWatchState();
  const state = stale ? (ready ? "reconnecting" : "unreachable") : resynced ? "resynced" : ready ? "live" : "connecting";
  const [label, tone] = {
    reconnecting: ["reconnecting to skift", "text-bad"],
    unreachable: ["can't reach skift, retrying", "text-bad"],
    resynced: ["live, resynced with skift", "text-ok"],
    live: ["live", "text-ok"],
    connecting: ["connecting to skift", ""],
  }[state];
  return { state, label, tone };
}

function StreamState() {
  const { state, label, tone } = useStreamState();
  return (
    <span data-testid="stream-state" data-state={state} className={tone}>
      {label}
    </span>
  );
}

// Node references in the focused node's text, linked (console#141). A
// bare "#7" names a node of this project, and links only if the graph
// holds it; "slug#7" one of a project the console lists, and
// "<org>/slug#7" one in the node's own organization (skift's reads name it
// by id). A plain click on one of this project's focuses it as any focus
// does (onFocus, so focusNumber); one of another project's opens that
// project's page with it focused, once pending search text is written
// (beforeLeave), as a focus writes it.
function useRefLinker(graph: ProjectGraph, node: Node, onFocus: (id: string) => void, beforeLeave: () => Promise<void>): RefLinker {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const router = useRouter();
  const { data: listed } = useProjects();
  const byNumber = useMemo(() => {
    const m = new Map<number, Node>();
    for (const n of graph.nodes.values()) m.set(Number(n.number), n);
    return m;
  }, [graph]);
  const projects = useMemo(() => new Set(listed?.projects.map((p) => p.slug)), [listed]);
  const org = node.orgId;
  const scope = useMemo(() => ({ slug, org, projects }), [slug, org, projects]);
  const links = useCallback((m: NodeRefMatch) => m.slug !== slug || byNumber.has(m.number), [slug, byNumber]);
  return {
    scope,
    links,
    // The focused node, by project and number: following a reference
    // closes every open popover (console#143), into another project's node
    // of the same number too.
    closeKey: `${slug}#${search.focus ?? ""}`,
    target: ({ slug: to, number }) => {
      if (to === slug) {
        const target = byNumber.get(number);
        const current = search.focus === number;
        const go = () => {
          if (!target) return;
          // The text under the pointer is about to change: what arrives
          // there opens no popover until the pointer moves (console#143),
          // as the canvas does when its cards move. Headless Chromium sends
          // no mouseenter for text laid out under a still pointer, so no
          // test shows this; a real browser does send one.
          noteRest();
          onFocus(target.id);
        };
        return {
          href: router.buildLocation({ to: "/projects/$slug", params: { slug }, search: focusSearch(search, number) }).href,
          title: target?.title ?? `${slug}#${number}`,
          current,
          go,
          // Its card's popover, from the graph's own read: hovering fetches
          // nothing (console#143). None for the focused node itself.
          card:
            target && !current ? (
              <NodeSummary node={target} state={nodeState(target)} children={childCount(graph, target.id)} onOpen={go} />
            ) : undefined,
        };
      }
      const location = { to: "/projects/$slug", params: { slug: to }, search: { focus: number } } as const;
      const go = () => {
        noteRest();
        void beforeLeave().then(() => router.navigate(location));
      };
      return {
        href: router.buildLocation(location).href,
        title: `${to}#${number}`,
        current: false,
        go,
        // Read only once its popover opens (console#143).
        card: <OtherProjectSummary reference={`${to}#${number}`} onOpen={go} />,
      };
    },
  };
}

function FocusPanel({
  graph,
  node,
  chain,
  onFocus,
  search,
  tab,
  onTab,
  onLabel,
  beforeLeave,
  top = 0,
}: {
  graph: ProjectGraph;
  node: Node;
  chain: string[];
  onFocus: (id: string | undefined) => void;
  // Writes pending search text, before a reference leaves the page.
  beforeLeave: () => Promise<void>;
  search?: PanelSearch;
  tab?: PanelTab;
  onTab: (tab: PanelTab, picked?: boolean) => void;
  onLabel: (label: string, add: boolean) => void;
  // The height of what sticks above it: the search's header (console#125).
  top?: number;
}) {
  const state = nodeState(node);
  const parent = node.parentId ? graph.nodes.get(node.parentId) : undefined;
  // Everything open on either side, at any depth, through open nodes only
  // (console#109). The header's count is the "Waited on by" list's.
  const blockers = waitsOn(graph, node.id);
  const waiting = waitedOnBy(graph, node.id);
  const frees = unblocks(graph, node.id);
  const behind = waiting.length;
  // Done, or dropped and not a gate: it holds nothing up and waits on
  // nothing, and its Dependency tab says so (console#111). A dropped gate
  // still blocks, and keeps its lists.
  const settledNode = satisfied(node) ? (state === "done" ? "Done" : "Dropped") : undefined;
  // A dropped gate can never be finished: what waits on it, if anything
  // open does, stays blocked unless someone reopens it.
  const deadGate = state === "dropped" && !settledNode;
  const children = graph.children.get(node.id) ?? [];
  // Its children by state, as its popover shows them: a focused node has
  // no popover (console#75), so the panel keeps them (console#104).
  const counts = childCount(graph, node.id);
  // The node in full (body, hold, result, comments), read for this node
  // alone. The graph's own read already has the summary fields, so the
  // header renders at once and the rest fills in.
  const detail = useNodeDetail(node.reference);
  const full = detail.data?.node ?? node;
  const refs = useRefLinker(graph, node, onFocus, beforeLeave);
  const mdRefs = markdownRefs(refs);
  const created = toMs(full.createdAt);
  const result = state === "done" ? detail.data?.result?.body : undefined;
  // The tabs this node has: Result once done (shown while its details load,
  // so a link to it doesn't fall back to Body meanwhile; dropped if they
  // never arrive, as there is nothing it could show, but kept through a
  // failed refresh of a read that did), Children for an epic. Body,
  // Dependency and Comments always.
  const tabs: PanelTab[] = [
    "body",
    ...(state === "done" && !(detail.isError && !detail.data) && (!detail.data || result) ? (["result"] as const) : []),
    ...(children.length > 0 ? (["children"] as const) : []),
    "dependency",
    "comments",
  ];
  const comments = detail.data?.comments ?? [];
  const head = useNodeHead(node.id, top);
  const { tall, compact } = head;
  // Highlights only a hit, as everywhere (highlightsNode): the route passes
  // the live search only while the node is a hit of the whole filter
  // (console#125), and here a hit is a node its text still matches,
  // searching its body, result and comments as the toggles say. The title,
  // the description, the result and the comments' bodies (not their authors
  // or marks) are
  // marked per the same toggles; the reference whole when a term names the
  // node. One match serves the highlight and the opening below.
  const panel = useRef<HTMLDivElement>(null);
  const topRef = useRef(top);
  topRef.current = top;
  const match = useMemo(
    () =>
      search
        ? textMatches(full, search.query, {
            body: search.body,
            result: search.result ? result : undefined,
            comments: search.comments ? comments : undefined,
          })
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [full, result, comments, search?.query, search?.body, search?.result, search?.comments],
  );
  const marked = match?.hit ? search : undefined;
  const markedIn = [
    '[data-testid="node-title"]',
    marked?.body && '[data-testid="node-body"]',
    marked?.result && '[data-testid="node-result"]',
    marked?.comments && '[data-testid="comment-body"]',
  ]
    .filter(Boolean)
    .join(", ");
  useMarkedText(
    panel,
    PANEL_HIGHLIGHT,
    marked?.query,
    markedIn,
    marked && searchTerms(marked.query).some((t) => namesNode(node, t)) ? '[data-testid="node-reference"]' : undefined,
  );
  // And the panel opens at the first match, once per focus from a search,
  // once the node's body and comments have arrived: a match only in a long
  // body or a late comment is in view without looking for it. One in the
  // title is in view already. It lands just under the sticky header, the
  // tab strip and any section heading, measured as they are drawn (not
  // their CSS offsets, console#51: a node whose details are cached, Back
  // then Forward, scrolls on its first render, before those are set), so a
  // resized panel is fine. Refreshes leave the reader's place alone, failed
  // ones included: only another node or another search opens it again.
  // The search is live (console#125): editing it while the node is focused
  // re-marks the panel but opens nothing again, so the panel doesn't scroll
  // away from the text box being typed in. Another node, the search coming
  // or going, or a result's match line double-clicked (`asks`) is another
  // visit, though only a focus that arrived in search, or was asked to,
  // opens at all (`opens`, console#132).
  const visit = search ? `${node.id}|${search.in ?? ""}|${search.asks}` : "";
  // The tab the source says holds the first match outside the title shows
  // from its first render (console#108; before, its section unfolded).
  // Once drawn, the match is looked for in the rendered text, which is what
  // is marked: if the tab holds it, the tab is kept as the reader's own,
  // into the address (not on a phone, where the panel isn't shown); if not
  // (a word only in a link's address, say), the reader's tab returns.
  // Where the reader asked, if the text matches there; otherwise the first
  // match's field, which opens nothing when it is the title.
  const [first] = match?.fields ?? [];
  const asked = search?.in && match?.fields.some((f) => f.field === matchField[search.in!]) ? search.in : undefined;
  const revealIn: PanelTab | undefined = asked ?? (first && first.field !== "title" ? tabOf[first.field] : undefined);
  const [settled, setSettled] = useState<string | undefined>();
  // The tab an opening settled on, until the address says so too. A tab
  // the reader picked (seen) is theirs: Back to it shows it (console#132).
  const [kept, setKept] = useState<{ visit: string; tab: PanelTab }>();
  const [seenVisit, setSeenVisit] = useState(visit);
  if (seenVisit !== visit) {
    setSeenVisit(visit);
    setSettled(undefined);
    setKept(undefined);
  }
  const opening = revealIn && settled !== visit && !search?.seen && search?.opens ? revealIn : undefined;
  const wanted = opening ?? (kept?.visit === visit && !search?.seen ? kept.tab : undefined) ?? tab ?? "body";
  // A tab this node lacks (Children on a leaf, Result on an open node)
  // shows Body, the address left as it is for the next node.
  const shown = tabs.includes(wanted) ? wanted : "body";
  // A pick settles the visit, whether or not the opening knows its tab yet
  // (a match only in a comment is known once the details arrive).
  const pickTab = (t: PanelTab) => {
    if (search) setSettled(visit);
    setKept(undefined);
    onTab(t, true);
  };
  const loaded = detail.data !== undefined;
  const scrolledFor = useRef("");
  const scrollKey = marked?.opens && loaded ? visit : "";
  // The tab strip sticks under the header, and the sections in a tab stick
  // under both: measured, as the header is.
  const strip = useRef<HTMLDivElement>(null);
  const [stripHeight, setStripHeight] = useState(0);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => setStripHeight(Math.floor(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  // Another tab starts at its top: if the panel was scrolled past where the
  // tabs begin, it comes back to just under the strip. The header stays
  // where it was otherwise, so the strip doesn't jump.
  const tabPanel = useRef<HTMLDivElement>(null);
  const lastShown = useRef(shown);
  useLayoutEffect(() => {
    if (lastShown.current === shown) return;
    lastShown.current = shown;
    const el = tabPanel.current;
    const scroller = el?.closest<HTMLElement>("[data-graph-panel]");
    if (!el || !scroller) return;
    const under = scroller.getBoundingClientRect().top + head.height + stripHeight;
    const gap = el.getBoundingClientRect().top - under;
    if (gap < 0) scroller.scrollTop += gap;
  }, [shown, head.height, stripHeight]);
  // Another node, or another search, opens at its match again, a return to
  // an earlier one included. Before the scroll below, so a visit that
  // changes and can scroll in the same render does.
  useEffect(() => {
    scrolledFor.current = "";
  }, [visit]);
  useEffect(() => {
    if (!scrollKey || scrolledFor.current === scrollKey) return;
    const root = panel.current;
    const scroller = root?.closest<HTMLElement>("[data-graph-panel]");
    if (!root || !scroller || !marked) return;
    scrolledFor.current = scrollKey;
    // Opening a tab, the match looked for is that tab's first: a title hit
    // above it doesn't count, the reader asked for the body or a comment.
    const where = opening ? openingIn[opening] ?? markedIn : markedIn;
    const hit = firstMatch(root, where, marked.query);
    const at = hit?.startContainer.parentElement;
    // The visit settles once its details are drawn, whatever opened: a
    // later change (a live edit moving the first match out of the title)
    // doesn't open anything then.
    if (!opening) setSettled(visit);
    // Keep the tab the opening chose, if the match is in it.
    if (opening) {
      const holds = !!at?.closest(`#${tabPanelId(opening)}`);
      const shownOnScreen = scroller.offsetParent !== null;
      if (holds && shownOnScreen) {
        setKept({ visit, tab: opening });
        onTab(opening);
      }
      setSettled(visit);
    }
    if (!hit || !at || at.closest('[data-testid="node-detail"]')) return;
    const go = () => {
      let margin = topRef.current;
      for (const el of root.querySelectorAll<HTMLElement>('[data-testid="node-detail"], [data-testid="node-detail-more"], [data-testid="panel-tab-strip"]'))
        if (getComputedStyle(el).position === "sticky") margin += el.getBoundingClientRect().height;
      margin += at.closest("section")?.querySelector("header")?.getBoundingClientRect().height ?? 0;
      scroller.scrollTop += hit.getBoundingClientRect().top - scroller.getBoundingClientRect().top - margin - 8;
    };
    // A match in a folded comment (console#113) unfolds it, as the
    // browser's find-in-page does: beforematch at its hidden body.
    const folded = at.closest<HTMLElement>("[hidden]");
    if (!folded) return go();
    folded.dispatchEvent(new Event("beforematch"));
    let frames = 0;
    const wait = () => (!folded.hasAttribute("hidden") || ++frames > 10 ? go() : requestAnimationFrame(wait));
    requestAnimationFrame(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);
  // Details arrived and the node is no hit after all (a stale or hand-made
  // link), or they failed to arrive at all: nothing to open at, so the
  // reader's tab returns.
  useEffect(() => {
    if (opening && ((loaded && !marked) || (!loaded && detail.isError))) setSettled(visit);
  }, [loaded, marked, opening, visit, detail.isError]);
  const tabStyle = { "--panel-head": `${head.height + stripHeight}px` } as CSSProperties;
  return (
    <div ref={panel} style={head.style}>
      {/* The node's name: always stuck at the top. */}
      <div
        ref={head.name}
        // The same size in both modes, so going compact moves nothing: only
        // the line under it shows, once it is pinned on its own.
        // Unless compact, a line of the panel's color just under it covers
        // any seam the compositor's rounding opens above the rest.
        className={cn("sticky z-20 border-b bg-surface px-4 pt-3 pb-2", compact ? "border-border" : "border-transparent shadow-[0_1px_0_var(--color-surface)]")}
        style={{ top: "var(--head-top)" }}
        data-testid="node-detail"
        data-loaded={detail.isSuccess ? "true" : "false"}
        data-tall={tall}
        data-compact={compact}
      >
        <div className="flex items-center gap-2 text-xs">
          <NodeRef reference={node.reference} testId="node-reference" copy />
          <StateIcon state={state} />
          <span className={cn("mono", stateStyle[state].label)}>{state}</span>
          <KindIcon node={full} />
          <AssigneeIcon node={full} />
          <button onClick={() => onFocus(undefined)} className="ml-auto text-faint hover:text-text">clear focus ✕</button>
        </div>
        <h2 data-testid="node-title" data-clamp title={tall ? node.title : undefined} className={cn("mt-1 text-sm font-semibold leading-snug", tall && "line-clamp-2")}>
          <RefText text={node.title} linker={refs} />
        </h2>
      </div>
      {/* The rest of the header: stuck beneath the name, unless compact. */}
      <div
        ref={head.rest}
        data-testid="node-detail-more"
        className={cn("panel-head-rest flow-root border-b border-border bg-surface px-4 pb-2", !compact && "sticky z-20")}
        style={compact ? undefined : { top: "var(--head-name)" }}
      >
        <NodeTags node={full} onLabel={onLabel} />
        <div className="mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-faint">
          {created > 0 && <span title={exactTime(created)}>created {timeAgo(created, Date.now())}</span>}
          {!settledNode && <span data-testid="node-behind">{behind} open node{behind === 1 ? " waits" : "s wait"} on this, transitively</span>}
          {detail.isPending && <span>loading details…</span>}
        </div>
        {parent && (
          <button onClick={() => onFocus(parent.id)} className="mt-1 text-left text-[11px] text-muted hover:text-text">
            part of <NodeRef reference={parent.reference} /> {parent.title}
          </button>
        )}
        {counts && <ChildCounts counts={counts} testId="node-children-counts" className="mt-1.5" />}
        {full.hold && (
          <div data-testid="node-hold" className="mt-2 rounded-md border border-state-held/40 bg-state-held/10 px-2.5 py-1.5 text-xs">
            <div className="flex items-center gap-1.5 text-state-held">
              <StateIcon state="held" />
              <span className="font-semibold">Held</span>
              <span className="text-faint">
                by <Principal id={full.hold.by} />
                {full.hold.at && <span title={exactTime(toMs(full.hold.at))}> · {timeAgo(toMs(full.hold.at), Date.now())}</span>}
              </span>
            </div>
            {full.hold.reason && (
              <p data-clamp title={tall ? full.hold.reason : undefined} className={cn("mt-0.5 text-text", tall && "line-clamp-1")}>
                <RefText text={full.hold.reason} linker={refs} />
              </p>
            )}
          </div>
        )}
      </div>
      {/* The tabs: stuck beneath the header, whatever it pins. */}
      <div
        ref={strip}
        data-testid="panel-tab-strip"
        className="sticky z-20 bg-surface pt-1"
        style={{ top: "var(--panel-head)" }}
      >
        <PanelTabs
          tabs={tabs}
          selected={shown}
          counts={{ children: children.length, comments: loaded ? comments.length : undefined }}
          onSelect={pickTab}
        />
      </div>
      <div
        ref={tabPanel}
        id={tabPanelId(shown)}
        role="tabpanel"
        aria-labelledby={tabId(shown)}
        data-testid="panel-tabpanel"
        data-tab={shown}
        // In the Tab order, as the tabs pattern asks: a body of plain text
        // has nothing else to stop on.
        tabIndex={0}
        className="panel-tab"
        style={tabStyle}
      >
        {shown === "body" && (
          <div className="px-4 pt-2.5 pb-3">
            {full.body ? (
              <div data-testid="node-body" className="text-xs leading-relaxed text-text">
                <Markdown text={full.body} nodeRefs={mdRefs} />
              </div>
            ) : (
              // The graph's own read carries the body: none there is none.
              <p data-testid="node-body-empty" className="text-xs text-faint">
                No body.
              </p>
            )}
          </div>
        )}
        {shown === "result" && (
          <div className="px-4 pt-2.5 pb-3">
            {result ? (
              <div data-testid="node-result" className="text-xs leading-relaxed text-text">
                <Markdown text={result} nodeRefs={mdRefs} />
              </div>
            ) : (
              <p className="text-xs text-faint">{loaded ? "No result." : "Loading…"}</p>
            )}
          </div>
        )}
        {shown === "children" && (
          <div data-testid="node-children" className="px-3 pt-1.5 pb-3">
            <List graph={graph} ids={children} onFocus={onFocus} empty="" />
          </div>
        )}
        {shown === "dependency" && (
          <>
            <Section id="waits-on" title="Waits on" count={blockers.length} hint="open nodes it is held up by, directly or through others">
              <HeldList graph={graph} held={blockers} onFocus={onFocus} name="Waits on" empty={settledNode ? `${settledNode}: it waits on nothing.` : "Nothing open: no blocker stands in its way."} />
            </Section>
            <Section id="unblocks" title="Finishing it unblocks" count={frees.length} hint="dependents left with no other open blocker">
              <List graph={graph} ids={frees} onFocus={onFocus} empty={settledNode ? `${settledNode}: it holds nothing up.` : deadGate ? (waiting.length > 0 ? "A dropped gate can't be finished: what waits on it stays blocked unless it's reopened." : "A dropped gate can't be finished.") : "Nothing on its own."} />
            </Section>
            <Section id="waited-on-by" title="Waited on by" count={waiting.length} hint="open nodes held up by it, directly or through others">
              <HeldList graph={graph} held={waiting} onFocus={onFocus} name="Waited on by" empty={settledNode ? `${settledNode}: it holds nothing up.` : "Nothing open waits on it."} />
            </Section>
            {chain.length > 1 ? (
              <Section id="chain" title={`Longest open chain · ${chain.length - 1} step${chain.length === 2 ? "" : "s"} before it`} hint="the most nodes that still have to finish one after another">
                <List graph={graph} ids={chain.slice(0, -1)} onFocus={onFocus} empty="" />
              </Section>
            ) : (
              settledNode && (
                <Section id="chain" title="Longest open chain" hint="the most nodes that still have to finish one after another">
                  <List graph={graph} ids={[]} onFocus={onFocus} empty={`${settledNode}: nothing has to finish before it.`} />
                </Section>
              )
            )}
          </>
        )}
        {shown === "comments" && (
          <div className="px-4 pt-2.5 pb-3">
            {comments.length > 0 ? (
              <CommentList comments={comments} nodeRefs={mdRefs} />
            ) : (
              <p data-testid="node-comments-empty" className="text-xs text-faint">
                {loaded ? "No comments yet." : detail.isError ? "Couldn't read the details." : "Loading…"}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SummaryPanel({ graph, shown, onFocus }: { graph: ProjectGraph; shown: number; onFocus: (id: string) => void }) {
  const counts = new Map<NodeState, number>();
  for (const n of graph.nodes.values()) counts.set(nodeState(n), (counts.get(nodeState(n)) ?? 0) + 1);
  let edges = 0;
  for (const list of graph.blockers.values()) edges += list.length;
  // A walk from every open node: kept until the graph changes, not redone on
  // every render.
  const blocking = useMemo(() => mostBlocking(graph, 12), [graph]);
  const head = useStickyHead();
  return (
    <div style={head.style}>
      <div ref={head.ref} data-testid="project-summary" className={cn(stickyTop, "px-4 pt-3 pb-2")}>
        <h2 className="text-sm font-semibold">Whole project</h2>
        <p className="mt-1 text-[11px] text-faint">
          {graph.nodes.size} nodes · {edges} blocking edges · {shown} drawn
          {graph.external > 0 && ` · ${graph.external} edges to other projects not drawn`}
        </p>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          {nodeStates
            .filter((s) => counts.get(s))
            .map((s) => (
              <span key={s} className="flex items-center gap-1.5">
                <StateIcon state={s} />
                <span className="mono text-text">{counts.get(s)}</span>
                <span className="text-muted">{s}</span>
              </span>
            ))}
        </div>
      </div>
      <Section id="holding-up" title="Holding up the most" hint="open nodes ranked by how much open work waits on them; click one to focus">
        {blocking.length === 0 ? (
          <p className="px-1.5 text-xs text-faint">No open node blocks another.</p>
        ) : (
          blocking.map(({ id, waiting }) => <NodeLink key={id} graph={graph} id={id} onFocus={onFocus} extra={`${waiting} behind`} />)
        )}
      </Section>
    </div>
  );
}

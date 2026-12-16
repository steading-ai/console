import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  BaseEdge,
  getSmoothStepPath,
  getViewportForBounds,
  useReactFlow,
  type Edge as FlowEdge,
  type EdgeProps,
  type Node as FlowNode,
  type NodeHandle,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Node } from "@/gen/skift/v1/skift_pb";
import { childCount, isGate, kindClass, nodeState, openBlockers, satisfied, type ChildCount, type Grouping, type NodeState, type ProjectGraph } from "@/domain/graph";
import { cn } from "@/components/ui/cn";
import { BOX_HEADER, CARD_HEIGHT, CARD_WIDTH, layoutGraph, routedPath, type Layout, type Point } from "./layout";
import { StateIcon, stateStyle } from "./state";
import { NodeSummary, type PopoverSearch } from "./NodeSummary";
import { AssigneeIcon, KindIcon, PriorityTag } from "./attributes";
import { highlightsNode, useSearchHighlights } from "./highlight";
import { NodeRef } from "./NodeRef";
import { HoverCard, noteRest } from "@/components/ui/HoverCard";
import { FIT_MARGIN, absolutePositions, anchoredViewport, chooseAnchor, fitPadding, hitsBounds, locateCenter, readingOrder, sameViewport, type Bounds, type Viewport } from "./fit";

// The width of the colored bar down a card's left edge, which is what tells
// states apart once the graph is zoomed out too far to read the cards.
const BAR_WIDTH = 6;

interface CardData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  parent?: { reference: string; title: string };
  focused: boolean;
  onChain: boolean;
  // Open blockers outside the view.
  waiting: number;
  // Focuses the node, for the popover's "Open".
  onOpen: () => void;
  // Changes whenever the canvas pans or zooms, closing any open popover.
  moved: number;
  // Cards or the camera are in motion: popovers wait to open (HoverCard).
  moving: boolean;
  // Not a hit for the filter: drawn faded, in place (console#12).
  dimmed: boolean;
  // Nonzero while the card has just been located from the results list
  // (console#64): a ring pulses round it once, replayed for each new value.
  pulse: number;
  // Its row in the results list is hovered: the card jumps (grows for a
  // moment, in place) and holds a ring, so it can be found before the
  // camera moves to it.
  preview: boolean;
  // The search its popover highlights: set only while it is a hit
  // (console#85).
  search?: PopoverSearch;
  // Its children, counted for the popover: set only for a node with some.
  children?: ChildCount;
}

// Sized in pixels, not rem, so it is always HANDLE: nodeHandles gives
// React Flow its bounds, and they must match the drawn handle.
const handle = "!h-[6px] !w-[6px] !border-0 !bg-border-strong";
const HANDLE = 6;

// Every refetch builds the canvas's nodes afresh, and React Flow 13 takes a
// new node object as a new node: it drops what it measured of the old one,
// its size and its handles' bounds, until it measures it again. Without a
// size it hides the node (visibility: hidden) for that frame, which under a
// resting pointer is a mouseleave and closed the card's popover on every
// refresh (console#57); without handle bounds it draws none of the node's
// edges for that frame. So each node is given what React Flow would
// measure: its size, as both `width`/`height` and `measured`, and where its
// two handles sit (the left one on the left edge, the right one on the
// right, halfway down; a card's are inside its 1px border, a box's on its
// edges). `measured` matters as much as the handles: a node with handles
// and a size is not measured again, and React Flow counts nodes as
// initialized, and so runs a queued fit (useFitClear), only once each has
// a `measured` size. The handles are given rather than carried over because
// a relayout can resize a box, which moves its right handle.
function nodeHandles(width: number, height: number, inset: number): NodeHandle[] {
  const y = height / 2 - HANDLE / 2;
  return [
    { id: null, type: "target", position: Position.Left, x: inset - HANDLE / 2, y, width: HANDLE, height: HANDLE },
    { id: null, type: "source", position: Position.Right, x: width - inset - HANDLE / 2, y, width: HANDLE, height: HANDLE },
  ];
}
const CARD_HANDLES = nodeHandles(CARD_WIDTH, CARD_HEIGHT, 1);

function Card({ data }: NodeProps<FlowNode<CardData>>) {
  const { node, state, parent, focused, onChain, waiting, onOpen, moved, moving, dimmed, pulse, preview, search, children } = data;
  const style = stateStyle[state];
  const closed = state === "done" || state === "dropped";
  return (
    <HoverCard
      className="block"
      delay={300}
      closeDelay={150}
      closeKey={moved}
      moving={moving}
      // The focused node's panel already shows all the popover would
      // (console#75).
      disabled={focused}
      card={<NodeSummary node={node} state={state} onOpen={onOpen} search={search} children={children} />}
    >
      <div
        data-card
        data-dimmed={dimmed}
        data-preview={preview || undefined}
        style={{ width: CARD_WIDTH, height: CARD_HEIGHT, paddingLeft: BAR_WIDTH + 8 }}
        className={cn(
          "relative isolate flex cursor-pointer flex-col justify-center gap-0.5 rounded-md border bg-surface py-1.5 pr-2.5 text-left transition-opacity duration-150 motion-reduce:transition-none",
          dimmed && "opacity-25",
          focused ? "border-accent ring-2 ring-accent/40" : onChain ? "border-accent/60" : "border-border hover:border-border-strong",
          preview && "graph-preview graph-jump",
        )}
      >
        {/* The state's color washed over the card, behind its text: what
            carries the color once the graph is zoomed out past the bar. */}
        <span className={cn("pointer-events-none absolute inset-0 -z-10 rounded-[5px]", style.tint)} />
        {/* Keyed on the pulse, so locating the same card again replays it. */}
        {pulse > 0 && <span key={pulse} data-testid="card-located" className="graph-located pointer-events-none absolute -inset-1 rounded-lg" />}
        <span
          data-testid="state-bar"
          data-state={state}
          style={{ width: BAR_WIDTH }}
          className={cn("absolute inset-y-0 left-0 rounded-l-[5px]", style.fill)}
        />
        <Handle type="target" position={Position.Left} className={handle} />
        {/* Three rows in a fixed height (the layout depends on CARD_HEIGHT):
            header, title, and the epic line when there is one. None may
            shrink: the title and epic line clip their overflow, so a row
            allowed to shrink is cut through mid-line rather than truncated.
            The title takes one line beside an epic line and two without,
            which is what fits. */}
        <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
          <StateIcon state={state} />
          {/* One line, whatever the row holds: the reference gives way, cut
              with an ellipsis (the popover and panel spell it whole), and
              everything after it keeps its width. */}
          <NodeRef reference={node.reference} testId="card-reference" className="min-w-0 truncate" />
          <span className={cn("mono shrink-0", style.label)}>{state}</span>
          {/* Like the gate, only the exception is marked: task is skift's
              default kind, and an icon on nearly every card would say
              nothing. The panel and popover show every kind. */}
          {kindClass(node) !== "task" && <KindIcon node={node} />}
          {waiting > 0 && <span className="mono shrink-0 whitespace-nowrap text-faint" title="open blockers outside this view">· +{waiting} hidden</span>}
          {/* Only gates are marked on the canvas: agent work is the default,
              and an icon on nearly every card would say nothing. */}
          {isGate(node) && <AssigneeIcon node={node} className="ml-auto" />}
          <PriorityTag priority={node.priority} className={isGate(node) ? undefined : "ml-auto"} />
        </div>
        <div
          data-testid="card-title"
          className={cn(
            "shrink-0 text-[12px] leading-tight",
            parent ? "line-clamp-1" : "line-clamp-2",
            closed ? "text-muted line-through decoration-faint" : "text-text",
          )}
        >
          {node.title}
        </div>
        {parent && (
          <div data-testid="card-epic" className="shrink-0 truncate text-[10px] text-faint">
            in <NodeRef reference={parent.reference} className="text-faint" /> {parent.title}
          </div>
        )}
        <Handle type="source" position={Position.Right} className={handle} />
      </div>
    </HoverCard>
  );
}

interface BoxData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  // As a card's: the epic's parent, when the box isn't drawn inside it.
  parent?: { reference: string; title: string };
  focused: boolean;
  // As a card's, for the popover on the box's title (console#59).
  onOpen: () => void;
  moved: number;
  moving: boolean;
  search?: PopoverSearch;
  children?: ChildCount;
  width: number;
  height: number;
  depth: number;
  // Neither a hit nor around one: drawn faded (console#12).
  dimmed: boolean;
  // As a card's: just located from the results list (console#64).
  pulse: number;
  // As a card's, but only the ring: a box can be most of the canvas, and
  // growing it would cover its neighbors.
  preview: boolean;
}

// An epic, drawn around the children it holds. Its own edges attach to its
// sides, so a dependency on a whole epic reads as one.
function Box({ data }: NodeProps<FlowNode<BoxData>>) {
  const { node, state, parent, focused, onOpen, moved, moving, search, children, width, height, depth, dimmed, pulse, preview } = data;
  const style = stateStyle[state];
  return (
    <div
      data-box
      data-dimmed={dimmed}
      data-preview={preview || undefined}
      style={{ width, height }}
      // A click anywhere in the box, outside its children, focuses the epic
      // (the canvas's onNodeClick), so the whole box says so (console#103).
      title="focus this epic"
      className={cn(
        "cursor-pointer rounded-lg border border-dashed transition-opacity duration-150 motion-reduce:transition-none",
        dimmed && "opacity-25",
        preview && "graph-preview",
        depth % 2 === 0 ? "bg-surface-2/40" : "bg-surface-3/40",
        focused ? "border-accent" : "border-border-strong",
      )}
    >
      {pulse > 0 && <span key={pulse} data-testid="card-located" className="graph-located pointer-events-none absolute -inset-1 rounded-xl" />}
      <Handle type="target" position={Position.Left} className={handle} />
      {/* In a narrow box the title gives way (console#96): it hides its
          overflow, so it may shrink in this row and ends in an ellipsis.
          The reference is the node's number alone (NodeRef, console#99),
          so it leaves the title room. */}
      <div
        data-testid="box-header"
        style={{ height: BOX_HEADER }}
        className="flex items-center gap-1.5 truncate px-3 text-[11px] hover:text-text"
      >
        <StateIcon state={state} />
        <NodeRef reference={node.reference} testId="box-reference" />
        {/* The title is the epic's popover, as a card is (console#59): the
            title alone, so hovering the box's children or its empty space
            opens nothing. Its empty title attribute keeps the box's "focus
            this epic" tooltip off it: the popover says that and more, and
            two would compete. */}
        <HoverCard
          className="min-w-0"
          delay={300}
          closeDelay={150}
          closeKey={moved}
          moving={moving}
          disabled={focused}
          card={<NodeSummary node={node} state={state} onOpen={onOpen} search={search} children={children} />}
        >
          <span data-testid="box-title" title="" className="block truncate font-semibold text-text">
            {node.title}
          </span>
        </HoverCard>
        {/* Drawn on its own, the box says what its epic is part of, as a
            card does (inside its parent's box, that box says it). Its two
            parts are items of the header's own row (display: contents), so
            each shrinks on its own terms: the parent's title gives way long
            before the box's own does, and "in #N" never does. */}
        {parent && (
          <span data-testid="box-epic" className="contents text-[10px] text-faint">
            <span data-testid="box-epic-reference" className="shrink-0 whitespace-nowrap">
              in <NodeRef reference={parent.reference} className="text-faint" />
            </span>
            <span data-testid="box-epic-title" className="min-w-0 shrink-[100] truncate">
              {parent.title}
            </span>
          </span>
        )}
        <span className={cn("mono shrink-0", style.label)}>{state}</span>
        {isGate(node) && <AssigneeIcon node={node} />}
        <PriorityTag priority={node.priority} />
      </div>
      <Handle type="source" position={Position.Right} className={handle} />
    </div>
  );
}

const nodeTypes = { card: Card, box: Box };

// How the minimap draws an epic's box (console#40): a translucent fill, so
// the cards inside it show through and nested boxes visibly stack, and a
// stroke giving its extent. Neutral for now; console#37 gives each epic its
// own color, here.
function minimapBox(_node: Node): { fill: string; stroke: string } {
  return { fill: "color-mix(in srgb, var(--color-text) 12%, transparent)", stroke: "var(--color-border-strong)" };
}

// The minimap draws a card in its state's color (the --color-state-*
// token behind stateStyle's fill), so the overview reads like the canvas
// zoomed out. Its rectangles are drawn in the order of the canvas's nodes,
// which puts a box before everything inside it: cards over their boxes,
// nested boxes over their parents.
const minimapFill = (n: FlowNode) =>
  n.type === "box" ? minimapBox((n.data as BoxData).node).fill : `var(--color-state-${(n.data as CardData).state})`;
const minimapStroke = (n: FlowNode) => (n.type === "box" ? minimapBox((n.data as BoxData).node).stroke : "none");
// Named for what it draws, for tests and anyone inspecting the page.
const minimapClass = (n: FlowNode) =>
  n.type === "box" ? `graph-minimap-box graph-minimap-${n.id}` : `graph-minimap-card graph-minimap-${n.id}`;

interface RoutedData extends Record<string, unknown> {
  // ELK's route around the nodes in the way, in canvas coordinates.
  route?: Point[];
}

// An edge drawn along the route ELK planned for it, so it goes around the
// cards between its ends rather than through them. Without a route (a
// layout still in flight) it falls back to React Flow's own step path.
function RoutedEdge({ data, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style }: EdgeProps<FlowEdge<RoutedData>>) {
  const route = data?.route;
  const path =
    route && route.length >= 2
      ? routedPath(route)
      : getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })[0];
  return <BaseEdge path={path} markerEnd={markerEnd} style={style} />;
}

const edgeTypes = { routed: RoutedEdge };

// How long a relayout's glide lasts, plus a little for the last frame;
// the transition itself is in styles.css (.graph-animating).
const GRAPH_ANIMATION_MS = 340;
// How long the camera takes to fit a filter's hits (console#65).
const HITS_FIT_MS = 400;
// Locating a node from the results list (console#64): the camera's glide,
// the least zoom it leaves (card text is 11-12px at 1), how far a node too
// big for the view is kept in from its edge, and how long the ring that
// marks the node lasts (styles.css, .graph-located).
const LOCATE_MS = 400;
const LOCATE_ZOOM = 1;
const LOCATE_MARGIN = 48;
const LOCATE_PULSE_MS = 1200;

export interface FitOptions {
  // Fit these nodes rather than the whole drawn graph.
  nodes?: { id: string }[];
  // Animate the move, in milliseconds.
  duration?: number;
}

// The farthest the canvas zooms out.
const MIN_ZOOM = 0.1;
// Only a middle-button drag pans (console#119); see panOnDrag below. A
// constant: a fresh array each render would make React Flow re-bind its
// pan and zoom handlers on every render.
const PAN_ON_DRAG = [1];
// React Flow ends a scroll pan or a pinch this long after its last wheel
// event. With panOnScroll it delays every other move end by as much (a
// fit's, a glide's, the other wheel gesture's), and they share timers, so
// an end can land mid-gesture or replace the gesture's own (console#119).
// So while the user's gesture runs, a move end only asks whether it is
// over: it is once no wheel has reached the canvas for this long and no
// button or finger is down on it.
const GESTURE_QUIET_MS = 150;
// Below this zoom a box's header (BOX_HEADER) is shorter than the margin
// under the legend (FIT_MARGIN), so it barely reaches under the legend if
// at all: a hits fit that would zoom out further than this to take a
// header in (console#82) frames the hits alone, which reads better. (The
// fit of the hits alone can land a little above this zoom, leaving a
// header under the legend by less than a pixel.)
const MIN_HEADER_ZOOM = FIT_MARGIN / BOX_HEADER;

// A fit with padding that keeps whatever is drawn over the canvas clear:
// its own panels (the minimap and the zoom controls) and the caller's
// overlays (the legend), measured as they are at the moment of the fit.
// The canvas uses it when the view changes; a filter camera uses it to fit
// a set of hits (console#65), as a rectangle of the canvas (`bounds`, so it
// can take in the header of the box around them, console#82). A fit of
// nodes is queued by React Flow until the nodes it covers are measured, so
// calling it as a new layout lands is safe. A fit of bounds needs no
// measuring (the layout gives the positions) and moves at once. Given
// `plain` too (the hits without the stretch up to their box's header), it
// frames that instead when the stretch would zoom out below
// MIN_HEADER_ZOOM and dropping it zooms back in. Either promise settles
// once the fit has run.
export function useFitClear(canvas: RefObject<HTMLDivElement | null>, overlays?: RefObject<HTMLElement | null>[]) {
  const { fitView, setViewport } = useReactFlow();
  // The caller passes a fresh array each render; read it at fit time.
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  return useCallback(
    (options: FitOptions & { bounds?: Bounds; plain?: Bounds } = {}): Promise<boolean> => {
      const measure = () => {
        const domNode = canvas.current;
        if (!domNode) return undefined;
        const rects = [
          ...domNode.querySelectorAll(".react-flow__panel"),
          ...(overlaysRef.current ?? []).flatMap((r) => (r.current ? [r.current] : [])),
        ].map((e) => e.getBoundingClientRect());
        const box = domNode.getBoundingClientRect();
        return { box, padding: fitPadding(box, rects) };
      };
      const { bounds, plain, ...rest } = options;
      if (bounds) {
        const at = measure();
        if (!at) return Promise.resolve(false);
        const fit = (b: Bounds) => getViewportForBounds(b, at.box.width, at.box.height, MIN_ZOOM, 1, at.padding);
        let viewport = fit(bounds);
        // Only when dropping the stretch gains zoom: a fit bound by its
        // width zooms the same either way, and the stretch keeps the
        // header in view.
        const alone = plain && viewport.zoom < MIN_HEADER_ZOOM ? fit(plain) : undefined;
        if (alone && alone.zoom > viewport.zoom + 1e-3) viewport = alone;
        return setViewport(viewport, { duration: rest.duration });
      }
      const at = measure();
      if (!at) return Promise.resolve(false);
      return fitView({ padding: at.padding, maxZoom: 1, ...rest });
    },
    [fitView, setViewport, canvas],
  );
}

// A layout and what it was computed from: the view and project, the ids
// drawn, the boxes they sit in, and the edges between them. The canvas
// draws exactly this until the next layout lands, so a view change never
// shows the old positions under the new nesting (a card that left its box
// would read its box-relative position as a canvas one and jump).
interface Laid {
  layout: Layout;
  view: string;
  project: string;
  drawn: Set<string>;
  edges: [string, string][];
  inBox?: Map<string, string>;
  boxes?: Set<string>;
}

export interface GraphCanvasProps {
  graph: ProjectGraph;
  ids: Set<string>;
  // When set, ids are drawn inside their epics and grouping.ids is what is drawn.
  grouping?: Grouping;
  focus?: string;
  chain: Set<string>;
  onSelect: (id: string) => void;
  // Elements drawn over the canvas, such as the legend, that a fit keeps
  // clear of the graph.
  overlays?: RefObject<HTMLElement | null>[];
  // What the user chose to draw (project, focus, depths, toggles), as one
  // string. A change refits the canvas once its new layout lands. A new
  // layout for the same view (a refresh that added a node or removed an
  // edge) refits only if the camera is where the last fit left it;
  // otherwise it keeps one card in place on screen (see fit.ts).
  view?: string;
  // The project drawn. A relayout within it glides (a refresh or a view
  // change); switching to another project cuts straight to its layout.
  project?: string;
  // The filter's hits among the drawn ids, while a filter applies. While
  // they exist they steer the camera (console#65): a view change frames
  // them rather than the whole graph. Only they carry search highlights.
  hits?: ReadonlySet<string>;
  // Hits for the camera to fit (console#65): fitted once per key, as soon as
  // a layout drawing all of them has rendered. The caller changes the key
  // only when a settled filter's hits differ from the last ones fitted.
  fitHits?: { key: string; ids: string[] };
  // Called when a requested fit actually runs, with its key.
  onHitsFitted?: (key: string) => void;
  // Drawn ids the filter dims: faded in place, never moved or hidden, so
  // filtering leaves the layout and the camera alone. An edge with a dimmed
  // end is dimmed too.
  dimmed?: Set<string>;
  // The search text, whose terms are highlighted in card and epic titles,
  // and the references of the nodes it names, find-in-page style, on the
  // filter's hits only (useSearchHighlights, console#84). A hit's hover
  // popover highlights it too, in its body excerpt when bodies are searched
  // (highlightBody; console#85).
  highlight?: string;
  highlightBody?: boolean;
  // A node to center on, at a zoom where its text is legible, then mark
  // with a brief ring (console#64): the results list's click. Each new key
  // moves the camera once; a node not drawn is ignored. Like a user's move,
  // it takes the camera from any fit on its way.
  locate?: { id: string; key: number };
  // Called with the drawn ids in reading order, top to bottom then left to
  // right, whenever a layout lands: the results list's order.
  onOrder?: (ids: string[]) => void;
  // A node to point out without moving the camera: the results list's
  // hovered row (console#64).
  preview?: string;
}

function Canvas({ graph, ids, grouping, focus, chain, onSelect, overlays, view = "", project = "", hits, fitHits, onHitsFitted, dimmed, highlight, highlightBody, locate, onOrder, preview }: GraphCanvasProps) {
  // The latest layout and the view it was computed for. ReactFlow stays
  // mounted across layouts, so its viewport, wherever the user (or a filter
  // camera) left it, survives a relayout.
  const [laid, setLaid] = useState<Laid | undefined>();
  // Bumped whenever a card may move under the pointer: the canvas starts to
  // pan or zoom, a node is clicked (focusing or unfocusing redraws the
  // view), or a new layout lands (cards glide to new places). Cards close
  // their popovers on it, so none is left floating where its card used to
  // be. Refreshes that don't change the graph's shape lay nothing out, so an
  // open popover rides through them (#57). Before anything moves, noteRest
  // records where the pointer rests: the browser will fire mouseenter on
  // whatever card moves under it, and HoverCard opens nothing for an enter
  // there, whichever cards survive the change.
  const [moved, setMoved] = useState(0);
  // The camera is mid-gesture (between React Flow's move start and end); with
  // a glide, what keeps popovers from opening mid-move (HoverCard `moving`).
  const [cameraMoving, setCameraMoving] = useState(false);
  // Between onMoveStart and onMoveEnd of the user's gesture (console#119).
  const gestureActive = useRef(false);
  // When the user's last wheel event over the canvas itself came
  // (performance.now()), and which pointers are down on it: what says the
  // gesture is still going. Its panels (zoom buttons, minimap) don't count.
  const lastWheel = useRef(-Infinity);
  const pointersDown = useRef(new Set<number>());
  // The pending check of whether the gesture is over.
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  const closePopovers = useCallback(() => {
    noteRest();
    setMoved((m) => m + 1);
  }, []);
  // ReactFlow's own wrapper: the box the fit fills.
  const canvasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onCanvas = (e: Event) => e.target instanceof Element && !e.target.closest(".react-flow__panel");
    const noteWheel = (e: WheelEvent) => {
      if (onCanvas(e)) lastWheel.current = performance.now();
    };
    const press = (e: PointerEvent) => {
      if (onCanvas(e)) pointersDown.current.add(e.pointerId);
    };
    const release = (e: PointerEvent) => pointersDown.current.delete(e.pointerId);
    const releaseAll = () => pointersDown.current.clear();
    // A pinch is a wheel with ctrlKey; over the canvas's own overlays (the
    // zoom buttons, the minimap's edges, the legend) and its cards'
    // popovers, which float over it, React Flow doesn't take it, and
    // unprevented it would zoom the whole page.
    const keepPinch = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    const keepPinchOnPopover = (e: WheelEvent) => {
      if (e.ctrlKey && e.target instanceof Element && e.target.closest('[role="tooltip"]')?.querySelector('[data-testid="node-popover"]')) e.preventDefault();
    };
    el.addEventListener("wheel", noteWheel, { capture: true, passive: true });
    el.addEventListener("pointerdown", press, { capture: true, passive: true });
    window.addEventListener("pointerup", release, { capture: true, passive: true });
    window.addEventListener("pointercancel", release, { capture: true, passive: true });
    window.addEventListener("blur", releaseAll);
    el.addEventListener("wheel", keepPinch, { passive: false });
    document.addEventListener("wheel", keepPinchOnPopover, { passive: false });
    return () => {
      el.removeEventListener("wheel", noteWheel, { capture: true });
      el.removeEventListener("pointerdown", press, { capture: true });
      window.removeEventListener("pointerup", release, { capture: true });
      window.removeEventListener("pointercancel", release, { capture: true });
      window.removeEventListener("blur", releaseAll);
      el.removeEventListener("wheel", keepPinch);
      document.removeEventListener("wheel", keepPinchOnPopover);
    };
  }, []);
  useSearchHighlights(canvasRef, highlight, graph, hits);

  const drawn = grouping?.ids ?? ids;
  const boxes = grouping?.boxes;
  const inBox = grouping?.inBox;

  const visibleEdges = useMemo(() => {
    const list: [string, string][] = [];
    for (const to of drawn) for (const from of graph.blockers.get(to) ?? []) if (drawn.has(from)) list.push([from, to]);
    return list;
  }, [graph, drawn]);

  // Lay out again only when the set of drawn nodes, edges or boxes
  // changes, not on every refresh that returns the same shape.
  const shapeKey = useMemo(
    () =>
      [...drawn].sort().join(",") +
      "|" +
      visibleEdges.map((e) => e.join(">")).sort().join(",") +
      "|" +
      [...(inBox ?? [])].map(([c, p]) => `${c}<${p}`).sort().join(","),
    [drawn, visibleEdges, inBox],
  );
  const { getViewport, setViewport, setCenter } = useReactFlow();
  const fitClear = useFitClear(canvasRef, overlays);
  // Where the last automatic fit left the camera: while the viewport is
  // still there, the user hasn't moved it, whatever input they might have
  // used (drag, wheel, the zoom buttons, the minimap).
  const lastFit = useRef<Viewport | undefined>(undefined);
  // Whether any fit has placed the camera yet: the first one cuts.
  const cameraPlaced = useRef(false);
  // A fit asked for and not yet run: the camera can't have been moved by
  // the user in between, so it still counts as untouched.
  const fitting = useRef(false);
  const autoFit = useCallback(() => {
    fitting.current = true;
    cameraPlaced.current = true;
    void fitClear().then(() => {
      lastFit.current = getViewport();
      fitting.current = false;
    });
  }, [fitClear, getViewport]);
  // Set when a layout lands that should be fitted. The fit itself waits for
  // the render that hands React Flow the layout's nodes: React Flow runs a
  // queued fit as soon as the nodes in its store are measured, so asking
  // before the new nodes reach it fits the old ones (seen on CI, where the
  // race went the other way from a fast laptop).
  const fitPending = useRef(false);
  // A relayout within the project glides rather than jumps: for a moment
  // the canvas carries .graph-animating (styles.css), which transitions the
  // cards and the viewport alike and hides edges until the move ends. That
  // covers a refresh (console#68) and a view change: a toggle, a focus or a
  // depth (console#73). Switching projects cuts straight to its layout.
  const [animating, setAnimating] = useState(false);
  // The filter's camera (console#65). While a filter applies, its hits
  // steer the camera: a settled filter with new hits fits them, a view
  // change frames them rather than the whole graph, and a relayout landing
  // mid-fit fits them again on the new positions rather than anchoring (it
  // would cut the glide short). A fit closes popovers and holds them shut
  // until it ends, as a user's camera move does; during a relayout's glide,
  // or on the first layout, it cuts and the glide (or nothing) carries it.
  // Declared before the view fit below so that a layout both want frames
  // the hits.
  const hitsRef = useRef(hits);
  hitsRef.current = hits;
  const fittedHits = useRef<string | undefined>(undefined);
  // The ids a fit is on its way to, while it is; the latest fit's token, so
  // an earlier, interrupted one settling doesn't end the latest.
  const hitsInFlight = useRef<string[] | undefined>(undefined);
  const hitsToken = useRef(0);
  // Hits to frame on the next layout: a view change while filtering, or a
  // relayout that landed mid-fit.
  const refitHits = useRef<string[] | undefined>(undefined);
  const hitsMoveEnd = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!laid) return;
    const drawn = (id: string) => id in laid.layout.positions;
    let ids: string[] | undefined;
    if (fitHits && fitHits.key !== fittedHits.current) {
      // A request waits for the layout that draws every hit.
      if (fitHits.ids.every(drawn)) {
        ids = fitHits.ids;
        fittedHits.current = fitHits.key;
        onHitsFitted?.(fitHits.key);
      }
    }
    if (!ids && refitHits.current) {
      ids = refitHits.current.filter(drawn);
      // None drawn any more: frame the whole graph, as any view change does.
      if (ids.length === 0) {
        ids = undefined;
        fitPending.current = true;
      }
    }
    refitHits.current = undefined;
    if (!ids) return;
    fitPending.current = false;
    // The hits claim the camera: a locate on its way, or waiting for its
    // layout, is dropped, as a user's gesture drops it.
    pendingLocate.current = undefined;
    locateToken.current++;
    const glide = cameraPlaced.current && !animating && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    cameraPlaced.current = true;
    const token = ++hitsToken.current;
    hitsInFlight.current = ids;
    closePopovers();
    setCameraMoving(true);
    window.clearTimeout(hitsMoveEnd.current);
    // The hits, stretched up to the top of the box around them (console#82).
    const size = (id: string) => {
      const p = laid.layout.positions[id];
      return p?.width !== undefined && p.height !== undefined ? { width: p.width, height: p.height } : { width: CARD_WIDTH, height: CARD_HEIGHT };
    };
    const abs = absolutePositions(laid.layout.positions, laid.inBox);
    const bounds = hitsBounds(ids, abs, size, laid.inBox);
    const plain = hitsBounds(ids, abs, size, laid.inBox, false);
    const duration = glide ? HITS_FIT_MS : 0;
    void fitClear(bounds ? { bounds, plain, duration } : { nodes: ids.map((id) => ({ id })), duration }).then(() => {
      if (token !== hitsToken.current) return;
      hitsInFlight.current = undefined;
      hitsMoveEnd.current = window.setTimeout(() => {
        // A user's gesture that began meanwhile ends itself (onMoveEnd).
        if (token !== hitsToken.current) return;
        noteRest();
        setCameraMoving(false);
      }, glide ? 50 : 0);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laid, fitHits]);
  useEffect(() => () => window.clearTimeout(hitsMoveEnd.current), []);
  // Locating a node (console#64): center it, then ring it once the camera
  // is there, so the eye finds it. A locate stays pending until the camera
  // arrives: one asked for before a layout draws its node (a row listed
  // just after a view toggle) runs once one does, and one a relayout lands
  // in the middle of runs again on the new positions, rather than leaving
  // the camera partway and ringing a card off center. Anything else that
  // takes the camera drops it: a user's gesture, a hits fit, the zoom
  // buttons, the minimap. A dropped locate never comes back.

  const [pulse, setPulse] = useState<{ id: string; n: number } | undefined>();
  const pulseEnd = useRef<number | undefined>(undefined);
  const pendingLocate = useRef<{ id: string; key: number } | undefined>(undefined);
  // The latest attempt's token: an attempt a retry has replaced settles
  // without a say.
  const locateToken = useRef(0);
  const tryLocate = (l: Laid | undefined) => {
    const want = pendingLocate.current;
    const rect = canvasRef.current?.getBoundingClientRect();
    const placed = want && l?.layout.positions[want.id];
    const at = want && l && absolutePositions(l.layout.positions, l.inBox).get(want.id);
    if (!want || !l || !placed || !at || !rect) return;
    const box = !!l.boxes?.has(want.id);
    const size = box ? { width: placed.width ?? CARD_WIDTH, height: placed.height ?? CARD_HEIGHT } : { width: CARD_WIDTH, height: CARD_HEIGHT };
    const zoom = Math.max(getViewport().zoom, LOCATE_ZOOM);
    const center = locateCenter(at, size, rect, zoom, LOCATE_MARGIN);
    const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // The camera is taken from any fit on its way or waiting for a layout,
    // as a user's gesture takes it. (The page drops a hits fit still to be
    // asked for: see locate in the route.)
    const token = ++hitsToken.current;
    locateToken.current = token;
    hitsInFlight.current = undefined;
    refitHits.current = undefined;
    fitPending.current = false;
    cameraPlaced.current = true;
    window.clearTimeout(hitsMoveEnd.current);
    window.clearTimeout(pulseEnd.current);
    setPulse(undefined);
    closePopovers();
    setCameraMoving(true);
    void setCenter(center.x, center.y, { zoom, duration: reduced ? 0 : LOCATE_MS }).then((arrived) => {
      // A retry on a newer layout (or a newer locate) has taken over.
      if (token !== locateToken.current) return;
      // Taken by another camera move that claims the camera (a hits fit, a
      // gesture), which now owns it: dropped.
      if (token !== hitsToken.current) {
        pendingLocate.current = undefined;
        return;
      }
      noteRest();
      setCameraMoving(false);
      pendingLocate.current = undefined;
      // Cut short by a move that only moves the camera (the zoom buttons,
      // the minimap): dropped too, with no ring on a card off center.
      if (!arrived) return;
      setPulse({ id: want.id, n: want.key });
      pulseEnd.current = window.setTimeout(() => setPulse(undefined), LOCATE_PULSE_MS);
    });
  };
  useEffect(() => {
    pendingLocate.current = locate;
    tryLocate(laid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locate?.key]);
  useEffect(() => {
    if (pendingLocate.current) tryLocate(laid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laid]);
  useEffect(() => () => window.clearTimeout(pulseEnd.current), []);
  // The drawn ids in reading order, for the results list.
  const onOrderRef = useRef(onOrder);
  onOrderRef.current = onOrder;
  useEffect(() => {
    if (!laid) return;
    onOrderRef.current?.(readingOrder(absolutePositions(laid.layout.positions, laid.inBox), CARD_HEIGHT / 2));
  }, [laid]);
  useEffect(() => {
    if (!laid || !fitPending.current) return;
    fitPending.current = false;
    autoFit();
  }, [laid, autoFit]);
  // Cards and boxes that weren't drawn before this relayout: they fade in
  // (.graph-entering) rather than pop in, for the animation window only, so
  // a card already on the canvas never replays the fade.
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set());
  const animationEnd = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Ends the window: also how switching projects cuts an animation short,
  // so the new project's first layout lands without a glide. Cards have
  // come to rest: note where the pointer rests now (nothing closes), so a
  // card the browser reports under it only after the glide (it updates
  // hover late) doesn't open; an open that came due during the glide
  // still happens (HoverCard `moving`).
  const stopAnimation = useCallback(() => {
    clearTimeout(animationEnd.current);
    animationEnd.current = undefined;
    setAnimating(false);
    setEntering(new Set());
    noteRest();
  }, []);
  // A second relayout inside the window keeps the first one's arriving
  // cards fading rather than snapping them to full opacity mid-fade.
  const animate = useCallback(
    (arriving: ReadonlySet<string>) => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      const inFlight = animationEnd.current !== undefined;
      setAnimating(true);
      setEntering((before) => (inFlight ? new Set([...before, ...arriving]) : arriving));
      clearTimeout(animationEnd.current);
      animationEnd.current = setTimeout(stopAnimation, GRAPH_ANIMATION_MS);
    },
    [stopAnimation],
  );
  useEffect(() => () => clearTimeout(animationEnd.current), []);
  // The layout on screen and the focus, as of the moment a new one lands.
  const laidRef = useRef(laid);
  laidRef.current = laid;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  useEffect(() => {
    let canceled = false;
    const forView = view;
    const forProject = project;
    void layoutGraph([...drawn], visibleEdges, inBox, boxes).then((l) => {
      if (canceled) return;
      const prev = laidRef.current;
      const next: Laid = { layout: l, view: forView, project: forProject, drawn: new Set(drawn), edges: visibleEdges, inBox, boxes };
      closePopovers();
      // A new view, or a camera still where the last fit left it (or a fit
      // still on its way there): fit, once this layout's nodes are rendered.
      // The flag is set before the state, so the render it triggers sees it.
      const viewport = getViewport();
      const untouched = fitting.current || fitPending.current || (lastFit.current && sameViewport(viewport, lastFit.current));
      // Within one project every relayout glides, a refresh or a view change
      // (toggles, focus, depths) alike; a view change's refit then animates
      // with the cards. The class goes on in the same render as the new
      // positions, so the browser transitions from the old ones.
      const sameView = !!prev && prev.view === forView;
      if (prev && prev.project === forProject) {
        animate(new Set(Object.keys(l.positions).filter((id) => !(id in prev.layout.positions))));
      } else {
        stopAnimation();
      }
      // A locate still on its way (console#64) runs again on this layout,
      // once it renders: nothing else moves the camera meanwhile. If this
      // layout doesn't draw its node, it is dropped, and the camera does
      // what it would have.
      if (pendingLocate.current && pendingLocate.current.id in l.positions) {
        // The glide under way was aimed at the old positions: however it
        // ends, the retry on this layout decides.
        locateToken.current++;
        setLaid(next);
        return;
      }
      pendingLocate.current = undefined;
      // The filter's hits steer the camera (console#65): a relayout mid-fit
      // fits the same hits again; a view change frames the current hits.
      const hitsNow = hitsRef.current;
      if (hitsInFlight.current) {
        refitHits.current = hitsInFlight.current;
        setLaid(next);
        return;
      }
      if (!sameView && hitsNow && hitsNow.size > 0) {
        refitHits.current = [...hitsNow];
        setLaid(next);
        return;
      }
      if (!sameView || untouched) {
        fitPending.current = true;
        setLaid(next);
        return;
      }
      setLaid(next);
      // The user has moved the camera: keep one card where it is on screen.
      const before = absolutePositions(prev.layout.positions, prev.inBox);
      const after = absolutePositions(l.positions, inBox);
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const center = { x: (rect.width / 2 - viewport.x) / viewport.zoom, y: (rect.height / 2 - viewport.y) / viewport.zoom };
      const cards = [...after.keys()].filter((id) => !boxes?.has(id) && !prev.layout.positions[id]?.width);
      const anchor = chooseAnchor(before, after, cards, center, () => ({ width: CARD_WIDTH, height: CARD_HEIGHT }), focusRef.current);
      if (anchor) void setViewport(anchoredViewport(viewport, before.get(anchor)!, after.get(anchor)!));
    });
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shapeKey, view, project]);

  const flowNodes = useMemo<FlowNode[]>(() => {
    if (!laid) return [];
    const { drawn, inBox, boxes, layout: { positions } } = laid;
    const depthOf = (id: string) => {
      let d = 0;
      for (let p = inBox?.get(id); p; p = inBox?.get(p)) d++;
      return d;
    };
    // React Flow wants a box before anything inside it.
    const order = [...drawn].sort((a, b) => depthOf(a) - depthOf(b));
    const out: FlowNode[] = [];
    for (const id of order) {
      const node = graph.nodes.get(id);
      const pos = positions[id];
      if (!node || !pos) continue;
      const parentId = inBox?.get(id);
      // Inside a box the parent's name is the box itself; on its own a
      // card, or a box, says what it is part of.
      const parentNode = !parentId && node.parentId ? graph.nodes.get(node.parentId) : undefined;
      const parent = parentNode ? { reference: parentNode.reference, title: parentNode.title } : undefined;
      const children = childCount(graph, id);
      const search = highlight && highlightsNode(hits, id) ? { query: highlight, body: !!highlightBody } : undefined;
      if (boxes?.has(id)) {
        const width = pos.width ?? CARD_WIDTH;
        const height = pos.height ?? CARD_HEIGHT;
        out.push({
          id,
          type: "box",
          position: { x: pos.x, y: pos.y },
          parentId,
          data: {
            node,
            state: nodeState(node),
            parent,
            focused: id === focus,
            onOpen: () => onSelect(id),
            moved,
            moving: animating || cameraMoving,
            search,
            children,
            width,
            height,
            depth: depthOf(id),
            dimmed: !!dimmed?.has(id),
            pulse: pulse?.id === id ? pulse.n : 0,
            preview: id === preview,
          } satisfies BoxData,
          // Size and handles given, not left to be measured: see nodeHandles.
          width,
          height,
          measured: { width, height },
          handles: nodeHandles(width, height, 0),
          className: entering.has(id) ? "graph-entering" : undefined,
          zIndex: -1,
          draggable: false,
          connectable: false,
        });
        continue;
      }
      out.push({
        id,
        type: "card",
        position: { x: pos.x, y: pos.y },
        parentId,
        data: {
          node,
          state: nodeState(node),
          parent,
          focused: id === focus,
          onChain: [...chain].some((k) => k.startsWith(`${id}>`) || k.endsWith(`>${id}`)),
          // A satisfied card (done, or dropped and not a gate) waits on
          // nothing, as its panel says (console#111): no hidden blockers.
          waiting: satisfied(node) ? 0 : openBlockers(graph, id).filter((b) => !drawn.has(b)).length,
          onOpen: () => onSelect(id),
          moved,
          moving: animating || cameraMoving,
          dimmed: !!dimmed?.has(id),
          pulse: pulse?.id === id ? pulse.n : 0,
          preview: id === preview,
          search,
          children,
        } satisfies CardData,
        // Above its neighbors while it jumps.
        zIndex: id === preview ? 10 : undefined,
        // Size and handles given, not left to be measured: see nodeHandles.
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        measured: { width: CARD_WIDTH, height: CARD_HEIGHT },
        handles: CARD_HANDLES,
        className: entering.has(id) ? "graph-entering" : undefined,
        draggable: false,
        connectable: false,
      });
    }
    return out;
  }, [laid, graph, focus, chain, onSelect, moved, entering, animating, cameraMoving, dimmed, pulse, preview, highlight, highlightBody, hits]);

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      (laid?.edges ?? []).map(([from, to]) => {
        const hot = chain.has(`${from}>${to}`);
        return {
          id: `${from}>${to}`,
          source: from,
          target: to,
          type: "routed",
          data: { route: laid?.layout.routes[`${from}>${to}`] } satisfies RoutedData,
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: hot ? "var(--color-accent)" : "var(--color-border-strong)" },
          style: { stroke: hot ? "var(--color-accent)" : "var(--color-border-strong)", strokeWidth: hot ? 2 : 1.25 },
          zIndex: hot ? 2 : 1,
          className: dimmed?.has(from) || dimmed?.has(to) ? "graph-dimmed" : undefined,
        };
      }),
    [laid, chain, dimmed],
  );

  return (
    <ReactFlow
      ref={canvasRef}
      className={animating ? "graph-animating" : undefined}
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      forceColorMode="dark"
      minZoom={MIN_ZOOM}
      maxZoom={1.75}
      nodesConnectable={false}
      elementsSelectable={false}
      // Design-tool controls (console#119): a two-finger drag on a
      // trackpad, or a mouse wheel, pans, at 0.8 of the wheel's delta (the
      // user's pick: React Flow's default 0.5 felt heavy); a pinch or
      // Ctrl+wheel zooms (React Flow sends a pinch as a wheel with
      // ctrlKey). A left-button drag on empty canvas does nothing; a
      // middle-button drag pans.
      // panOnDrag is [1] rather than false because false also refuses
      // every touchstart, which would take one-finger pan and pinch away
      // from touch screens; a touch has button 0 and passes the list's
      // filter. selectionOnDrag would draw nothing here: React Flow draws
      // its selection box only when elements are selectable.
      panOnScroll
      panOnScrollSpeed={0.8}
      panOnDrag={PAN_ON_DRAG}
      onNodeClick={(_, n) => {
        closePopovers();
        onSelect(n.id);
      }}
      onMoveStart={() => {
        // Once per gesture. With panOnScroll, React Flow calls this for
        // every wheel event of a pinch but onMoveEnd once, 150ms after the
        // last; closing popovers again mid-pinch would note the card the
        // pointer has since come to rest on, and its popover would stay
        // shut when the zoom ends.
        if (gestureActive.current) return;
        gestureActive.current = true;
        // A user's gesture takes the camera from any fit or locate on its way.
        hitsToken.current++;
        hitsInFlight.current = undefined;
        pendingLocate.current = undefined;
        closePopovers();
        setCameraMoving(true);
      }}
      onMoveEnd={() => {
        // The camera has come to rest: note where the pointer rests, as
        // when a glide ends.
        const rest = () => {
          gestureActive.current = false;
          noteRest();
          setCameraMoving(false);
        };
        if (!gestureActive.current) return rest();
        // The user's gesture: over once the canvas has been quiet for
        // GESTURE_QUIET_MS with nothing pressed; until then, check again.
        // Its own end comes just then, so it rests at once; a stray end
        // waits for the user to stop; and an end React Flow replaced can't
        // leave it stuck.
        const settle = () => {
          clearTimeout(settleTimer.current);
          const quiet = performance.now() - lastWheel.current;
          if (pointersDown.current.size === 0 && quiet >= GESTURE_QUIET_MS) rest();
          else settleTimer.current = setTimeout(settle, Math.max(GESTURE_QUIET_MS - quiet, 0) + 16);
        };
        settle();
      }}
      proOptions={{ hideAttribution: true }}
      style={{ background: "var(--color-bg)" }}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-border)" />
      <Controls showInteractive={false} position="bottom-left" />
      {/* A wheel over the minimap zooms, even with design-tool controls
          on the canvas: the user's choice (console#119, audit L2). */}
      <MiniMap
        pannable
        zoomable
        position="bottom-right"
        style={{ width: 140, height: 90 }}
        nodeColor={minimapFill}
        nodeStrokeColor={minimapStroke}
        nodeStrokeWidth={4}
        nodeClassName={minimapClass}
        maskColor="rgba(10,10,11,0.7)"
      />
    </ReactFlow>
  );
}

export function GraphCanvas(props: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

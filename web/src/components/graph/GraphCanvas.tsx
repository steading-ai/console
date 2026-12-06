import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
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
  useReactFlow,
  type Edge as FlowEdge,
  type EdgeProps,
  type Node as FlowNode,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Node } from "@/gen/skift/v1/skift_pb";
import { isGate, nodeState, openBlockers, type Grouping, type NodeState, type ProjectGraph } from "@/domain/graph";
import { cn } from "@/components/ui/cn";
import { BOX_HEADER, CARD_HEIGHT, CARD_WIDTH, layoutGraph, routedPath, type Layout, type Point } from "./layout";
import { StateIcon, stateStyle } from "./state";
import { NodeSummary } from "./NodeSummary";
import { AssigneeIcon, PriorityTag } from "./attributes";
import { HoverCard } from "@/components/ui/HoverCard";
import { fitPadding } from "./fit";

// The width of the colored bar down a card's left edge, which is what tells
// states apart once the graph is zoomed out too far to read the cards.
const BAR_WIDTH = 6;

interface CardData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  parent?: string;
  focused: boolean;
  onChain: boolean;
  // Open blockers outside the view.
  waiting: number;
  // Focuses the node, for the popover's "Open".
  onOpen: () => void;
  // Changes whenever the canvas pans or zooms, closing any open popover.
  moved: number;
}

const handle = "!h-1.5 !w-1.5 !border-0 !bg-border-strong";

function Card({ data }: NodeProps<FlowNode<CardData>>) {
  const { node, state, parent, focused, onChain, waiting, onOpen, moved } = data;
  const style = stateStyle[state];
  const closed = state === "done" || state === "dropped";
  return (
    <HoverCard
      className="block"
      delay={300}
      closeDelay={150}
      closeKey={moved}
      card={<NodeSummary node={node} state={state} onOpen={onOpen} />}
    >
      <div
        data-card
        style={{ width: CARD_WIDTH, height: CARD_HEIGHT, paddingLeft: BAR_WIDTH + 8 }}
        className={cn(
          "relative isolate flex cursor-pointer flex-col justify-center gap-0.5 rounded-md border bg-surface py-1.5 pr-2.5 text-left",
          focused ? "border-accent ring-2 ring-accent/40" : onChain ? "border-accent/60" : "border-border hover:border-border-strong",
        )}
      >
        {/* The state's color washed over the card, behind its text: what
            carries the color once the graph is zoomed out past the bar. */}
        <span className={cn("pointer-events-none absolute inset-0 -z-10 rounded-[5px]", style.tint)} />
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
          <span className="mono text-accent">{node.reference}</span>
          <span className={cn("mono", style.label)}>{state}</span>
          {waiting > 0 && <span className="mono text-faint" title="open blockers outside this view">· +{waiting} hidden</span>}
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
        {parent && <div data-testid="card-epic" className="shrink-0 truncate text-[10px] text-faint">in {parent}</div>}
        <Handle type="source" position={Position.Right} className={handle} />
      </div>
    </HoverCard>
  );
}

interface BoxData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  focused: boolean;
  width: number;
  height: number;
  depth: number;
}

// An epic, drawn around the children it holds. Its own edges attach to its
// sides, so a dependency on a whole epic reads as one.
function Box({ data }: NodeProps<FlowNode<BoxData>>) {
  const { node, state, focused, width, height, depth } = data;
  const style = stateStyle[state];
  return (
    <div
      style={{ width, height }}
      className={cn(
        "rounded-lg border border-dashed",
        depth % 2 === 0 ? "bg-surface-2/40" : "bg-surface-3/40",
        focused ? "border-accent" : "border-border-strong",
      )}
    >
      <Handle type="target" position={Position.Left} className={handle} />
      <div
        style={{ height: BOX_HEADER }}
        className="flex cursor-pointer items-center gap-1.5 truncate px-3 text-[11px] hover:text-text"
        title="focus this epic"
      >
        <StateIcon state={state} />
        <span className="mono text-accent">{node.reference}</span>
        <span data-testid="box-title" className="truncate font-semibold text-text">{node.title}</span>
        <span className={cn("mono shrink-0", style.label)}>{state}</span>
        {isGate(node) && <AssigneeIcon node={node} />}
        <PriorityTag priority={node.priority} />
      </div>
      <Handle type="source" position={Position.Right} className={handle} />
    </div>
  );
}

const nodeTypes = { card: Card, box: Box };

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

// Fits the layout once its cards are measured, with padding that keeps
// whatever is drawn over the canvas clear: its own panels (the minimap and
// the zoom controls) and the caller's overlays (the legend). Rendered
// inside ReactFlow, which is keyed on the layout, so it fits each layout
// once, measuring the overlays as they are when that layout lands.
function FitClear({ canvas, overlays }: { canvas: RefObject<HTMLDivElement | null>; overlays?: RefObject<HTMLElement | null>[] }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const domNode = canvas.current;
    if (!domNode) return;
    const rects = [
      ...domNode.querySelectorAll(".react-flow__panel"),
      ...(overlays ?? []).flatMap((r) => (r.current ? [r.current] : [])),
    ].map((e) => e.getBoundingClientRect());
    // fitView waits for the cards to be measured before it fits.
    void fitView({ padding: fitPadding(domNode.getBoundingClientRect(), rects), maxZoom: 1 });
    // Once per layout: refitting on a later render would undo the user's pan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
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
}

function Canvas({ graph, ids, grouping, focus, chain, onSelect, overlays }: GraphCanvasProps) {
  const [layout, setLayout] = useState<Layout | undefined>();
  const positions = layout?.positions;
  // Bumped on every new layout. ReactFlow is keyed on it, so each layout
  // mounts fresh and FitClear fits it once the cards are measured.
  const [layoutVersion, setLayoutVersion] = useState(0);
  // Bumped when the canvas starts to pan or zoom; cards close their
  // popovers on it, so none is left floating where its card used to be.
  const [moved, setMoved] = useState(0);
  // ReactFlow's own wrapper: the box the fit fills.
  const canvasRef = useRef<HTMLDivElement>(null);

  const drawn = grouping?.ids ?? ids;
  const boxes = grouping?.boxes;
  const inBox = grouping?.inBox;

  const visibleEdges = useMemo(() => {
    const list: [string, string][] = [];
    for (const to of drawn) for (const from of graph.blockers.get(to) ?? []) if (drawn.has(from)) list.push([from, to]);
    return list;
  }, [graph, drawn]);

  // Lay out again only when the set of drawn nodes, edges or boxes
  // changes, not on every poll that returns the same shape.
  const shapeKey = useMemo(
    () =>
      [...drawn].sort().join(",") +
      "|" +
      visibleEdges.map((e) => e.join(">")).sort().join(",") +
      "|" +
      [...(inBox ?? [])].map(([c, p]) => `${c}<${p}`).sort().join(","),
    [drawn, visibleEdges, inBox],
  );
  useEffect(() => {
    let canceled = false;
    void layoutGraph([...drawn], visibleEdges, inBox, boxes).then((l) => {
      if (!canceled) {
        setLayout(l);
        setLayoutVersion((v) => v + 1);
      }
    });
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shapeKey]);

  const flowNodes = useMemo<FlowNode[]>(() => {
    if (!positions) return [];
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
      if (boxes?.has(id)) {
        out.push({
          id,
          type: "box",
          position: { x: pos.x, y: pos.y },
          parentId,
          data: {
            node,
            state: nodeState(node),
            focused: id === focus,
            width: pos.width ?? CARD_WIDTH,
            height: pos.height ?? CARD_HEIGHT,
            depth: depthOf(id),
          } satisfies BoxData,
          style: { width: pos.width, height: pos.height },
          zIndex: -1,
          draggable: false,
          connectable: false,
        });
        continue;
      }
      // Inside a box the parent's name is the box itself; on its own the
      // card says what it is part of.
      const parent = !parentId && node.parentId ? graph.nodes.get(node.parentId) : undefined;
      out.push({
        id,
        type: "card",
        position: { x: pos.x, y: pos.y },
        parentId,
        data: {
          node,
          state: nodeState(node),
          parent: parent ? `${parent.reference} ${parent.title}` : undefined,
          focused: id === focus,
          onChain: [...chain].some((k) => k.startsWith(`${id}>`) || k.endsWith(`>${id}`)),
          waiting: openBlockers(graph, id).filter((b) => !drawn.has(b)).length,
          onOpen: () => onSelect(id),
          moved,
        } satisfies CardData,
        draggable: false,
        connectable: false,
      });
    }
    return out;
  }, [positions, drawn, graph, focus, chain, boxes, inBox, onSelect, moved]);

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      visibleEdges.map(([from, to]) => {
        const hot = chain.has(`${from}>${to}`);
        return {
          id: `${from}>${to}`,
          source: from,
          target: to,
          type: "routed",
          data: { route: layout?.routes[`${from}>${to}`] } satisfies RoutedData,
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: hot ? "var(--color-accent)" : "var(--color-border-strong)" },
          style: { stroke: hot ? "var(--color-accent)" : "var(--color-border-strong)", strokeWidth: hot ? 2 : 1.25 },
          zIndex: hot ? 2 : 1,
        };
      }),
    [visibleEdges, chain, layout],
  );

  return (
    <ReactFlow
      key={layoutVersion}
      ref={canvasRef}
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      forceColorMode="dark"
      minZoom={0.1}
      maxZoom={1.75}
      nodesConnectable={false}
      elementsSelectable={false}
      onNodeClick={(_, n) => onSelect(n.id)}
      onMoveStart={() => setMoved((m) => m + 1)}
      proOptions={{ hideAttribution: true }}
      style={{ background: "var(--color-bg)" }}
    >
      {positions && <FitClear canvas={canvasRef} overlays={overlays} />}
      <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-border)" />
      <Controls showInteractive={false} position="bottom-left" />
      <MiniMap
        pannable
        zoomable
        position="bottom-right"
        style={{ width: 140, height: 90 }}
        nodeColor="var(--color-surface-3)"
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

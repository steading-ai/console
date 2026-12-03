import { useEffect, useMemo, useState } from "react";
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
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Node } from "@/gen/skift/v1/skift_pb";
import { nodeState, openBlockers, type Grouping, type NodeState, type ProjectGraph } from "@/domain/graph";
import { cn } from "@/components/ui/cn";
import { BOX_HEADER, CARD_HEIGHT, CARD_WIDTH, layoutGraph, type Positions } from "./layout";

// Colors by skift's state, from the --color-state-* tokens in styles.css.
// Every state has its own; a closed node also strikes its title through.
// done and dropped have darker dots than labels: see styles.css.
export const stateStyle: Record<NodeState, { dot: string; label: string }> = {
  ready: { dot: "bg-state-ready", label: "text-state-ready" },
  claimed: { dot: "bg-state-claimed", label: "text-state-claimed" },
  held: { dot: "bg-state-held", label: "text-state-held" },
  blocked: { dot: "bg-state-blocked", label: "text-state-blocked" },
  open: { dot: "bg-state-open", label: "text-state-open" },
  done: { dot: "bg-state-done", label: "text-state-done-text" },
  dropped: { dot: "bg-state-dropped", label: "text-state-dropped-text" },
};

interface CardData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  parent?: string;
  focused: boolean;
  onChain: boolean;
  // Open blockers outside the view.
  waiting: number;
}

const handle = "!h-1.5 !w-1.5 !border-0 !bg-border-strong";

function Card({ data }: NodeProps<FlowNode<CardData>>) {
  const { node, state, parent, focused, onChain, waiting } = data;
  const style = stateStyle[state];
  const closed = state === "done" || state === "dropped";
  return (
    <div
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT }}
      className={cn(
        "flex cursor-pointer flex-col justify-center gap-0.5 rounded-md border bg-surface px-2.5 py-1.5 text-left",
        focused ? "border-accent ring-2 ring-accent/40" : onChain ? "border-accent/60" : "border-border hover:border-border-strong",
      )}
    >
      <Handle type="target" position={Position.Left} className={handle} />
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", style.dot)} />
        <span className="mono text-accent">{node.reference}</span>
        <span className={cn("mono", style.label)}>{state}</span>
        {waiting > 0 && <span className="mono text-faint" title="open blockers outside this view">· +{waiting} hidden</span>}
      </div>
      <div className={cn("line-clamp-2 text-[12px] leading-tight", closed ? "text-muted line-through decoration-faint" : "text-text")}>
        {node.title}
      </div>
      {parent && <div className="truncate text-[10px] text-faint">in {parent}</div>}
      <Handle type="source" position={Position.Right} className={handle} />
    </div>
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
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", style.dot)} />
        <span className="mono text-accent">{node.reference}</span>
        <span className="truncate font-semibold text-text">{node.title}</span>
        <span className={cn("mono shrink-0", style.label)}>{state}</span>
      </div>
      <Handle type="source" position={Position.Right} className={handle} />
    </div>
  );
}

const nodeTypes = { card: Card, box: Box };

export interface GraphCanvasProps {
  graph: ProjectGraph;
  ids: Set<string>;
  // When set, ids are drawn inside their epics and grouping.ids is what is drawn.
  grouping?: Grouping;
  focus?: string;
  chain: Set<string>;
  onSelect: (id: string) => void;
}

function Canvas({ graph, ids, grouping, focus, chain, onSelect }: GraphCanvasProps) {
  const [positions, setPositions] = useState<Positions | undefined>();
  // Bumped on every new layout. ReactFlow is keyed on it, so each layout
  // mounts fresh and its fitView prop fits it once the cards are measured.
  const [layoutVersion, setLayoutVersion] = useState(0);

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
    let cancelled = false;
    void layoutGraph([...drawn], visibleEdges, inBox, boxes).then((p) => {
      if (!cancelled) {
        setPositions(p);
        setLayoutVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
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
        } satisfies CardData,
        draggable: false,
        connectable: false,
      });
    }
    return out;
  }, [positions, drawn, graph, focus, chain, boxes, inBox]);

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      visibleEdges.map(([from, to]) => {
        const hot = chain.has(`${from}>${to}`);
        return {
          id: `${from}>${to}`,
          source: from,
          target: to,
          type: "smoothstep",
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: hot ? "var(--color-accent)" : "var(--color-border-strong)" },
          style: { stroke: hot ? "var(--color-accent)" : "var(--color-border-strong)", strokeWidth: hot ? 2 : 1.25 },
          zIndex: hot ? 2 : 1,
        };
      }),
    [visibleEdges, chain],
  );

  return (
    <ReactFlow
      key={layoutVersion}
      fitView
      fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      forceColorMode="dark"
      minZoom={0.1}
      maxZoom={1.75}
      nodesConnectable={false}
      elementsSelectable={false}
      onNodeClick={(_, n) => onSelect(n.id)}
      proOptions={{ hideAttribution: true }}
      style={{ background: "var(--color-bg)" }}
    >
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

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
import { nodeState, openBlockers, type NodeState, type ProjectGraph } from "@/domain/graph";
import { cn } from "@/components/ui/cn";
import { CARD_HEIGHT, CARD_WIDTH, layoutGraph, type Positions } from "./layout";

// Card colours by skift's state. Ready and claimed are the ones a person
// scans for, so they carry colour; blocked is the default condition of most
// of a backlog, so it stays quiet.
export const stateStyle: Record<NodeState, { dot: string; label: string }> = {
  ready: { dot: "bg-ok", label: "text-ok" },
  claimed: { dot: "bg-live", label: "text-live" },
  held: { dot: "bg-wait", label: "text-wait" },
  blocked: { dot: "bg-faint", label: "text-muted" },
  open: { dot: "bg-muted", label: "text-muted" },
  done: { dot: "bg-done", label: "text-faint" },
  dropped: { dot: "bg-superseded", label: "text-faint" },
};

interface CardData extends Record<string, unknown> {
  node: Node;
  state: NodeState;
  parent?: string;
  focused: boolean;
  onChain: boolean;
  waiting: number;
}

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
        closed && "opacity-55",
      )}
    >
      <Handle type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-border-strong" />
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
      <Handle type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-border-strong" />
    </div>
  );
}

const nodeTypes = { card: Card };

export interface GraphCanvasProps {
  graph: ProjectGraph;
  ids: Set<string>;
  focus?: string;
  chain: Set<string>;
  onSelect: (id: string) => void;
}

function Canvas({ graph, ids, focus, chain, onSelect }: GraphCanvasProps) {
  const [positions, setPositions] = useState<Positions | undefined>();
  // Bumped on every new layout. ReactFlow is keyed on it, so each layout
  // mounts fresh and its fitView prop fits it once the cards are measured.
  const [layoutVersion, setLayoutVersion] = useState(0);

  const visibleEdges = useMemo(() => {
    const list: [string, string][] = [];
    for (const to of ids) for (const from of graph.blockers.get(to) ?? []) if (ids.has(from)) list.push([from, to]);
    return list;
  }, [graph, ids]);

  // Lay out again only when the set of drawn nodes or edges changes, not
  // on every poll that returns the same shape.
  const shapeKey = useMemo(
    () => [...ids].sort().join(",") + "|" + visibleEdges.map((e) => e.join(">")).sort().join(","),
    [ids, visibleEdges],
  );
  useEffect(() => {
    let cancelled = false;
    void layoutGraph([...ids], visibleEdges).then((p) => {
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

  const flowNodes = useMemo<FlowNode<CardData>[]>(() => {
    if (!positions) return [];
    const out: FlowNode<CardData>[] = [];
    for (const id of ids) {
      const node = graph.nodes.get(id);
      const pos = positions[id];
      if (!node || !pos) continue;
      const parent = node.parentId ? graph.nodes.get(node.parentId) : undefined;
      out.push({
        id,
        type: "card",
        position: pos,
        data: {
          node,
          state: nodeState(node),
          parent: parent ? `${parent.reference} ${parent.title}` : undefined,
          focused: id === focus,
          onChain: [...chain].some((k) => k.startsWith(`${id}>`) || k.endsWith(`>${id}`)),
          waiting: openBlockers(graph, id).filter((b) => !ids.has(b)).length,
        },
        draggable: false,
        connectable: false,
      });
    }
    return out;
  }, [positions, ids, graph, focus, chain]);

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
          zIndex: hot ? 1 : 0,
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

import ELK, { type ElkExtendedEdge, type ElkNode, type ElkPort } from "elkjs/lib/elk.bundled.js";

export const CARD_WIDTH = 248;
export const CARD_HEIGHT = 68;
// Room at the top of a box for its title.
export const BOX_HEADER = 34;

const elk = new ELK();

export interface Placed {
  // Relative to the box the node sits in, or to the canvas when in none.
  x: number;
  y: number;
  // Set for boxes, whose size ELK works out from what they hold.
  width?: number;
  height?: number;
}

export type Positions = Record<string, Placed>;

export interface Point {
  x: number;
  y: number;
}

// An edge's path as ELK routed it around the nodes, in canvas coordinates:
// start, bend points, end. Keyed "from>to".
export type Routes = Record<string, Point[]>;

export interface Layout {
  positions: Positions;
  routes: Routes;
}

const layered = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.spacing.nodeNode": "20",
  // Room between edges and the nodes they pass, and between parallel edges,
  // so a routed edge never runs along a card's border.
  "elk.spacing.edgeNode": "16",
  "elk.layered.spacing.edgeNodeBetweenLayers": "20",
  "elk.spacing.edgeEdge": "10",
  "elk.layered.spacing.edgeEdgeBetweenLayers": "10",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.separateConnectedComponents": "true",
  "elk.spacing.componentComponent": "48",
};

const inPort = (id: string) => `${id}:in`;
const outPort = (id: string) => `${id}:out`;

// A card's two ports sit where React Flow draws its handles: the middle of
// its left side (what it waits on comes in) and of its right side (what
// waits on it goes out), so ELK's routes start and end at the handles.
function cardPorts(id: string): ElkPort[] {
  return [
    { id: inPort(id), x: 0, y: CARD_HEIGHT / 2, width: 0, height: 0, layoutOptions: { "elk.port.side": "WEST" } },
    { id: outPort(id), x: CARD_WIDTH, y: CARD_HEIGHT / 2, width: 0, height: 0, layoutOptions: { "elk.port.side": "EAST" } },
  ];
}

// A box's size is ELK's to decide, so its ports keep only their sides.
function boxPorts(id: string): ElkPort[] {
  return [
    { id: inPort(id), width: 0, height: 0, layoutOptions: { "elk.port.side": "WEST" } },
    { id: outPort(id), width: 0, height: 0, layoutOptions: { "elk.port.side": "EAST" } },
  ];
}

// layoutGraph places each id left to right by dependency: a node sits to the
// right of everything it waits on (ELK's layered algorithm, ADR-005's
// choice), and routes every edge orthogonally around the nodes in its way.
// Edges are [from, to] pairs between ids. With `inBox`, an id mapped to a
// box is laid out inside it, and boxes nest; edges may cross box boundaries,
// which ELK routes with the whole hierarchy in view.
export async function layoutGraph(
  ids: string[],
  edges: [string, string][],
  inBox: Map<string, string> = new Map(),
  boxes: Set<string> = new Set(),
): Promise<Layout> {
  const elkNodes = new Map<string, ElkNode>();
  for (const id of ids) {
    elkNodes.set(
      id,
      boxes.has(id)
        ? {
            id,
            children: [],
            ports: boxPorts(id),
            layoutOptions: {
              ...layered,
              "elk.portConstraints": "FIXED_SIDE",
              "elk.padding": `[top=${BOX_HEADER},left=14,bottom=14,right=14]`,
              "elk.separateConnectedComponents": "false",
            },
          }
        : {
            id,
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            ports: cardPorts(id),
            layoutOptions: { "elk.portConstraints": "FIXED_POS" },
          },
    );
  }
  const elkEdges: ElkExtendedEdge[] = edges.map(([from, to]) => ({
    id: `${from}>${to}`,
    sources: [outPort(from)],
    targets: [inPort(to)],
  }));
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      ...layered,
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      // Edge points relative to the canvas, as React Flow draws edges;
      // node positions stay relative to their box, as React Flow places
      // nodes inside a parent.
      "elk.json.edgeCoords": "ROOT",
    },
    children: [],
    edges: elkEdges,
  };
  for (const id of ids) {
    const box = inBox.get(id);
    const parent = box ? elkNodes.get(box) : undefined;
    (parent ?? root).children!.push(elkNodes.get(id)!);
  }

  const result = await elk.layout(root);
  const positions: Positions = {};
  const walk = (n: ElkNode) => {
    for (const c of n.children ?? []) {
      positions[c.id] = boxes.has(c.id)
        ? { x: c.x ?? 0, y: c.y ?? 0, width: c.width, height: c.height }
        : { x: c.x ?? 0, y: c.y ?? 0 };
      walk(c);
    }
  };
  walk(result);

  const routes: Routes = {};
  const collect = (n: ElkNode) => {
    for (const e of n.edges ?? []) {
      const s = e.sections?.[0];
      if (s) routes[e.id] = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
    }
    for (const c of n.children ?? []) collect(c);
  };
  collect(result);
  return { positions, routes };
}

// routedPath draws a route as an SVG path: straight segments between its
// points, each bend rounded with a corner of up to `radius`, never more
// than half of either segment it joins, so short jogs stay square.
export function routedPath(points: Point[], radius = 6): string {
  if (points.length < 2) return "";
  const f = (n: number) => Math.round(n * 100) / 100;
  let d = `M${f(points[0].x)},${f(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [prev, cur, next] = [points[i - 1], points[i], points[i + 1]];
    const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const outLen = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r <= 0) {
      d += ` L${f(cur.x)},${f(cur.y)}`;
      continue;
    }
    const a = { x: cur.x + ((prev.x - cur.x) / inLen) * r, y: cur.y + ((prev.y - cur.y) / inLen) * r };
    const b = { x: cur.x + ((next.x - cur.x) / outLen) * r, y: cur.y + ((next.y - cur.y) / outLen) * r };
    d += ` L${f(a.x)},${f(a.y)} Q${f(cur.x)},${f(cur.y)} ${f(b.x)},${f(b.y)}`;
  }
  const last = points[points.length - 1];
  return `${d} L${f(last.x)},${f(last.y)}`;
}

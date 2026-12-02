import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";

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

const layered = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.spacing.nodeNode": "20",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.separateConnectedComponents": "true",
  "elk.spacing.componentComponent": "48",
};

// layoutGraph places each id left to right by dependency: a node sits to the
// right of everything it waits on (ELK's layered algorithm, ADR-005's
// choice). Edges are [from, to] pairs between ids. With `inBox`, an id
// mapped to a box is laid out inside it, and boxes nest; edges may cross
// box boundaries, which ELK routes with the whole hierarchy in view.
export async function layoutGraph(
  ids: string[],
  edges: [string, string][],
  inBox: Map<string, string> = new Map(),
  boxes: Set<string> = new Set(),
): Promise<Positions> {
  const elkNodes = new Map<string, ElkNode>();
  for (const id of ids) {
    elkNodes.set(
      id,
      boxes.has(id)
        ? {
            id,
            children: [],
            layoutOptions: {
              ...layered,
              "elk.padding": `[top=${BOX_HEADER},left=14,bottom=14,right=14]`,
              "elk.separateConnectedComponents": "false",
            },
          }
        : { id, width: CARD_WIDTH, height: CARD_HEIGHT },
    );
  }
  const root: ElkNode = {
    id: "root",
    layoutOptions: { ...layered, "elk.hierarchyHandling": "INCLUDE_CHILDREN" },
    children: [],
    edges: edges.map(([from, to], i) => ({ id: `e${i}`, sources: [from], targets: [to] })),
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
  return positions;
}

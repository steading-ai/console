import ELK from "elkjs/lib/elk.bundled.js";

export const CARD_WIDTH = 248;
export const CARD_HEIGHT = 68;

const elk = new ELK();

export interface Positions {
  [id: string]: { x: number; y: number };
}

// layoutGraph places each id left to right by dependency: a node sits to the
// right of everything it waits on (ELK's layered algorithm, ADR-005's
// choice). Edges are [from, to] pairs between ids in `ids`.
export async function layoutGraph(ids: string[], edges: [string, string][]): Promise<Positions> {
  const result = await elk.layout({
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.spacing.nodeNode": "20",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.separateConnectedComponents": "true",
      "elk.spacing.componentComponent": "48",
    },
    children: ids.map((id) => ({ id, width: CARD_WIDTH, height: CARD_HEIGHT })),
    edges: edges.map(([from, to], i) => ({ id: `e${i}`, sources: [from], targets: [to] })),
  });
  const positions: Positions = {};
  for (const c of result.children ?? []) positions[c.id] = { x: c.x ?? 0, y: c.y ?? 0 };
  return positions;
}

import { AssigneeKind, EdgeKind, Status, type Edge, type Node } from "@/gen/skift/v1/skift_pb";

// A project's blocking graph, for the project page's graph view
// (docs/domain-model.md §Addresses: /projects/{slug}?view=graph). Nodes and
// edges are skift's; nothing here computes readiness, which is skift's own
// derivation (§Edge). What this adds is navigation over the edges: who a
// node waits on, who waits on it, and how far either reaches.
export interface ProjectGraph {
  nodes: Map<string, Node>;
  // id → ids of the nodes it waits on (the `from` of each BLOCKS edge into it).
  blockers: Map<string, string[]>;
  // id → ids of the nodes waiting on it (the `to` of each BLOCKS edge out of it).
  dependents: Map<string, string[]>;
  // parent id → child ids, from each node's parent_id.
  children: Map<string, string[]>;
  // BLOCKS edges with one end outside the project's nodes: cross-project
  // dependencies, counted so the view can say they exist.
  external: number;
}

export type NodeState = "done" | "dropped" | "held" | "claimed" | "ready" | "blocked" | "open";

// Every state, in the order the legend lists them.
export const nodeStates: NodeState[] = ["ready", "claimed", "held", "blocked", "open", "done", "dropped"];

// The one word a node's card shows, from skift's status and derived flags,
// in the order a person would want to know it: a closed node is closed
// whatever else is true, and a hold parks a node whatever its edges say.
export function nodeState(n: Node): NodeState {
  if (n.status === Status.DONE) return "done";
  if (n.status === Status.DROPPED) return "dropped";
  if (n.held) return "held";
  if (n.claimed) return "claimed";
  if (n.ready) return "ready";
  if (n.blocked) return "blocked";
  return "open";
}

// How many children a node has, and how many are in each state.
export interface ChildCount {
  total: number;
  byState: Partial<Record<NodeState, number>>;
}

// A node's direct children counted by state, or nothing for a node with
// none (console#59, console#104).
export function childCount(g: ProjectGraph, id: string): ChildCount | undefined {
  const kids = g.children.get(id) ?? [];
  if (kids.length === 0) return undefined;
  const byState: ChildCount["byState"] = {};
  for (const k of kids) {
    const kid = g.nodes.get(k);
    if (kid) byState[nodeState(kid)] = (byState[nodeState(kid)] ?? 0) + 1;
  }
  return { total: kids.length, byState };
}

export function isClosed(n: Node | undefined): boolean {
  return n?.status === Status.DONE || n?.status === Status.DROPPED;
}

function push(m: Map<string, string[]>, k: string, v: string) {
  const list = m.get(k);
  if (list) {
    if (!list.includes(v)) list.push(v);
  } else m.set(k, [v]);
}

export function buildGraph(nodes: Node[], edges: Edge[]): ProjectGraph {
  const g: ProjectGraph = {
    nodes: new Map(nodes.map((n) => [n.id, n])),
    blockers: new Map(),
    dependents: new Map(),
    children: new Map(),
    external: 0,
  };
  const seen = new Set<string>();
  for (const e of edges) {
    if (e.kind !== EdgeKind.BLOCKS) continue;
    const key = `${e.from}>${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!g.nodes.has(e.from) || !g.nodes.has(e.to)) {
      g.external++;
      continue;
    }
    push(g.blockers, e.to, e.from);
    push(g.dependents, e.from, e.to);
  }
  for (const n of nodes) {
    if (n.parentId && g.nodes.has(n.parentId)) push(g.children, n.parentId, n.id);
  }
  return g;
}

// Every node reachable from `from` by following `next`, up to `depth` hops
// (Infinity for all of them). `from` itself is not included.
function reach(next: Map<string, string[]>, from: string, depth: number): Map<string, number> {
  const dist = new Map<string, number>();
  let frontier = [from];
  for (let d = 1; d <= depth && frontier.length > 0; d++) {
    const nextFrontier: string[] = [];
    for (const id of frontier) {
      for (const n of next.get(id) ?? []) {
        if (n === from || dist.has(n)) continue;
        dist.set(n, d);
        nextFrontier.push(n);
      }
    }
    frontier = nextFrontier;
  }
  return dist;
}

// What `id` waits on, transitively: id → hops away.
export function upstream(g: ProjectGraph, id: string, depth = Infinity): Map<string, number> {
  return reach(g.blockers, id, depth);
}

// What waits on `id`, transitively: id → hops away.
export function downstream(g: ProjectGraph, id: string, depth = Infinity): Map<string, number> {
  return reach(g.dependents, id, depth);
}

export interface ViewOptions {
  // A node id to center on; without one the whole project is shown.
  focus?: string;
  // Hops upstream and downstream of the focus. Ignored without a focus.
  up: number;
  down: number;
  // Whether done and dropped nodes are shown. The focus always is.
  showClosed: boolean;
  // Whether unconnected nodes are shown: those related to nothing drawn (no
  // blocking edge, no parent, no child drawn; console#93). With "show done"
  // off that means related to nothing that isn't done. Without a focus they
  // are most of a backlog and say nothing about its shape.
  showIsolated?: boolean;
}

// Every node contained in `id`, at any depth: its children, theirs, and so
// on. `id` itself is not included.
function descendants(g: ProjectGraph, id: string): Set<string> {
  return new Set(reach(g.children, id, Infinity).keys());
}

// The ids the view draws. Focusing an epic draws the work it contains too
// (console#60): every descendant, on top of the focus's own neighborhood.
// Descendants follow "show done" and "show unconnected" like any other
// node, and since being in an epic is a relationship (console#93), an open
// descendant whose parent is drawn is never unconnected. Only the focus's
// own neighborhood is followed; a child's blockers outside the set are left
// to the card's hidden count.
export function visibleIds(g: ProjectGraph, o: ViewOptions): Set<string> {
  let ids: Set<string>;
  if (o.focus && g.nodes.has(o.focus)) {
    ids = new Set([
      o.focus,
      ...upstream(g, o.focus, o.up).keys(),
      ...downstream(g, o.focus, o.down).keys(),
      ...descendants(g, o.focus),
    ]);
  } else {
    ids = new Set(g.nodes.keys());
  }
  if (!o.showClosed) {
    for (const id of [...ids]) {
      if (id !== o.focus && isClosed(g.nodes.get(id))) ids.delete(id);
    }
  }
  if (o.showIsolated === false) {
    // "Unconnected" means related to nothing drawn (console#93): no blocking
    // edge to another drawn node, and no parent or child drawn either, since
    // being part of an epic is a relationship. Judged against what "show
    // done" leaves, so with it off, a relationship with a done node doesn't
    // count: an open epic with an open child is drawn whatever its edges,
    // one whose children are all done is not, and an open child of a done
    // epic is unconnected unless otherwise related, even when the epic is
    // drawn as a box around a sibling (an epic shouldn't be done before its
    // children are). An open sub-epic of a drawn epic is related to it, and
    // stays, whatever is under it.
    const shown = new Set(ids);
    const linked = (id: string) =>
      (g.blockers.get(id) ?? []).some((b) => shown.has(b)) ||
      (g.dependents.get(id) ?? []).some((d) => shown.has(d)) ||
      shown.has(g.nodes.get(id)?.parentId ?? "") ||
      (g.children.get(id) ?? []).some((c) => shown.has(c));
    for (const id of [...ids]) {
      if (id !== o.focus && !linked(id)) ids.delete(id);
    }
  }
  return ids;
}

// Whether a node is out of the way: done, or dropped and not a gate. skift
// counts such a predecessor as satisfied; a dropped gate is not, and still
// blocks what depends on it (docs/domain-model.md §Gates). A satisfied node
// holds nothing up and waits on nothing (console#111). An unknown id is not
// satisfied: nothing is known about it.
export function satisfied(n: Node | undefined): boolean {
  if (!n) return false;
  return n.status === Status.DONE || (n.status === Status.DROPPED && !isGate(n));
}

// Whether a node still stands in the way of what depends on it: open, or a
// dropped gate.
const inTheWay = (n: Node | undefined) => !!n && !satisfied(n);

// A dropped gate: it still blocks what depends on it, but nobody will work
// it, so it waits on nothing itself.
const droppedGate = (n: Node | undefined) => !!n && n.status === Status.DROPPED && isGate(n);

// The nodes `id` waits on directly that still block it: open ones, and
// dropped gates. A satisfied blocker no longer blocks.
export function openBlockers(g: ProjectGraph, id: string): string[] {
  return (g.blockers.get(id) ?? []).filter((b) => inTheWay(g.nodes.get(b)));
}

// An open node on one side of another, and how many hops away it is.
export interface Held {
  id: string;
  hops: number;
}

// The nodes reachable from `from` along `next` that still stand in the way,
// walking only through them: a satisfied node in between no longer holds
// anything up, so nothing is reached through it (console#109), while a
// dropped gate still does, and is walked through (console#111). Upstream
// it is listed: it is what holds the node up. Downstream (`waiters`) it
// isn't: dropped, it waits on nothing itself, though what is beyond it
// does. `from` itself is not included, whatever its state. Each node
// appears once, at its shortest distance; nearest first, then by number.
function openReach(g: ProjectGraph, next: Map<string, string[]>, from: string, waiters = false): Held[] {
  const found: Held[] = [];
  walkOpen(g, next, from, waiters, (ring, hops) => {
    const byNumber = ring.map((id) => ({ id, number: g.nodes.get(id)?.number ?? 0n }));
    byNumber.sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
    for (const { id } of byNumber) found.push({ id, hops });
  });
  return found;
}

// The walk behind openReach, a ring at a time, so a caller that needs only
// how many (mostBlocking) skips the sorting and the list. With `waiters`,
// a dropped gate is walked through but not handed to `visit`.
function walkOpen(g: ProjectGraph, next: Map<string, string[]>, from: string, waiters: boolean, visit: (ring: string[], hops: number) => void): void {
  const seen = new Set([from]);
  let frontier = [from];
  for (let hops = 1; frontier.length > 0; hops++) {
    const ring: string[] = [];
    for (const id of frontier) {
      for (const n of next.get(id) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        if (inTheWay(g.nodes.get(n))) ring.push(n);
      }
    }
    const listed = waiters ? ring.filter((n) => !droppedGate(g.nodes.get(n))) : ring;
    if (listed.length > 0) visit(listed, hops);
    frontier = ring;
  }
}

// Every node still in the way that `id` is held up by, directly or through
// others: the panel's "Waits on". Nothing for a satisfied node: it waits
// on nothing (console#111).
export function waitsOn(g: ProjectGraph, id: string): Held[] {
  if (satisfied(g.nodes.get(id))) return [];
  return openReach(g, g.blockers, id);
}

// Every node held up by `id`, directly or through others still in the way:
// the panel's "Waited on by", its header's count, and "Holding up the
// most". Nothing for a satisfied node: it holds nothing up (console#111).
export function waitedOnBy(g: ProjectGraph, id: string): Held[] {
  if (satisfied(g.nodes.get(id))) return [];
  return openReach(g, g.dependents, id, true);
}

// How many rows a "Waits on" or "Waited on by" list shows before folding
// the rest behind "show N more" (console#112).
export const HELD_SHOWN = 10;

// Splits a held list (nearest first) into the rows shown and the rows
// folded: every direct neighbor (one hop) is shown however many there are,
// then farther rows up to `limit` rows in all. A fold of a single row is
// not worth its button, so that row is shown instead.
export function foldHeld(held: Held[], limit = HELD_SHOWN): { shown: Held[]; folded: Held[] } {
  const direct = held.filter((h) => h.hops === 1).length;
  let keep = Math.max(direct, limit);
  if (held.length - keep <= 1) keep = held.length;
  return { shown: held.slice(0, keep), folded: held.slice(keep) };
}

// The nodes that would have no open blocker left once `id` closes: what
// finishing `id` unblocks. Whether they then become ready is still skift's
// call (a hold, or a parent's, can park them), so this says "unblocks",
// not "makes ready". Nothing for a satisfied node: finishing it is behind
// it, and it holds nothing up (console#111).
// A dropped gate neither: it can never be finished (console#111).
export function unblocks(g: ProjectGraph, id: string): string[] {
  const n = g.nodes.get(id);
  if (satisfied(n) || droppedGate(n)) return [];
  return (g.dependents.get(id) ?? []).filter((d) => {
    if (isClosed(g.nodes.get(d))) return false;
    const rest = openBlockers(g, d).filter((b) => b !== id);
    return rest.length === 0;
  });
}

// The longest chain of open blockers ending at `id`, first blocker first and
// `id` last: the most steps that still have to happen, one after another,
// before `id` can start. Skift refuses cycles, so the recursion ends; the
// guard is for a graph read mid-change. A satisfied node is the chain
// alone: nothing has to finish before it (console#111).
export function longestOpenChain(g: ProjectGraph, id: string): string[] {
  if (satisfied(g.nodes.get(id))) return [id];
  const memo = new Map<string, string[]>();
  const visiting = new Set<string>();
  const walk = (n: string): string[] => {
    const hit = memo.get(n);
    if (hit) return hit;
    if (visiting.has(n)) return [n];
    visiting.add(n);
    let best: string[] = [];
    for (const b of openBlockers(g, n)) {
      const chain = walk(b);
      if (chain.length > best.length) best = chain;
    }
    visiting.delete(n);
    const result = [...best, n];
    memo.set(n, result);
    return result;
  };
  return walk(id);
}

// Nodes still in the way ranked by how much waits on them, transitively
// (through nodes still in the way only, console#109): the nodes whose
// delay delays the most. A dropped gate ranks too: it still blocks
// (console#111). Ties keep the lower node number first.
export function mostBlocking(g: ProjectGraph, limit = 10): { id: string; waiting: number }[] {
  const ranked: { id: string; waiting: number; number: bigint }[] = [];
  for (const [id, n] of g.nodes) {
    if (!inTheWay(n)) continue;
    // waitedOnBy(g, id).length, without building and sorting the list.
    let waiting = 0;
    walkOpen(g, g.dependents, id, true, (ring) => (waiting += ring.length));
    if (waiting > 0) ranked.push({ id, waiting, number: n.number });
  }
  ranked.sort((a, b) => b.waiting - a.waiting || (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
  return ranked.slice(0, limit).map(({ id, waiting }) => ({ id, waiting }));
}

export interface Grouping {
  // Every id drawn: the visible ids plus the parents that box them.
  ids: Set<string>;
  // Ids drawn as boxes: ancestors of a visible node. An epic is any node
  // with children (docs/domain-model.md §Node), so these are the epics the
  // visible nodes belong to.
  boxes: Set<string>;
  // id → the box it sits in, for every id drawn inside one.
  inBox: Map<string, string>;
}

// groupByParent boxes the visible ids inside their ancestors. An ancestor is
// drawn as a box whatever its own status or edges, since it is there as the
// context its children sit in, not as a node in its own right; a closed or
// unconnected epic would otherwise vanish and take the grouping with it.
//
// With `within`, only that node's own subtree is grouped: its visible
// descendants sit in it and in the epics between, and it is boxed in none
// of its own ancestors. Everything else is left flat. This is how a focused
// epic draws as the container of its work with "group by epic" off
// (console#60).
export function groupByParent(g: ProjectGraph, visible: Set<string>, within?: string): Grouping {
  const ids = new Set(visible);
  const boxes = new Set<string>();
  const inBox = new Map<string, string>();
  const inside = within === undefined ? undefined : descendants(g, within);
  for (const id of visible) {
    if (inside && !inside.has(id)) continue;
    let child = id;
    let parent = g.nodes.get(child)?.parentId;
    const seen = new Set([child]);
    while (parent && g.nodes.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      boxes.add(parent);
      ids.add(parent);
      inBox.set(child, parent);
      if (parent === within) break;
      child = parent;
      parent = g.nodes.get(child)?.parentId;
    }
  }
  return { ids, boxes, inBox };
}

// A chain's consecutive pairs as edge keys ("from>to"), for highlighting.
export function chainEdges(chain: string[]): Set<string> {
  const keys = new Set<string>();
  for (let i = 1; i < chain.length; i++) keys.add(`${chain[i - 1]}>${chain[i]}`);
  return keys;
}

// Who may complete a node, from skift's assignee_kind. Unset means
// agent-eligible, never nobody's (skift docs/domain-model.md §Node), so
// only USER is a person's.
export type AssigneeKindName = "agent" | "user";

export function assigneeKindOf(n: Node): AssigneeKindName {
  return n.assigneeKind === AssigneeKind.USER ? "user" : "agent";
}

// A gate: work only a person can complete. Dropping one never satisfies
// the edge out of it, so a dropped gate keeps its dependents blocked
// (skift docs/domain-model.md §Gates).
export function isGate(n: Node): boolean {
  return assigneeKindOf(n) === "user";
}

// A node's kind: a free string skift never interprets, empty meaning its
// default, task.
export const kindOf = (n: Node): string => n.kind || "task";

// The kinds the console draws a glyph for: skift's conventional vocabulary,
// matched exactly as skift writes it, and "other" for any other string.
export type KindClass = "task" | "bug" | "spike" | "chore" | "other";

const kindClasses: readonly string[] = ["task", "bug", "spike", "chore"];

export function kindClass(n: Node): KindClass {
  return kindClassOf(kindOf(n));
}

// The same, for a kind by name (the filter's Kind chips have no node).
export const kindClassOf = (kind: string): KindClass => (kindClasses.includes(kind) ? (kind as KindClass) : "other");

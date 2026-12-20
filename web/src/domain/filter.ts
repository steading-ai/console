import { Priority, type Comment, type Node } from "@/gen/skift/v1/skift_pb";
import { isGate, kindOf, nodeState, nodeStates, type NodeState, type ProjectGraph } from "./graph";
import { textMatches, type TextOptions } from "./search";

export { kindOf };

// The project graph's search and filter criteria (console epic #10). Named
// GraphFilter so it never reads as skift's generated NodeFilter, which is the
// server's query shape, not this view's.
//
// Across facets a node must pass every one (AND). Within a single-valued facet
// (kind, state, priority, epic, assignee) the included values combine with OR,
// since a node has one value and AND could never match. Labels are
// multi-valued, so that facet carries an any/all mode. Every facet can also
// exclude values, and an exclusion wins over an inclusion of the same value.
// An empty facet does not narrow, so the empty filter matches every node.
//
// The filter is URL state (core principle 2): filterToSearch and
// filterFromSearch map it to one search param per facet, so a filtered view
// is a link and Back works.

export interface Facet<T> {
  include: T[];
  exclude: T[];
}

export type LabelsMode = "any" | "all";
export type GateMode = "any" | "only" | "none";
export type PriorityName = "p0" | "p1" | "p2" | "p3" | "p4";

export const priorityNames: PriorityName[] = ["p0", "p1", "p2", "p3", "p4"];

export interface GraphFilter {
  // The search text, and whether it also searches bodies (on by default,
  // console#122), done nodes' results and comments (both off by default,
  // console#123). Matching is domain/search.ts's textMatches.
  text: { query: string; body: boolean; result: boolean; comments: boolean };
  labels: Facet<string> & { mode: LabelsMode };
  // skift's free-form kind; unset counts as "task", skift's default.
  kind: Facet<string>;
  // The console's seven derived states (nodeState), not skift's three statuses.
  state: Facet<NodeState>;
  // Unset counts as p2, as the server treats it.
  priority: Facet<PriorityName>;
  // A gate is assignee_kind user; unset counts as agent (console#30).
  gate: GateMode;
  // Epics by node number. A node is in an epic when the epic is any of its
  // ancestors, not only its direct parent, so an epic's sub-epics come along.
  epic: Facet<number>;
  // Principal ids.
  assignee: Facet<string>;
}

const facet = <T>(): Facet<T> => ({ include: [], exclude: [] });

export function emptyFilter(): GraphFilter {
  return {
    text: { query: "", body: true, result: false, comments: false },
    labels: { ...facet<string>(), mode: "any" },
    kind: facet(),
    state: facet(),
    priority: facet(),
    gate: "any",
    epic: facet(),
    assignee: facet(),
  };
}

const facetEmpty = (f: Facet<unknown>) => f.include.length === 0 && f.exclude.length === 0;

// True when the filter narrows nothing. The body, result and comments toggles say how
// to search, not what to keep, so they alone leave a filter empty.
export function isEmpty(f: GraphFilter): boolean {
  return (
    f.text.query.trim() === "" &&
    facetEmpty(f.labels) &&
    facetEmpty(f.kind) &&
    facetEmpty(f.state) &&
    facetEmpty(f.priority) &&
    f.gate === "any" &&
    facetEmpty(f.epic) &&
    facetEmpty(f.assignee)
  );
}

// How many of the panel's facet groups narrow the filter (console#124): a
// group with any value included or excluded, and Gates unless "any". The
// text is not a facet, and labels' any | all mode alone narrows nothing.
export function activeFacets(f: GraphFilter): number {
  const facets = [f.labels, f.kind, f.state, f.priority, f.epic, f.assignee].filter((x) => !facetEmpty(x)).length;
  return facets + (f.gate === "any" ? 0 : 1);
}

export interface MatchContext {
  // The node's project graph, to walk a node's ancestors for the epic facet.
  graph: ProjectGraph;
  // Each node's comments and result by node id, loaded only while Comments
  // or Result is included (useNodeTexts). Bodies come with every read.
  texts?: NodeTexts;
  // Overrides the text matcher, given the trimmed query and the toggles.
  // The default is searchText.
  text?: (node: Node, text: GraphFilter["text"]) => boolean;
}

// What a per-node read (useNodeTexts) holds of a node beyond the graph's
// own read: its comments, and its result once it is done. Either may be
// absent: a read for Result alone reads only done nodes.
export interface NodeText {
  comments?: readonly Comment[];
  result?: string;
}
export type NodeTexts = ReadonlyMap<string, NodeText>;

// The fields a search reads beside the title, as its toggles say: the body,
// and the result and comments of the node, when read.
export function textOptions(node: Node, text: GraphFilter["text"], texts?: NodeTexts): TextOptions {
  const t = texts?.get(node.id);
  return { body: text.body, result: text.result ? t?.result : undefined, comments: text.comments ? t?.comments : undefined };
}

// Whether a node matches the search text: textMatches over the title, the
// body, result and comments when their toggles are on, and the node's
// reference.
export function searchText(node: Node, text: GraphFilter["text"], texts?: NodeTexts): boolean {
  return textMatches(node, text.query, textOptions(node, text, texts)).hit;
}

// A single-valued facet: an excluded value fails, then any included value
// passes, and an empty include list passes everything not excluded.
function single<T>(f: Facet<T>, v: T): boolean {
  if (f.exclude.includes(v)) return false;
  return f.include.length === 0 || f.include.includes(v);
}

// A multi-valued facet: any of the values may be excluded or included.
function multi<T>(f: Facet<T>, vs: T[], mode: LabelsMode): boolean {
  if (vs.some((v) => f.exclude.includes(v))) return false;
  if (f.include.length === 0) return true;
  return mode === "all" ? f.include.every((v) => vs.includes(v)) : f.include.some((v) => vs.includes(v));
}

export const priorityOf = (n: Node): PriorityName =>
  n.priority === Priority.UNSPECIFIED ? "p2" : (`p${n.priority - 1}` as PriorityName);

// Node numbers of every ancestor, nearest first. Stops at a cycle or a
// parent outside the project.
function ancestors(n: Node, g: ProjectGraph): number[] {
  const out: number[] = [];
  const seen = new Set([n.id]);
  for (let p = g.nodes.get(n.parentId); p && !seen.has(p.id); p = g.nodes.get(p.parentId)) {
    seen.add(p.id);
    out.push(Number(p.number));
  }
  return out;
}

export function matches(node: Node, f: GraphFilter, ctx: MatchContext): boolean {
  if (f.gate === "only" && !isGate(node)) return false;
  if (f.gate === "none" && isGate(node)) return false;
  if (!single(f.kind, kindOf(node))) return false;
  if (!single(f.state, nodeState(node))) return false;
  if (!single(f.priority, priorityOf(node))) return false;
  if (!single(f.assignee, node.assignee)) return false;
  // Any one ancestor in the included set puts the node in. Excluding an
  // epic hides the epic itself as well as everything under it; including one
  // keeps only what is under it.
  if (f.epic.exclude.includes(Number(node.number))) return false;
  if (!facetEmpty(f.epic) && !multi(f.epic, ancestors(node, ctx.graph), "any")) return false;
  if (!multi(f.labels, node.labels, f.labels.mode)) return false;
  const query = f.text.query.trim();
  const search = { ...f.text, query };
  if (query !== "" && !(ctx.text ? ctx.text(node, search) : searchText(node, search, ctx.texts))) return false;
  return true;
}

// How a facet holds one value: included, excluded, or not at all.
export type ValueMode = "include" | "exclude" | "off";

export const modeOf = <T>(f: Facet<T>, v: T): ValueMode =>
  f.include.includes(v) ? "include" : f.exclude.includes(v) ? "exclude" : "off";

// A chip's click: off → include → exclude → off. Changes the facet in place.
export function cycleValue<T>(f: Facet<T>, v: T): void {
  const mode = modeOf(f, v);
  if (mode === "include") f.include.splice(f.include.indexOf(v), 1);
  if (mode === "exclude") f.exclude.splice(f.exclude.indexOf(v), 1);
  if (mode === "off") f.include.push(v);
  if (mode === "include") f.exclude.push(v);
}

// Puts a value in the facet as `mode` says, in place: a dropdown's pick, its
// exclude control, a chosen chip's click and its remove (console#127). A
// value already held keeps its place in its list; one that moves goes last.
export function setMode<T>(f: Facet<T>, v: T, mode: ValueMode): void {
  const was = modeOf(f, v);
  if (was === mode) return;
  if (was !== "off") f[was].splice(f[was].indexOf(v), 1);
  if (mode !== "off") f[mode].push(v);
}

// A filter that includes done or dropped asks for closed nodes, so the page
// draws them whatever its "show done" toggle says; otherwise every hit would
// be hidden and the canvas empty.
export function showsClosed(f: GraphFilter): boolean {
  return f.state.include.some((s) => s === "done" || s === "dropped");
}

// What a filter does to the drawn graph: the drawn ids that are hits, and the
// drawn ids to dim. Every non-hit is dimmed, except an epic box with a hit
// somewhere inside it: the box stays lit as the context its hits sit in.
// Dimming never changes what is drawn, so the layout and camera hold still.
export function filterHits(
  drawn: Iterable<string>,
  f: GraphFilter,
  ctx: MatchContext,
  boxes?: Set<string>,
): { hits: Set<string>; dimmed: Set<string> } {
  const hits = new Set<string>();
  const lit = new Set<string>();
  const all = [...drawn];
  for (const id of all) {
    const n = ctx.graph.nodes.get(id);
    if (!n || !matches(n, f, ctx)) continue;
    hits.add(id);
    lit.add(id);
    const seen = new Set([id]);
    for (let p = ctx.graph.nodes.get(n.parentId); p && !seen.has(p.id); p = ctx.graph.nodes.get(p.parentId)) {
      seen.add(p.id);
      if (boxes?.has(p.id)) lit.add(p.id);
    }
  }
  return { hits, dimmed: new Set(all.filter((id) => !lit.has(id))) };
}

// The settled filter last seen, and the hits last fitted (sorted, joined).
export interface HitsFitState {
  key: string;
  hits: string;
}

// When the camera fits a filter's hits (console#65). Once per settled
// filter: `key` names the filter (its URL params), and a refresh that
// changes the hits under the same filter moves nothing. A new filter fits
// only if its hits differ from the last set fitted, and never to no hits.
// Returns the state to keep and the ids to fit, if any; the same state
// object when the filter hasn't changed.
export function nextHitsFit(last: HitsFitState, key: string, hits: Iterable<string>): { state: HitsFitState; fit?: string[] } {
  if (key === last.key) return { state: last };
  const ids = [...hits].sort();
  const sig = ids.join(",");
  if (ids.length === 0 || sig === last.hits) return { state: { ...last, key } };
  return { state: { key, hits: sig }, fit: ids };
}

// ── URL ─────────────────────────────────────────────────────────────────────
//
// One param per facet, values comma-separated, an excluded value prefixed
// with "-": labels=ui,-backend, labelsMode=all, kind=bug, state=-done,
// gate=only, q=popover. The router form-encodes the address, so each comma
// shows as %2C there: ?labels=ui%2C-backend&state=-done. A lone epic is
// written as a bare number, ?epic=7, as ?focus=7 is.
// Defaults are left out, so the empty filter adds nothing to the address.
// Body search is on by default (console#122), so qBody is written only to
// turn it off, qBody=false; an older link's qBody=true opens with it on.
// qResult and qComments are written only when on.
// Unknown values are dropped rather than erroring, so an old or hand-edited
// link still opens.
//
// The address normalizes: a value is kept once, and
// values a facet can't hold (an empty label, epic 0) are dropped. A filter
// holding those doesn't round-trip; console#12's controls should never
// build one. The query is kept exactly as typed, spaces and all, so a
// search box bound to ?q= can type "pop over"; matching and isEmpty trim it.

// Every param the filter owns, so closing filter mode can take them all
// out of the address.
export const filterParams = [
  "q",
  "qBody",
  "qResult",
  "qComments",
  "labels",
  "labelsMode",
  "kind",
  "state",
  "priority",
  "gate",
  "epic",
  "assignee",
] as const satisfies readonly (keyof FilterSearch)[];

// A type, not an interface, so it passes where a Record of params is wanted.
export type FilterSearch = {
  q?: string;
  qBody?: false;
  qResult?: true;
  qComments?: true;
  labels?: string;
  labelsMode?: "all";
  kind?: string;
  state?: string;
  priority?: string;
  gate?: "only" | "none";
  epic?: string | number;
  assignee?: string;
};

// Free-text values (labels, kinds, principals) may hold the list's own
// syntax, so a comma, a leading "-" and the escape character itself are
// percent-escaped inside a value.
const escape = (v: string) => v.replace(/%/g, "%25").replace(/,/g, "%2C").replace(/^-/, "%2D");
const unescape = (v: string) => v.replace(/%(25|2C|2D)/gi, (_, c: string) => decodeURIComponent(`%${c}`));

function encodeFacet<T>(f: Facet<T>, show: (v: T) => string = String): string | undefined {
  const parts = [...f.include.map((v) => escape(show(v))), ...f.exclude.map((v) => `-${escape(show(v))}`)];
  return parts.length ? parts.join(",") : undefined;
}

// Parse a comma list, keeping each value `read` accepts, once.
function decodeFacet<T>(raw: unknown, read: (v: string) => T | undefined): Facet<T> {
  const f = facet<T>();
  // The router hands back a bare number for "?epic=7", true for "?kind=true",
  // and a list for a repeated key, "?kind=bug&kind=chore".
  const scalar = (v: unknown) => (typeof v === "number" || typeof v === "boolean" ? String(v) : v);
  raw = Array.isArray(raw) ? raw.map(scalar).filter((v) => typeof v === "string").join(",") : scalar(raw);
  if (typeof raw !== "string") return f;
  for (const part of raw.split(",")) {
    const excluded = part.startsWith("-");
    const v = read(unescape(excluded ? part.slice(1) : part));
    if (v === undefined) continue;
    const list = excluded ? f.exclude : f.include;
    if (!list.includes(v)) list.push(v);
  }
  return f;
}

const text = (v: string) => (v === "" ? undefined : v);
const oneOf =
  <T extends string>(all: readonly T[]) =>
  (v: string) =>
    all.find((a) => a === v);
const positive = (v: string) => (/^[1-9]\d*$/.test(v) ? Number(v) : undefined);
const on = (v: unknown): true | undefined => (v === true || v === "1" || v === 1 ? true : undefined);
const off = (v: unknown): false | undefined => (v === false || v === "false" || v === "0" || v === 0 ? false : undefined);

// A lone epic as a bare number, -7 for an exclusion, so the router writes
// ?epic=7 rather than quoting a string that looks like JSON.
const loneEpic = (f: Facet<number>): number | undefined =>
  f.include.length + f.exclude.length !== 1 ? undefined : (f.include[0] ?? -f.exclude[0]);

export function filterToSearch(f: GraphFilter): FilterSearch {
  const s: FilterSearch = {
    q: text(f.text.query),
    qBody: f.text.body ? undefined : false,
    qResult: f.text.result || undefined,
    qComments: f.text.comments || undefined,
    labels: encodeFacet(f.labels),
    labelsMode: f.labels.mode === "all" ? "all" : undefined,
    kind: encodeFacet(f.kind),
    state: encodeFacet(f.state),
    priority: encodeFacet(f.priority),
    gate: f.gate === "any" ? undefined : f.gate,
    epic: loneEpic(f.epic) ?? encodeFacet(f.epic),
    assignee: encodeFacet(f.assignee),
  };
  // Leave defaults out of the address entirely.
  for (const k of Object.keys(s) as (keyof FilterSearch)[]) if (s[k] === undefined) delete s[k];
  return s;
}

export function filterFromSearch(s: Record<string, unknown>): GraphFilter {
  return {
    text: {
      query: ["string", "number", "boolean"].includes(typeof s.q) ? String(s.q) : "",
      body: off(s.qBody) ?? true,
      result: on(s.qResult) ?? false,
      comments: on(s.qComments) ?? false,
    },
    labels: { ...decodeFacet(s.labels, text), mode: s.labelsMode === "all" ? "all" : "any" },
    kind: decodeFacet(s.kind, text),
    state: decodeFacet(s.state, oneOf(nodeStates)),
    priority: decodeFacet(s.priority, oneOf(priorityNames)),
    gate: s.gate === "only" || s.gate === "none" ? s.gate : "any",
    epic: decodeFacet(s.epic, positive),
    assignee: decodeFacet(s.assignee, text),
  };
}

// The route's validateSearch half: raw params in, only the valid filter
// params out, normalized.
export const parseFilterSearch = (s: Record<string, unknown>): FilterSearch => filterToSearch(filterFromSearch(s));

// ── Results ─────────────────────────────────────────────────────────────────

// Hits in the order the results list shows them (console#64): `order`'s,
// the canvas's reading order. Hits it doesn't place yet (their layout is
// still on its way) follow, by node number.
export function orderHits(hits: Iterable<string>, order: readonly string[], graph: ProjectGraph): string[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const num = (id: string) => Number(graph.nodes.get(id)?.number ?? 0);
  return [...hits].sort((a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity) || num(a) - num(b));
}

// Which view toggle keeps each undrawn hit off the canvas (console#64), in
// the whole-project view, where only the two toggles hide anything. The
// node's own state says why: an open node is hidden only for being related
// to nothing drawn (no blocking edge, parent or child drawn; console#93), so
// by Show unconnected, even when Show done would
// happen to draw it by drawing a closed neighbor. A closed node is hidden
// by Show done, or by both when Show done alone wouldn't draw it either.
// `withDone` is what turning on Show done alone would draw.
export type HiddenBy = "done" | "unconnected" | "both";

export function hiddenBy(
  undrawn: Iterable<string>,
  closed: (id: string) => boolean,
  withDone: ReadonlySet<string>,
): Record<HiddenBy, string[]> {
  const out: Record<HiddenBy, string[]> = { done: [], unconnected: [], both: [] };
  for (const id of undrawn) out[!closed(id) ? "unconnected" : withDone.has(id) ? "done" : "both"].push(id);
  return out;
}

import { Priority, type Node } from "@/gen/skift/v1/skift_pb";
import { isGate, nodeState, nodeStates, type NodeState, type ProjectGraph } from "./graph";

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
  // The search text, and whether it also searches bodies and comments.
  // Matching beyond the title is console#13's; see MatchContext.text.
  text: { query: string; body: boolean; comments: boolean };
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
    text: { query: "", body: false, comments: false },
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

// True when the filter narrows nothing. The body and comments toggles say how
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

export interface MatchContext {
  // The node's project graph, to walk a node's ancestors for the epic facet.
  graph: ProjectGraph;
  // Whether a node matches the search text, given the trimmed query and the
  // toggles. console#13 supplies the matcher that honors body and comments;
  // until then it is the title. It is synchronous, per node: bodies arrive
  // with ListNodes, but comments only with GetNode, so a comment search has
  // to close over a set computed beforehand (skift's search, for instance).
  text?: (node: Node, text: GraphFilter["text"]) => boolean;
}

// Case-insensitive substring of the title. The stand-in until console#13.
export function titleMatches(node: Node, text: GraphFilter["text"]): boolean {
  const q = text.query.trim().toLowerCase();
  return q === "" || node.title.toLowerCase().includes(q);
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

export const kindOf = (n: Node): string => n.kind || "task";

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
  if (query !== "" && !(ctx.text ?? titleMatches)(node, { ...f.text, query })) return false;
  return true;
}

// ── URL ─────────────────────────────────────────────────────────────────────
//
// One param per facet, values comma-separated, an excluded value prefixed
// with "-": labels=ui,-backend, labelsMode=all, kind=bug, state=-done,
// gate=only, q=popover. The router form-encodes the address, so each comma
// shows as %2C there: ?labels=ui%2C-backend&state=-done. A lone epic is
// written as a bare number, ?epic=7, as ?focus=7 is.
// Defaults are left out, so the empty filter adds nothing to the address.
// Unknown values are dropped rather than erroring, so an old or hand-edited
// link still opens.
//
// The address normalizes: a value is kept once, and
// values a facet can't hold (an empty label, epic 0) are dropped. A filter
// holding those doesn't round-trip; console#12's controls should never
// build one. The query is kept exactly as typed, spaces and all, so a
// search box bound to ?q= can type "pop over"; matching and isEmpty trim it.

// A type, not an interface, so it passes where a Record of params is wanted.
export type FilterSearch = {
  q?: string;
  qBody?: true;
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

// A lone epic as a bare number, -7 for an exclusion, so the router writes
// ?epic=7 rather than quoting a string that looks like JSON.
const loneEpic = (f: Facet<number>): number | undefined =>
  f.include.length + f.exclude.length !== 1 ? undefined : (f.include[0] ?? -f.exclude[0]);

export function filterToSearch(f: GraphFilter): FilterSearch {
  const s: FilterSearch = {
    q: text(f.text.query),
    qBody: f.text.body || undefined,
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
      body: on(s.qBody) ?? false,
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

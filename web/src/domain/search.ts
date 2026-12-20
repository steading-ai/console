import type { Comment, Node } from "@/gen/skift/v1/skift_pb";

// Text search over a project's nodes, in the browser (console#13). skift's
// Search RPC can't target one field, and the graph has every title and body
// loaded already; comments and a done node's result come with each node's
// GetNode(VIEW_FULL), fetched only while Comments or Result is included
// (services/skift/graph.ts).
//
// The query is split on whitespace into terms. A node is a hit when every
// term is found, each on its own: anywhere in the title, the body, the
// result or a comment (each when its toggle is on), or naming the node
// itself ("#12", "12", "console#12"). Matching is case-insensitive.
//
// Like a browser's find-in-page, every occurrence of every term is reported,
// as ranges into the field's text, for the canvas and the results list to
// highlight. Body, result and comments aren't on the card, so each carries a short
// snippet around its first match.

// [start, end) offsets into a string, in UTF-16 code units, as String#slice
// and the DOM's Range take them.
export type TextRange = [start: number, end: number];

export interface Snippet {
  text: string;
  ranges: TextRange[];
}

export type FieldMatch =
  | { field: "title"; ranges: TextRange[] }
  | { field: "body"; ranges: TextRange[]; snippet: Snippet }
  | { field: "result"; ranges: TextRange[]; snippet: Snippet }
  | { field: "comment"; commentId: string; ranges: TextRange[]; snippet: Snippet };

export interface TextMatch {
  // Every term was found somewhere. An empty query is a hit.
  hit: boolean;
  // A term named the node by its reference.
  reference: boolean;
  // The searched fields with at least one occurrence, title first, then
  // body, then result, then comments in their order. A field is listed for any term it
  // holds, even when the node as a whole isn't a hit.
  fields: FieldMatch[];
}

export interface TextOptions {
  body: boolean;
  // Searched only when present: the node's result body, loaded for "include
  // result". Absent searches none.
  result?: string;
  // Searched only when present: the node's comments, loaded for "include
  // comments". Absent or empty searches none.
  comments?: readonly Comment[];
}

// The query's terms: split on whitespace, each kept once (case-insensitively).
export function searchTerms(query: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of query.split(/\s+/)) {
    const k = t.toLowerCase();
    if (t !== "" && !seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A term shaped like a reference, "#12", "##12" or "console#12". As text it
// matches only where no digit follows (in any script: "#12٣" is a longer
// number too), so "#12" doesn't find "#123" and "#1" doesn't find "#12". A
// bare number is not one: "12" still finds "v12.3" as text.
const referenceShaped = (term: string) => /^\S*#\d+$/u.test(term);

const termPattern = (term: string, flags: string) =>
  new RegExp(escapeRegExp(term) + (referenceShaped(term) ? "(?!\\p{Nd})" : ""), flags);

// Every occurrence of any term in text, sorted and with overlaps merged, so
// "pop popover" marks "popover" once. A regex with the i flag rather than
// lowercasing both sides, which can change a string's length and so shift
// the offsets.
export function findRanges(text: string, terms: readonly string[]): TextRange[] {
  const found: TextRange[] = [];
  for (const t of terms) {
    for (const m of text.matchAll(termPattern(t, "giu"))) found.push([m.index, m.index + m[0].length]);
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: TextRange[] = [];
  for (const r of found) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

const hasTerm = (text: string, term: string) => termPattern(term, "iu").test(text);

// Whether a term names the node: "12" or "#12" by number, "console#12" or
// "org/console#12" by its full reference. A bare number is a whole term, so
// "1" does not name node 12; it still finds a title holding "1" as text. A
// number with a leading zero names nothing, as skift writes none. The node
// doesn't carry its org's name, so any one org segment is accepted; more
// than one names nothing.
export function namesNode(node: Node, term: string): boolean {
  const m = /^(?:(?:[^/#\s]+\/)?([^/#\s]+)#|#)?([1-9]\d*)$/.exec(term);
  if (!m || BigInt(m[2]) !== node.number) return false;
  const slug = m[1];
  // The node's reference is "slug#12".
  return slug === undefined || node.reference.toLowerCase() === `${slug.toLowerCase()}#${m[2]}`;
}

// Whether a UTF-16 offset falls inside a surrogate pair (an emoji, say),
// where cutting would leave half a character.
const midPair = (s: string, i: number) =>
  i > 0 && i < s.length && /[\uD800-\uDBFF]/.test(s[i - 1]) && /[\uDC00-\uDFFF]/.test(s[i]);

// About how long a snippet runs, ellipses aside.
export const SNIPPET_LENGTH = 80;
// How far a snippet's start moves back to begin on a word.
const SNAP = 12;

// About SNIPPET_LENGTH characters of text around the first range, with the
// ranges that fall inside it. Whitespace (newlines in a markdown body) reads
// as single spaces; each whitespace character becomes one space, so offsets
// hold. A cut end is marked with "…".
export function snippet(text: string, ranges: readonly TextRange[]): Snippet {
  const flat = text.replace(/\s/g, " ");
  const [first] = ranges;
  if (!first) return { text: flat.slice(0, SNIPPET_LENGTH - (midPair(flat, SNIPPET_LENGTH) ? 1 : 0)).trimEnd(), ranges: [] };
  const len = first[1] - first[0];
  // Center the first match, then pull the window back inside the text.
  let start = Math.max(0, first[0] - Math.max(0, Math.floor((SNIPPET_LENGTH - len) / 2)));
  let end = Math.min(flat.length, Math.max(start + SNIPPET_LENGTH, first[1]));
  start = Math.max(0, Math.min(start, end - SNIPPET_LENGTH));
  // Begin on a word when one starts shortly before.
  if (start > 0) {
    const space = flat.lastIndexOf(" ", start);
    if (space >= 0 && start - space <= SNAP) start = space + 1;
  }
  // Never cut a character in two: widen to take the whole pair.
  if (midPair(flat, start)) start--;
  if (midPair(flat, end)) end++;
  const head = start > 0 ? "…" : "";
  const tail = end < flat.length ? "…" : "";
  const shift = head.length - start;
  return {
    text: head + flat.slice(start, end) + tail,
    ranges: ranges
      .filter(([s, e]) => e > start && s < end)
      .map(([s, e]): TextRange => [Math.max(s, start) + shift, Math.min(e, end) + shift]),
  };
}

export function textMatches(node: Node, query: string, options: TextOptions): TextMatch {
  const terms = searchTerms(query);
  const fields: FieldMatch[] = [];
  if (terms.length === 0) return { hit: true, reference: false, fields };

  const searched: string[] = [node.title];
  const title = findRanges(node.title, terms);
  if (title.length) fields.push({ field: "title", ranges: title });
  if (options.body) {
    searched.push(node.body);
    const r = findRanges(node.body, terms);
    if (r.length) fields.push({ field: "body", ranges: r, snippet: snippet(node.body, r) });
  }
  if (options.result !== undefined) {
    searched.push(options.result);
    const r = findRanges(options.result, terms);
    if (r.length) fields.push({ field: "result", ranges: r, snippet: snippet(options.result, r) });
  }
  for (const c of options.comments ?? []) {
    searched.push(c.body);
    const r = findRanges(c.body, terms);
    if (r.length) fields.push({ field: "comment", commentId: c.id, ranges: r, snippet: snippet(c.body, r) });
  }

  const named = terms.map((t) => namesNode(node, t));
  const hit = terms.every((t, i) => named[i] || searched.some((s) => hasTerm(s, t)));
  return { hit, reference: named.includes(true), fields };
}

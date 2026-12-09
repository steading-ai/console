import { useEffect, type RefObject } from "react";
import type { ProjectGraph } from "@/domain/graph";
import { findRanges, namesNode, searchTerms } from "@/domain/search";

// The highlight the graph's search paints, styled by ::highlight(graph-search)
// in styles.css.
export const SEARCH_HIGHLIGHT = "graph-search";

// The text a search highlights on the canvas: card titles and epic box
// titles. Matches in a body or comment aren't on the card; the results list
// shows them as snippets, as it shows a title's match the card has truncated.
const TITLES = '[data-testid="card-title"], [data-testid="box-title"]';
// A card's or box's reference, boxed whole when a term names that node
// ("#12", "console#12"), so the card shows why it matched.
const REFERENCES = '[data-testid="card-reference"], [data-testid="box-reference"]';

// Whose text a search highlights (console#84): only the filter's hits, the
// nodes that pass the whole filter, every facet included. A node the filter
// dims shows no highlight, whatever its text holds, and neither does one
// matching only some of the terms: a highlight marks a hit. Every place that
// highlights a node's text (the canvas, and the popover and side panel when
// they do) asks this.
export const highlightsNode = (hits: ReadonlySet<string> | undefined, id: string): boolean => !!hits?.has(id);

const textNodes = (el: Element): Text[] => {
  const out: Text[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) out.push(t as Text);
  return out;
};

const range = (t: Text, start: number, end: number): Range => {
  const r = new Range();
  r.setStart(t, start);
  r.setEnd(t, end);
  return r;
};

// useSearchHighlights paints every occurrence of the query's terms in the
// titles under root, like a browser's find-in-page, and the reference of
// every node a term names, on the filter's hits only (highlightsNode). It uses the CSS Custom Highlight API rather than
// wrapping text in <mark>, so the cards' markup, and the line clamp that
// truncates a title, are untouched. The canvas mounts and replaces cards as
// layouts land, so the ranges are rebuilt on every change under root.
// Without the API (an older browser) nothing is painted.
export function useSearchHighlights(root: RefObject<HTMLElement | null>, query: string | undefined, graph: ProjectGraph, hits: ReadonlySet<string> | undefined) {
  useEffect(() => {
    const el = root.current;
    const terms = searchTerms(query ?? "");
    if (!el || terms.length === 0 || typeof CSS === "undefined" || !CSS.highlights) return;
    const named = new Set([...graph.nodes.values()].filter((n) => terms.some((t) => namesNode(n, t))).map((n) => n.id));

    // React Flow's node wrapper carries the node's id.
    const nodeOf = (target: Element) => target.closest(".react-flow__node")?.getAttribute("data-id") ?? "";
    const paint = () => {
      const ranges: Range[] = [];
      for (const target of el.querySelectorAll(TITLES)) {
        if (!highlightsNode(hits, nodeOf(target))) continue;
        for (const t of textNodes(target)) for (const [start, end] of findRanges(t.data, terms)) ranges.push(range(t, start, end));
      }
      if (named.size > 0)
        for (const target of el.querySelectorAll(REFERENCES)) {
          const id = nodeOf(target);
          if (named.has(id) && highlightsNode(hits, id)) for (const t of textNodes(target)) ranges.push(range(t, 0, t.length));
        }
      CSS.highlights.set(SEARCH_HIGHLIGHT, new Highlight(...ranges));
    };

    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    paint();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights.delete(SEARCH_HIGHLIGHT);
    };
  }, [root, query, graph, hits]);
}

import { useLayoutEffect, useRef, useState } from "react";
import type { Node } from "@/gen/skift/v1/skift_pb";
import { nodeStates, type NodeState } from "@/domain/graph";
import { Markdown } from "@/components/ui/Markdown";
import { cn } from "@/components/ui/cn";
import { AssigneeIcon, KindIcon, NodeTags } from "./attributes";
import { StateIcon, stateStyle } from "./state";
import { namesNode, searchTerms } from "@/domain/search";
import { POPOVER_HIGHLIGHT, useMarkedText } from "./highlight";
import { NodeRef } from "./NodeRef";

// The search to highlight in a popover (console#85): set only for a node the
// filter counts a hit (highlightsNode), with the body toggle, since the
// excerpt is the body.
export interface PopoverSearch {
  query: string;
  body: boolean;
}

// How many children a node has, and how many are in each state.
export interface ChildCount {
  total: number;
  byState: Partial<Record<NodeState, number>>;
}

// What a card's hover popover shows: enough to recognize the node without
// leaving the canvas, and "Open" to focus it, which puts the rest in the
// side panel. Everything here is already in the graph's own read of the
// node, so hovering fetches nothing.
export function NodeSummary({
  node,
  state,
  onOpen,
  search,
  children,
}: {
  node: Node;
  state: NodeState;
  onOpen: () => void;
  search?: PopoverSearch;
  // A node's children, counted (console#59): an epic's body is often one
  // line, and how much of it is left is what a glance wants.
  children?: ChildCount;
}) {
  // The search's terms in the title, and in the excerpt when bodies are
  // searched; the reference whole when a term names the node.
  const root = useRef<HTMLDivElement>(null);
  const named = !!search && searchTerms(search.query).some((t) => namesNode(node, t));
  useMarkedText(
    root,
    POPOVER_HIGHLIGHT,
    search?.query,
    search?.body ? '[data-testid="node-popover-title"], [data-testid="node-popover-excerpt"]' : '[data-testid="node-popover-title"]',
    named ? '[data-testid="node-popover-reference"]' : undefined,
  );
  // Whether the body overflows the excerpt's height, measured from the
  // rendered Markdown, since lists and code blocks make the length of the
  // text a poor guide to its height.
  const excerpt = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = excerpt.current;
    setCut(!!el && el.scrollHeight > el.clientHeight + 1);
  }, [node.body]);

  return (
    <div ref={root} data-testid="node-popover" className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <StateIcon state={state} />
        <NodeRef reference={node.reference} testId="node-popover-reference" />
        <span className={cn("mono", stateStyle[state].label)}>{state}</span>
        <KindIcon node={node} />
        <AssigneeIcon node={node} />
      </div>
      <div data-testid="node-popover-title" className="text-sm font-semibold leading-snug text-text">
        {node.title}
      </div>
      <NodeTags node={node} />
      {/* Every state, as its icon and how many children are in it, in the
          whole project summary's order: the same seven every time, so they
          read at a glance; a zero is faint. The icon is the state's name to
          a screen reader, and on hover. */}
      {children && (
        <div data-testid="node-popover-children" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          <span className="text-muted">
            {children.total} {children.total === 1 ? "child" : "children"}
          </span>
          {nodeStates.map((s) => {
            const n = children.byState[s] ?? 0;
            return (
              <span key={s} data-testid="node-popover-children-state" data-state={s} title={s} className={cn("flex items-center gap-1.5", n === 0 && "opacity-40")}>
                <StateIcon state={s} />
                <span className="mono text-text">{n}</span>
              </span>
            );
          })}
        </div>
      )}
      {node.body && (
        <div>
          <div
            ref={excerpt}
            data-testid="node-popover-excerpt"
            data-cut={cut ? "true" : "false"}
            className="relative max-h-32 overflow-hidden text-xs leading-relaxed text-muted"
          >
            <Markdown text={node.body} />
            {cut && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent" />}
          </div>
          {/* Said, not left to the fade, so a cut that lands at a sentence's
              end doesn't pass for the whole description. */}
          {cut && <p className="mt-0.5 text-[11px] text-faint">… more</p>}
        </div>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          data-testid="node-popover-open"
          // The popover renders in a portal, but React still passes its
          // clicks up to the card it belongs to, whose own click focuses the
          // node: stopped here, Open focuses once (one history entry, and the
          // search it carries isn't dropped by a second focus).
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          className="rounded-md border border-border px-2.5 py-1 text-xs text-text hover:border-accent hover:text-accent"
        >
          Open
        </button>
      </div>
    </div>
  );
}

import { useLayoutEffect, useRef, useState } from "react";
import type { Node } from "@/gen/skift/v1/skift_pb";
import type { NodeState } from "@/domain/graph";
import { Markdown } from "@/components/ui/Markdown";
import { cn } from "@/components/ui/cn";
import { AssigneeIcon, KindIcon, NodeTags } from "./attributes";
import { StateIcon, stateStyle } from "./state";

// What a card's hover popover shows: enough to recognize the node without
// leaving the canvas, and "Open" to focus it, which puts the rest in the
// side panel. Everything here is already in the graph's own read of the
// node, so hovering fetches nothing.
export function NodeSummary({ node, state, onOpen }: { node: Node; state: NodeState; onOpen: () => void }) {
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
    <div data-testid="node-popover" className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <StateIcon state={state} />
        <span className="mono text-accent">{node.reference}</span>
        <span className={cn("mono", stateStyle[state].label)}>{state}</span>
        <KindIcon node={node} />
        <AssigneeIcon node={node} />
      </div>
      <div className="text-sm font-semibold leading-snug text-text">{node.title}</div>
      <NodeTags node={node} />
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
          onClick={onOpen}
          className="rounded-md border border-border px-2.5 py-1 text-xs text-text hover:border-accent hover:text-accent"
        >
          Open
        </button>
      </div>
    </div>
  );
}

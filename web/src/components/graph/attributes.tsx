import type { ReactNode } from "react";
import { Priority, type Node } from "@/gen/skift/v1/skift_pb";
import { cn } from "@/components/ui/cn";

// Small pieces for showing a skift node's attributes, shared by the graph's
// side panel and its hover popover.

export function Tag({ children, strong, label }: { children: ReactNode; strong?: boolean; label?: boolean }) {
  return (
    <span
      className={cn(
        "mono rounded px-1.5 py-px text-[10px]",
        label ? "border border-accent/40 text-accent" : "border border-border text-muted",
        strong && "border-text/40 text-text",
      )}
    >
      {children}
    </span>
  );
}

export const priorityName = (p: Priority): string => (p === Priority.UNSPECIFIED ? "" : `p${p - 1}`);

// A skift principal, by id: skift serves no display name for one yet, so the
// id is shortened to its tail, with the whole of it on hover.
export function Principal({ id }: { id: string }) {
  if (!id) return <span>someone</span>;
  return (
    <span className="mono" title={id}>
      …{id.slice(-6)}
    </span>
  );
}

// A node's kind, priority and labels as a row of tags, p0 and p1 emphasized.
export function NodeTags({ node, className }: { node: Node; className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-1", className)} data-testid="node-tags">
      {node.kind && <Tag>{node.kind}</Tag>}
      {node.priority !== Priority.UNSPECIFIED && <Tag strong={node.priority <= Priority.P1}>{priorityName(node.priority)}</Tag>}
      {node.labels.map((l) => (
        <Tag key={l} label>
          {l}
        </Tag>
      ))}
    </div>
  );
}

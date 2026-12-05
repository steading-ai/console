import type { ReactNode } from "react";
import { Priority, type Node } from "@/gen/skift/v1/skift_pb";
import { cn } from "@/components/ui/cn";

// Small pieces for showing a skift node's attributes, shared by the graph's
// side panel and its hover popover.

export function Tag({ children, label }: { children: ReactNode; label?: boolean }) {
  return (
    <span
      className={cn(
        "mono rounded px-1.5 py-px text-[10px]",
        label ? "border border-accent/40 text-accent" : "border border-border text-muted",
      )}
    >
      {children}
    </span>
  );
}

// skift's own spelling of a priority, p0 to p4, as its CLI and API write it.
export const priorityName = (p: Priority): string => (p === Priority.UNSPECIFIED ? "" : `p${p - 1}`);

// How a priority is shown to a person: P0 to P4.
export const priorityLabel = (p: Priority): string => priorityName(p).toUpperCase();

// Weight by intensity, not hue: a card's colors already say its state, so a
// second color scale would compete with them (a red P0 would read as
// blocked). P0 is filled, P1 a bright bold outline, P2 a plain outline, P3
// and P4 a dim one. Every text color here is at least 4.5:1 on its ground.
const priorityStyle: Record<Priority, string> = {
  [Priority.UNSPECIFIED]: "",
  [Priority.P0]: "border-text bg-text font-semibold text-bg",
  [Priority.P1]: "border-text font-semibold text-text",
  [Priority.P2]: "border-border-strong text-text",
  [Priority.P3]: "border-border text-muted",
  [Priority.P4]: "border-border text-muted",
};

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

// A node's priority, kind and labels as a row of tags. Priority leads: it is
// the stronger signal, and its tag is always the same width, so it doesn't
// shift as the focus moves between nodes of different kinds.
export function NodeTags({ node, className }: { node: Node; className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-1", className)} data-testid="node-tags">
      <PriorityTag priority={node.priority} className="py-px" />
      {node.kind && <Tag>{node.kind}</Tag>}
      {node.labels.map((l) => (
        <Tag key={l} label>
          {l}
        </Tag>
      ))}
    </div>
  );
}

// A node's priority as a compact, outlined tag (P0 to P4), weighted by how
// urgent it is: see priorityStyle. Used on cards, epic box headers, the side
// panel and the hover popover. Nothing for a node with no priority set.
export function PriorityTag({ priority, className }: { priority: Priority; className?: string }) {
  if (priority === Priority.UNSPECIFIED) return null;
  return (
    <span
      data-testid="priority-tag"
      data-priority={priorityName(priority)}
      className={cn("mono shrink-0 rounded border px-1 text-[10px] leading-4", priorityStyle[priority], className)}
    >
      {priorityLabel(priority)}
    </span>
  );
}

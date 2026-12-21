import type { ReactNode } from "react";
import { Bot, Bug, FlaskConical, ListTodo, Shapes, UserRound, Wrench, type LucideIcon } from "lucide-react";
import { Priority, type Node } from "@/gen/skift/v1/skift_pb";
import { assigneeKindOf, kindClass, kindClassOf, kindOf, type KindClass } from "@/domain/graph";
import { cn } from "@/components/ui/cn";

// Small pieces for showing a skift node's attributes, shared by the graph's
// side panel and its hover popover.

const tagStyle = (label?: boolean) =>
  cn("mono rounded px-1.5 py-px text-[10px]", label ? "border border-accent/40 text-accent" : "border border-border text-muted");

export function Tag({ children, label }: { children: ReactNode; label?: boolean }) {
  return <span className={tagStyle(label)}>{children}</span>;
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
export const shortPrincipal = (id: string): string => `…${id.slice(-6)}`;

export function Principal({ id }: { id: string }) {
  if (!id) return <span>someone</span>;
  return (
    <span className="mono" title={id}>
      {shortPrincipal(id)}
    </span>
  );
}

// Who may complete a node: a robot for agent work (unset included), a
// person for a gate. Neither glyph is a state icon, so it never reads as a
// state. The explanation is the accessible name only, with no tooltip: on
// a card the hover popover is already open, and a tooltip over it is
// clutter (the user's call).
export function AssigneeIcon({ node, className }: { node: Node; className?: string }) {
  const kind = assigneeKindOf(node);
  const Icon = kind === "user" ? UserRound : Bot;
  let text = kind === "user" ? "Gate: only a person can complete this" : "Agent: any agent may take this";
  if (node.assignee) text += ` (assigned to ${shortPrincipal(node.assignee)})`;
  return (
    <span role="img" aria-label={text} data-testid="assignee-icon" data-assignee-kind={kind} className={cn("inline-flex shrink-0", className)}>
      <Icon aria-hidden strokeWidth={2.5} className={cn("h-3 w-3", kind === "user" ? "text-text" : "text-faint")} />
    </span>
  );
}

// A glyph per kind skift names, and one for any other kind. None is a state
// icon or an assignee icon, so a kind never reads as either.
const kindIcon: Record<KindClass, LucideIcon> = {
  task: ListTodo,
  bug: Bug,
  spike: FlaskConical,
  chore: Wrench,
  other: Shapes,
};

// The kinds skift names, which the filter's Kind group always offers
// (console#121).
export const namedKinds = (Object.keys(kindIcon) as KindClass[]).filter((k) => k !== "other");

// A kind's glyph by name, for the filter's Kind chips (console#87): any kind
// skift doesn't name gets the "other" glyph.
export const kindGlyph = (kind: string): LucideIcon => kindIcon[kindClassOf(kind)];

// A node's kind as an icon, muted so it never competes with the state's
// colors. Like AssigneeIcon, the kind is the accessible name only, with no
// tooltip over the card's hover popover.
export function KindIcon({ node, className }: { node: Node; className?: string }) {
  const cls = kindClass(node);
  const Icon = kindIcon[cls];
  return (
    <span role="img" aria-label={`Kind: ${kindOf(node)}`} data-testid="kind-icon" data-kind={cls} className={cn("inline-flex shrink-0", className)}>
      <Icon aria-hidden strokeWidth={2.5} className="h-3 w-3 text-muted" />
    </span>
  );
}

// A node's priority, kind and labels as a row of tags. Priority leads: it is
// the stronger signal, and its tag is always the same width, so it doesn't
// shift as the focus moves between nodes of different kinds.
//
// With onLabel (the side panel only, console#131), each label is a button
// that asks for the nodes carrying it: a click (Enter, Space) for that
// label alone, with Shift to add it to the search. The popover and cards
// keep plain tags. Priority and kind stay plain either way.
export function NodeTags({ node, className, onLabel }: { node: Node; className?: string; onLabel?: (label: string, add: boolean) => void }) {
  return (
    <div className={cn("flex flex-wrap gap-1", className)} data-testid="node-tags">
      <PriorityTag priority={node.priority} className="py-px" />
      {node.kind && <Tag>{node.kind}</Tag>}
      {node.labels.map((l) =>
        onLabel ? (
          <button
            key={l}
            type="button"
            data-testid="label-tag"
            aria-label={`Filter by label ${l}`}
            // The tooltip's second line, without its first, the name.
            aria-description="Shift+click to add it to the current filter"
            aria-keyshortcuts="Shift+Enter Shift+Space"
            title={`Filter by label ${l}\nShift+click to add it to the current filter`}
            onClick={(e) => onLabel(l, e.shiftKey)}
            // From the keyboard, a click carries no Shift: Shift+Enter and
            // Shift+Space are taken here, and the click they'd make skipped.
            onKeyDown={(e) => {
              if (!e.shiftKey || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              onLabel(l, true);
            }}
            className={cn(
              tagStyle(true),
              "cursor-pointer outline-none hover:border-accent hover:bg-accent/10 focus-visible:ring-2 focus-visible:ring-accent",
            )}
          >
            {l}
          </button>
        ) : (
          <Tag key={l} label>
            {l}
          </Tag>
        ),
      )}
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

import type { MouseEvent, ReactNode } from "react";
import type { MarkdownNodeRefs } from "@/components/ui/Markdown";
import { HoverCard } from "@/components/ui/HoverCard";
import { findNodeRefs, type NodeRefMatch, type RefScope } from "@/domain/nodeRefs";

// Node references in a node's own text, as links to the node each names
// (console#141): in the focused node's panel, its title, body, result and
// comments. The page decides where a reference leads; this renders it.

// Where a reference leads, as the page resolves it.
export interface RefTarget {
  // The address the reference's focus produces: a real link, so a
  // Cmd/Ctrl-click or a middle-click opens it in a new tab.
  href: string;
  // The tooltip: the node's title when the page knows it. Shown only
  // without a card, so the two never show at once.
  title: string;
  // The node's hover popover (console#143), as its card on the canvas has:
  // rendered only once the popover opens, so a card that reads the node
  // reads nothing for links merely drawn. None for the node already
  // focused, whose panel this is.
  card?: ReactNode;
  // The node is the one already focused: a click changes nothing.
  current: boolean;
  // Follows the reference in place, on a plain click or the popover's
  // Open.
  go: () => void;
}

export interface RefLinker {
  scope: RefScope;
  // Whether a reference found links: one into the page's project only when
  // its graph holds that number.
  links: (m: NodeRefMatch) => boolean;
  target: (ref: { slug: string; number: number }) => RefTarget;
  // Changes whenever what the links stand in may change under them (the
  // focused node, by project and number): every open popover closes, as
  // the canvas's do when its cards move. A link the next node's text puts
  // in the same place is kept by React, popover and all, and would show
  // another node.
  closeKey?: unknown;
}

// A click the browser would otherwise follow in this tab: the primary
// button, no modifier asking for a new tab or window.
const plain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

// The link, and around it the node's popover, opened and closed as a card's
// is on the canvas (GraphCanvas's Card): the same pause, and the same delay
// before closing so the pointer can cross into it.
export function RefLink({ linker, to, children }: { linker: RefLinker; to: { slug: string; number: number }; children: ReactNode }) {
  const t = linker.target(to);
  const link = (
    <a
      href={t.href}
      // Empty rather than absent beside a popover: a parent's own title (a
      // clamped heading's) would show through otherwise.
      title={t.card ? "" : t.title}
      data-testid="node-ref-link"
      data-node-ref={`${to.slug}#${to.number}`}
      aria-current={t.current ? "page" : undefined}
      className="text-accent hover:underline"
      onClick={(e) => {
        if (!plain(e)) return;
        e.preventDefault();
        if (!t.current) t.go();
      }}
    >
      {children}
    </a>
  );
  if (!t.card) return link;
  return (
    <HoverCard delay={300} closeDelay={150} closeKey={linker.closeKey} closeOnScroll card={t.card}>
      {link}
    </HoverCard>
  );
}

// Plain text (a title, a hold's reason) with its references linked.
export function RefText({ text, linker }: { text: string; linker: RefLinker }) {
  const found = findNodeRefs(text, linker.scope, { accept: linker.links });
  if (found.length === 0) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of found) {
    if (m.start > at) out.push(text.slice(at, m.start));
    out.push(
      <RefLink key={m.start} linker={linker} to={m}>
        {text.slice(m.start, m.end)}
      </RefLink>,
    );
    at = m.end;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

// The same linker as Markdown's nodeRefs, for a body, result or comment.
// Markdown keys its plugins on scope and links, which the page keeps
// stable; render is read afresh on every render.
export function markdownRefs(linker: RefLinker): MarkdownNodeRefs {
  return {
    scope: linker.scope,
    links: linker.links,
    render: (to, children) => (
      <RefLink linker={linker} to={to}>
        {children}
      </RefLink>
    ),
  };
}

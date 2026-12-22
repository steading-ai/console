import { findNodeRefs, type NodeRefMatch, type RefScope } from "@/domain/nodeRefs";

// The remark transform behind Markdown's nodeRefs (console#141): node
// references in a text's prose become links, marked with the reference
// they name (data-node-ref) for Markdown's `a` to render as the page's own
// link. It reads the parsed Markdown, not the source, so:
//   - code blocks, fenced or indented, are left alone;
//   - inline code is too, unless the span is one reference and nothing
//     else (`console#20`);
//   - an existing link keeps its text and its href;
//   - the text before a reference within the same paragraph, across its
//     formatting, still counts ("**PR** #117" is a pull request).

// The mdast this reads, as far as it reads it: not a direct dependency's
// types, so only what is used.
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  url?: string;
  data?: { hProperties?: Record<string, string> };
}

export interface NodeRefLinks {
  scope: RefScope;
  // Whether a reference found gets a link: a same-project number the graph
  // doesn't hold stays text.
  links: (m: NodeRefMatch) => boolean;
}

// The attribute a reference's link carries, "slug#7".
export const NODE_REF_ATTR = "data-node-ref";

// Formatting a paragraph's text runs through: its text reads as one line.
const INLINE_PARENTS = new Set(["emphasis", "strong", "delete"]);
// Whose text is read but never linked.
const OPAQUE = new Set(["link", "linkReference"]);
// Never read: code blocks, raw HTML (shown as text, never parsed here).
const SKIPPED = new Set(["code", "html", "math", "yaml", "toml"]);

const textOf = (n: MdNode): string => n.value ?? (n.children ?? []).map(textOf).join("");

const linkNode = (m: NodeRefMatch, children: MdNode[]): MdNode => ({
  type: "link",
  url: "",
  children,
  data: { hProperties: { [NODE_REF_ATTR]: `${m.slug}#${m.number}` } },
});

export function remarkNodeRefs(opts: NodeRefLinks) {
  const find = (text: string, before: string) => findNodeRefs(text, opts.scope, before).filter(opts.links);
  // The children of one parent, the text before them in their paragraph
  // carried in `ctx` and extended as they are read.
  const visit = (parent: MdNode, ctx: { before: string }) => {
    const kids = parent.children;
    if (!kids) return;
    const out: MdNode[] = [];
    for (const child of kids) {
      if (SKIPPED.has(child.type)) {
        out.push(child);
      } else if (child.type === "text") {
        const text = child.value ?? "";
        const found = find(text, ctx.before);
        let at = 0;
        for (const m of found) {
          if (m.start > at) out.push({ type: "text", value: text.slice(at, m.start) });
          out.push(linkNode(m, [{ type: "text", value: text.slice(m.start, m.end) }]));
          at = m.end;
        }
        if (found.length === 0) out.push(child);
        else if (at < text.length) out.push({ type: "text", value: text.slice(at) });
        ctx.before += text;
      } else if (child.type === "inlineCode") {
        const text = child.value ?? "";
        const [m] = find(text, ctx.before);
        out.push(m && m.start === 0 && m.end === text.length ? linkNode(m, [child]) : child);
        ctx.before += text;
      } else if (child.type === "break") {
        out.push(child);
        ctx.before += "\n";
      } else if (OPAQUE.has(child.type)) {
        out.push(child);
        ctx.before += textOf(child);
      } else if (INLINE_PARENTS.has(child.type)) {
        visit(child, ctx);
        out.push(child);
      } else {
        // A block (paragraph, heading, list item, table cell...): its text
        // starts afresh.
        visit(child, { before: "" });
        out.push(child);
      }
    }
    parent.children = out;
  };
  return (tree: MdNode) => visit(tree, { before: "" });
}

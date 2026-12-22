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
//     formatting, still counts ("**PR** #117" is a pull request);
//   - a "#" written as an escape or a character reference ("\#7",
//     "&#35;7") is the writer saying "literal": it stays text.

// The mdast this reads, as far as it reads it: not a direct dependency's
// types, so only what is used.
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  url?: string;
  data?: { hProperties?: Record<string, string> };
  position?: { start: { offset?: number }; end: { offset?: number } };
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

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const CHAR_REF = /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/y;

// The indexes in a text node's value of the characters its source wrote
// as an escape ("\#") or a character reference ("&#35;"), read by
// walking the value and the source side by side. Where the two stop
// lining up (a blockquote's "> " inside a paragraph, say), what's left is
// taken as written.
function escapedAt(value: string, source: string): Set<number> {
  const out = new Set<number>();
  for (let i = 0, j = 0; i < source.length && j < value.length; ) {
    if (source[i] === "\\" && ASCII_PUNCT.test(source[i + 1] ?? "") && value[j] === source[i + 1]) {
      out.add(j);
      i += 2;
      j += 1;
      continue;
    }
    if (source[i] === value[j]) {
      i += 1;
      j += 1;
      continue;
    }
    CHAR_REF.lastIndex = i;
    const ref = source[i] === "&" && CHAR_REF.exec(source);
    if (!ref) break;
    // A numeric reference past the BMP is two UTF-16 units in the value;
    // a named one is taken as one character.
    const hex = /^&#[xX]/.test(ref[0]);
    const code = ref[0].startsWith("&#") ? parseInt(ref[0].slice(hex ? 3 : 2, -1), hex ? 16 : 10) : 0;
    const width = code > 0xffff ? 2 : 1;
    for (let k = 0; k < width; k++) out.add(j + k);
    i += ref[0].length;
    j += width;
  }
  return out;
}

const linkNode = (m: NodeRefMatch, children: MdNode[]): MdNode => ({
  type: "link",
  url: "",
  children,
  data: { hProperties: { [NODE_REF_ATTR]: `${m.slug}#${m.number}` } },
});

export function remarkNodeRefs(opts: NodeRefLinks) {
  let source = "";
  const find = (text: string, before: string) => findNodeRefs(text, opts.scope, before).filter(opts.links);
  // The references in a text node, less those whose "#" was escaped.
  const findInText = (node: MdNode, before: string) => {
    const text = node.value ?? "";
    const found = find(text, before);
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (found.length === 0 || from === undefined || to === undefined) return found;
    const raw = source.slice(from, to);
    if (raw === text) return found;
    const escaped = escapedAt(text, raw);
    return found.filter((m) => !escaped.has(text.indexOf("#", m.start)));
  };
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
        const found = findInText(child, ctx.before);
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
  return (tree: MdNode, file: { value?: unknown }) => {
    source = typeof file.value === "string" ? file.value : "";
    visit(tree, { before: "" });
  };
}

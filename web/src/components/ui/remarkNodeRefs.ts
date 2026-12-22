import { BEFORE_REACH, findNodeRefs, type NodeRefMatch, type RefScope } from "@/domain/nodeRefs";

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
const CHAR_REF = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|[A-Za-z][A-Za-z0-9]{1,31});/y;
// What a continuation line's source has before its text that the value
// drops: a list item's indent, a blockquote's "> ".
const LINE_PREFIX = /[ \t>]/;
// The references that decode to "&".
const AMP = /^&(?:amp|AMP|#0*38|#[xX]0*26);$/;

// How many UTF-16 units a numeric character reference decodes to in the
// value: by its code point, U+FFFD (one) when out of range.
const numericWidth = (dec: string | undefined, hex: string | undefined): number => {
  const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex!, 16);
  return code > 0xffff && code <= 0x10ffff ? 2 : 1;
};

// The indexes in a text node's value of the characters its source wrote
// as an escape ("\#") or a character reference ("&#35;"), read by walking
// the value and the source side by side. A continuation line's prefix and
// a line's trailing spaces, which the value drops, are stepped over. A
// named reference decodes to one UTF-16 unit or two ("&amp;", "&Afr;",
// "&fjlig;"): the walk tries one, then two, and keeps whichever lets the
// rest line up. Where the two still stop lining up, what's left is taken
// as written (the user's call on console#141's audit, M2): it links.
function escapedAt(value: string, source: string): Set<number> {
  const out = new Set<number>();
  // Positions (i, j) a walk from which was found not to line up to the end.
  const dead = new Set<number>();
  const key = (i: number, j: number) => i * (value.length + 1) + j;
  // Walks from (i, j), adding to `into`; true when both run out together.
  const walk = (i: number, j: number, into: Set<number>): boolean => {
    while (i < source.length && j < value.length) {
      if (source[i] === "\\" && ASCII_PUNCT.test(source[i + 1] ?? "") && value[j] === source[i + 1]) {
        into.add(j);
        i += 2;
        j += 1;
        continue;
      }
      if (source[i] === "&") {
        CHAR_REF.lastIndex = i;
        const ref = CHAR_REF.exec(source);
        // An "&" the value kept is the source's own, unless the reference
        // is one that decodes to "&".
        if (ref && !(value[j] === "&" && !AMP.test(ref[0]))) {
          const [text, dec, hex] = ref;
          const widths = dec !== undefined || hex !== undefined ? [numericWidth(dec, hex)] : [1, 2];
          for (const w of widths) {
            if (j + w > value.length || dead.has(key(i + text.length, j + w))) continue;
            const rest = new Set<number>();
            if (walk(i + text.length, j + w, rest)) {
              for (let k = 0; k < w; k++) into.add(j + k);
              for (const k of rest) into.add(k);
              return true;
            }
            dead.add(key(i + text.length, j + w));
          }
          // Neither lines up to the end: keep the first width's reading
          // as far as it goes.
          const w = widths[0];
          for (let k = 0; k < w; k++) into.add(j + k);
          i += text.length;
          j += w;
          continue;
        }
      }
      if (source[i] === value[j]) {
        i += 1;
        j += 1;
        continue;
      }
      // Trailing spaces before a line break, and a continuation line's
      // prefix after one.
      if (value[j] === "\n" && (source[i] === " " || source[i] === "\t")) {
        i += 1;
        continue;
      }
      if (j > 0 && value[j - 1] === "\n" && LINE_PREFIX.test(source[i])) {
        i += 1;
        continue;
      }
      return false;
    }
    // Trailing spaces the value dropped at the very end.
    while (i < source.length && /[ \t]/.test(source[i])) i += 1;
    return i >= source.length && j >= value.length;
  };
  walk(0, 0, out);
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
  // The references in a text node, less those whose "#" was written as an
  // escape or a character reference.
  const findInText = (node: MdNode, before: string) => {
    const text = node.value ?? "";
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    const raw = from !== undefined && to !== undefined ? source.slice(from, to) : text;
    const escaped = raw === text || !text.includes("#") ? undefined : escapedAt(text, raw);
    const accept = (m: NodeRefMatch) => opts.links(m) && !escaped?.has(text.indexOf("#", m.start));
    return findNodeRefs(text, opts.scope, { before, accept });
  };
  // Only what findNodeRefs reads of the text before (BEFORE_REACH): a long
  // paragraph in many pieces isn't read again from its start for each.
  const extend = (ctx: { before: string }, text: string) => {
    const next = ctx.before + text;
    ctx.before = next.length > 2 * BEFORE_REACH ? next.slice(-BEFORE_REACH - 1) : next;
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
        extend(ctx, text);
      } else if (child.type === "inlineCode") {
        const text = child.value ?? "";
        const [m] = findNodeRefs(text, opts.scope, { before: ctx.before, accept: opts.links });
        out.push(m && m.start === 0 && m.end === text.length ? linkNode(m, [child]) : child);
        extend(ctx, text);
      } else if (child.type === "break") {
        out.push(child);
        extend(ctx, "\n");
      } else if (OPAQUE.has(child.type)) {
        out.push(child);
        extend(ctx, textOf(child));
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

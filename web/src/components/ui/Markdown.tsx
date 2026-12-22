import { createContext, useContext, useMemo, type ReactNode } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "./cn";
import { NODE_REF_ATTR, remarkNodeRefs, type NodeRefLinks } from "./remarkNodeRefs";

// Node references as links (console#141), for a node's own text on its
// project's page: which references link (remarkNodeRefs), and how a link
// renders, given the project and number it names and the text it shows.
export interface MarkdownNodeRefs extends NodeRefLinks {
  render: (ref: { slug: string; number: number }, children: ReactNode) => ReactNode;
}

// The model's text blocks and the assistant's replies are Markdown. Rendered
// with GFM so tables and task lists from a review read as written; links
// open in a new tab because the transcript is a record, not a page.
//
// Raw HTML is never rendered. The text came from a model that read tool
// output, and tool output is whatever a repository or a web page contained;
// a tag that survives into the page is a prompt injection turned XSS. An
// agent has no reason to emit HTML, so nothing here (no rehype-raw, no
// dangerouslySetInnerHTML) ever will, and a tag in the text shows as text.

// How this Markdown renders node references, for its `a` override: the
// per-render data reaches the override through context (console#142).
const NodeRefsContext = createContext<MarkdownNodeRefs | undefined>(undefined);

// A link: a node reference's, rendered by nodeRefs, or a Markdown link,
// opened in a new tab.
function MarkdownLink({ href, children, ...props }: { href?: string; children?: ReactNode }) {
  const nodeRefs = useContext(NodeRefsContext);
  const ref = (props as Record<string, unknown>)[NODE_REF_ATTR];
  const m = typeof ref === "string" && nodeRefs ? /^(.+)#([0-9]+)$/.exec(ref) : null;
  if (m && nodeRefs) return nodeRefs.render({ slug: m[1], number: Number(m[2]) }, children);
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">
      {children}
    </a>
  );
}

// The element overrides, made once. React tells components apart by
// identity, so overrides built in render would be new types every render:
// each re-render (a graph refresh re-renders the side panel) would replace
// every code block, table and link with a fresh element, losing a scroll
// position or a selection in it (console#142). Data an override needs per
// render reaches it through context, never a closure made in render.
const components: Components = {
  a: ({ node: _node, ...props }) => <MarkdownLink {...props} />,
  pre: ({ children }) => <pre className="mono my-2 overflow-x-auto rounded-md border border-border bg-bg px-2.5 py-2 text-xs">{children}</pre>,
  table: ({ children }) => <table className="my-2 border-collapse text-xs">{children}</table>,
  th: ({ children }) => <th className="border border-border bg-surface-2 px-2 py-1 text-left font-medium">{children}</th>,
  td: ({ children }) => <td className="border border-border px-2 py-1 align-top">{children}</td>,
};
const remarkPlugins = [remarkGfm];

// With nodeRefs, references to nodes ("#7", "console#7") link to the node
// they name, rendered by its `render`, and navigate in place; every other
// caller renders as before.
export function Markdown({ text, className, nodeRefs }: { text: string; className?: string; nodeRefs?: MarkdownNodeRefs }) {
  const { scope, links } = nodeRefs ?? {};
  const plugins = useMemo<Options["remarkPlugins"]>(
    () => (scope && links ? [remarkGfm, [remarkNodeRefs, { scope, links }]] : remarkPlugins),
    [scope, links],
  );
  return (
    <div className={cn("prose-run", className)}>
      <NodeRefsContext.Provider value={nodeRefs}>
        <ReactMarkdown remarkPlugins={plugins} components={components}>
          {text}
        </ReactMarkdown>
      </NodeRefsContext.Provider>
    </div>
  );
}

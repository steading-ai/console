import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "./cn";

// The model's text blocks and the assistant's replies are Markdown. Rendered
// with GFM so tables and task lists from a review read as written; links
// open in a new tab because the transcript is a record, not a page.
//
// Raw HTML is never rendered. The text came from a model that read tool
// output, and tool output is whatever a repository or a web page contained;
// a tag that survives into the page is a prompt injection turned XSS. An
// agent has no reason to emit HTML, so nothing here (no rehype-raw, no
// dangerouslySetInnerHTML) ever will, and a tag in the text shows as text.
// The element overrides, made once. React tells components apart by
// identity, so overrides built in render would be new types every render:
// each re-render (a graph refresh re-renders the side panel) would replace
// every code block, table and link with a fresh element, losing a scroll
// position or a selection in it (console#142). Data an override needs per
// render reaches it through context, never a closure made in render.
const components: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">{children}</a>,
  pre: ({ children }) => <pre className="mono my-2 overflow-x-auto rounded-md border border-border bg-bg px-2.5 py-2 text-xs">{children}</pre>,
  table: ({ children }) => <table className="my-2 border-collapse text-xs">{children}</table>,
  th: ({ children }) => <th className="border border-border bg-surface-2 px-2 py-1 text-left font-medium">{children}</th>,
  td: ({ children }) => <td className="border border-border px-2 py-1 align-top">{children}</td>,
};
const remarkPlugins = [remarkGfm];

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("prose-run", className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

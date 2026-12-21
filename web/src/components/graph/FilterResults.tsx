import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { CircleCheckBig, FileText, MessageSquare, type LucideIcon } from "lucide-react";
import { isClosed, nodeState, type ProjectGraph } from "@/domain/graph";
import { textOptions, type GraphFilter, type HiddenBy, type NodeTexts } from "@/domain/filter";
import { textMatches, type FieldMatch, type TextRange } from "@/domain/search";
import { StateIcon } from "./state";
import { NodeRef } from "./NodeRef";
import { CollapseToggle, useFoldedBody } from "./collapse";
import { cn } from "@/components/ui/cn";

// The part of a node, outside its title, a result's line says the text
// matched in. A double-click on that line opens the focused node's panel
// there (console#108).
export type MatchedIn = "body" | "result" | "comments";

// What each line of undrawn hits names, and the toggles its button turns on.
const hiddenLines: { by: HiddenBy; toggles: string[] }[] = [
  { by: "unconnected", toggles: ["Show unconnected"] },
  { by: "done", toggles: ["Show done"] },
  { by: "both", toggles: ["Show unconnected", "Show done"] },
];

export interface FilterResultsProps {
  graph: ProjectGraph;
  filter: GraphFilter;
  // The drawn hits, in the canvas's reading order.
  hits: string[];
  // With a node focused in search (console#125), the hits the search draws
  // that the focus's neighborhood doesn't: they can't be located, only
  // focused. `focused` is the focused node's reference, for the line
  // naming them.
  outside?: string[];
  focused?: string;
  // Hits not drawn, by the toggle that keeps each off the canvas.
  hidden: Record<HiddenBy, string[]>;
  // Comments and results as the route has them: only those read and
  // current (console#13, console#123).
  texts?: NodeTexts;
  // The row last clicked: the node the canvas was last centered on.
  current?: string;
  onLocate: (id: string) => void;
  // A double-click on a row: focus its node, as clicking its card does.
  onOpen: (id: string, where?: MatchedIn) => void;
  // The row under the pointer, and the row with keyboard focus (not focus a
  // click gave it), for the
  // canvas to point their nodes out; undefined when left. Tracked apart,
  // so leaving a row with the pointer doesn't drop a preview its focus holds.
  onHover: (id: string | undefined) => void;
  onFocusRow: (id: string | undefined) => void;
  onShow: (by: HiddenBy) => void;
  onReset: () => void;
}

// The filter's results (console#64): one row per drawn hit, saying where the
// text matched. A click centers the canvas on the node without focusing it;
// a double-click focuses it (console#83), as clicking the card itself does,
// the search kept open (console#125). The double-click's two clicks locate it first,
// and the focus's own fit takes the camera from there.
export function FilterResults({ graph, filter, hits, outside = [], focused, hidden, texts, current, onLocate, onOpen, onHover, onFocusRow, onShow, onReset }: FilterResultsProps) {
  return (
    <div data-testid="filter-results" className="flex flex-col">
      {/* With nothing drawn but matches hidden, the hidden lines say it all. */}
      {hits.length === 0 && outside.length === 0 && hiddenLines.every(({ by }) => hidden[by].length === 0) && (
        <p data-testid="filter-results-empty" className="flex items-center gap-2 px-1.5 py-1 text-xs text-faint">
          No matches
          <button data-testid="filter-results-reset" onClick={onReset} className="text-accent hover:underline">
            reset
          </button>
        </p>
      )}
      {hits.length > 0 && (
        <div role="list" aria-label="Matches drawn on the canvas" className="flex flex-col">
          {hits.map((id) => (
            <div key={id} role="listitem">
              <Row graph={graph} id={id} filter={filter} texts={texts} current={id === current} onLocate={onLocate} onOpen={onOpen} onHover={onHover} onFocusRow={onFocusRow} />
            </div>
          ))}
        </div>
      )}
      {outside.length > 0 && <Outside graph={graph} filter={filter} texts={texts} outside={outside} focused={focused} more={hits.length > 0} onLocate={onLocate} onOpen={onOpen} onHover={onHover} onFocusRow={onFocusRow} />}
      {hiddenLines.map(({ by, toggles }) => {
        const n = hidden[by].length;
        if (n === 0) return null;
        return (
          <p key={by} data-testid={`filter-hidden-${by}`} className="mt-1 px-1.5 text-[11px] text-faint">
            {/* "More" only beside matches the list already shows. */}
            {n} {hits.length > 0 && "more "}
            {n === 1 ? "node matches but is" : "nodes match but are"} hidden by{" "}
            {/* A toggle's name never breaks: "Show" stays with its thing. */}
            {toggles.map((t, i) => (
              <Fragment key={t}>
                {i > 0 && " and "}
                <span data-testid="filter-toggle-name" className="whitespace-nowrap">
                  {t}
                </span>
              </Fragment>
            ))}
            .{" "}
            <button data-testid={`filter-show-${by}`} onClick={() => onShow(by)} className="text-accent hover:underline">
              Turn {by === "both" ? "both" : "it"} on
            </button>
          </p>
        );
      })}
    </div>
  );
}

// The hits outside the focus's neighborhood (console#134): on a large
// project they often outnumber the drawn ones, so they fold away under the
// line that counts them, and the focused node's panel stays near the top.
// Folded each time it appears: the fold is how this list reads now, kept
// nowhere. A new focus folds the search, which takes this list away, so
// the next focus's outside hits start folded too.
function Outside({
  graph,
  filter,
  texts,
  outside,
  focused,
  more,
  onLocate,
  onOpen,
  onHover,
  onFocusRow,
}: Pick<FilterResultsProps, "graph" | "filter" | "texts" | "focused" | "onLocate" | "onOpen" | "onHover" | "onFocusRow"> & { outside: string[]; more: boolean }) {
  const [collapsed, setCollapsed] = useState(true);
  const listId = useId();
  const body = useRef<HTMLDivElement>(null);
  useFoldedBody(body, collapsed, () => setCollapsed(false));
  const n = outside.length;
  return (
    // Set apart from the drawn hits above it, and when unfolded from what
    // follows it, so the line reads as its own group, not a caption.
    <div className={cn("mt-1 pt-1", more && "border-t border-border", !collapsed && "border-b border-border pb-1")}>
      {/* A heading, as every fold's toggle sits in one, under the Section's h2. */}
      <h3 data-testid="filter-outside" className="px-1.5 text-[11px] font-normal text-faint">
        <CollapseToggle collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} controls={listId} testId="filter-outside-toggle" className="items-start [&>svg]:mt-px">
          <span>
            <strong className="font-semibold text-text">
              {n} {more && "more "}
              {n === 1 ? "match" : "matches"}
            </strong>{" "}
            outside {focused ? `${focused}'s` : "the focus's"} neighborhood
          </span>
        </CollapseToggle>
      </h3>
      <div ref={body} id={listId} className="flex flex-col">
        <p data-testid="filter-outside-hint" className="pr-1.5 pl-5.5 text-[11px] text-faint">
          Double-click one to focus it.
        </p>
        <div role="list" aria-label="Matches not drawn around the focus" className="flex flex-col">
          {outside.map((id) => (
            <div key={id} role="listitem">
              <Row graph={graph} id={id} filter={filter} texts={texts} current={false} outside onLocate={onLocate} onOpen={onOpen} onHover={onHover} onFocusRow={onFocusRow} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Row({
  graph,
  id,
  filter,
  texts,
  current,
  outside = false,
  onLocate,
  onOpen,
  onHover,
  onFocusRow,
}: {
  graph: ProjectGraph;
  id: string;
  filter: GraphFilter;
  texts?: NodeTexts;
  current: boolean;
  // Not drawn: a click has nothing to center on.
  outside?: boolean;
  onLocate: (id: string) => void;
  onOpen: (id: string, where?: MatchedIn) => void;
  onHover: (id: string | undefined) => void;
  onFocusRow: (id: string | undefined) => void;
}) {
  const n = graph.nodes.get(id);
  if (!n) return null;
  const match = textMatches(n, filter.text.query, textOptions(n, filter.text, texts));
  const title = match.fields.find((f) => f.field === "title")?.ranges ?? [];
  const body = match.fields.find((f) => f.field === "body");
  const result = match.fields.find((f) => f.field === "result");
  const inComments = match.fields.filter((f): f is Extract<FieldMatch, { field: "comment" }> => f.field === "comment");
  return (
    <button
      data-testid="filter-result"
      data-reference={n.reference}
      data-outside={outside || undefined}
      aria-current={current ? "true" : undefined}
      title={outside ? "Not drawn around the focus; double-click to focus it" : "Click to center the canvas on it; double-click to focus it"}
      onClick={() => !outside && onLocate(id)}
      onDoubleClick={(e) => onOpen(id, (e.target as HTMLElement).closest<HTMLElement>("[data-where]")?.dataset.where as MatchedIn | undefined)}
      onMouseEnter={() => onHover(id)}
      onMouseLeave={() => onHover(undefined)}
      // Keyboard focus only: a click focuses the button too in some browsers
      // (Chrome) and not others (Safari), and a click's preview should end
      // with the pointer, wherever it goes.
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && onFocusRow(id)}
      onBlur={() => onFocusRow(undefined)}
      className={cn("flex w-full items-start gap-2 rounded px-1.5 py-1 text-left hover:bg-surface-2", current && "bg-surface-3 hover:bg-surface-3", outside && "opacity-60")}
    >
      <StateIcon state={nodeState(n)} className="mt-1" />
      <span className="min-w-0 flex-1">
        <NodeRef reference={n.reference} marked={match.reference} className="text-[11px]" />{" "}
        <span className={cn("text-xs [overflow-wrap:anywhere]", isClosed(n) ? "text-muted line-through" : "text-text")}>
          <Marked text={n.title} ranges={title} />
        </span>
        {body && <Where icon={FileText} field="body" where="in body" text={body.snippet.text} ranges={body.snippet.ranges} />}
        {result && <Where icon={CircleCheckBig} field="result" where="in result" text={result.snippet.text} ranges={result.snippet.ranges} />}
        {inComments.length > 0 && (
          <Where
            icon={MessageSquare}
            field="comments"
            count={inComments.length}
            where={inComments.length === 1 ? "in a comment" : `in ${inComments.length} comments`}
            text={inComments[0].snippet.text}
            ranges={inComments[0].snippet.ranges}
          />
        )}
      </span>
    </button>
  );
}

// Where text matched outside the title, and the snippet around it. The
// field is an icon, with a count past one comment; its words are there for
// screen readers and as the icon's tooltip.
function Where({ icon: Icon, field, count = 1, where, text, ranges }: { icon: LucideIcon; field: MatchedIn; count?: number; where: string; text: string; ranges: TextRange[] }) {
  return (
    <span data-testid="filter-result-where" data-where={field} className="mt-0.5 flex items-start gap-1 text-[11px] leading-snug text-muted">
      <span title={where} className="mt-px flex shrink-0 items-center gap-0.5 text-faint">
        <Icon aria-hidden className="size-3" />
        {count > 1 && <span aria-hidden className="mono text-[10px]">{count}</span>}
        <span className="sr-only">{where}: </span>
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <Marked text={text} ranges={ranges} />
      </span>
    </span>
  );
}

// Matched text boxed as the canvas boxes it (styles.css, ::highlight).
function Mark({ children }: { children: string }) {
  return <mark className="rounded-[2px] bg-[#fde047] text-[#0a0a0b]">{children}</mark>;
}

// Text with its matched ranges marked.
function Marked({ text, ranges }: { text: string; ranges: TextRange[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<Mark key={start}>{text.slice(start, end)}</Mark>);
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

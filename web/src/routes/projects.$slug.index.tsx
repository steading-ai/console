import { useMemo, useState, type ReactNode } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Priority, type Node } from "@/gen/skift/v1/skift_pb";
import { exactTime, timeAgo, toMs } from "@/domain/time";
import { Markdown } from "@/components/ui/Markdown";
import {
  buildGraph,
  chainEdges,
  downstream,
  groupByParent,
  isClosed,
  longestOpenChain,
  mostBlocking,
  nodeState,
  openBlockers,
  unblocks,
  visibleIds,
  type NodeState,
  type ProjectGraph,
} from "@/domain/graph";
import { useNodeDetail, useProjectGraph } from "@/services/skift/graph";
import { GraphCanvas } from "@/components/graph/GraphCanvas";
import { StateIcon, stateStyle } from "@/components/graph/state";
import { cn } from "@/components/ui/cn";

// Hops shown around a focused node, each way. "all" is every hop.
type Depth = 1 | 2 | 3 | "all";
const depths: Depth[] = [1, 2, 3, "all"];
const parseDepth = (v: unknown): Depth | undefined =>
  v === "all" ? "all" : ([1, 3] as const).find((d) => d === Number(v));

// docs/domain-model.md reserves ?view=epics|board|graph on this address.
// Only the graph exists yet, so the parameter is left out until a second
// view gives it something to choose between.
interface Search {
  // The focused node's number within the project.
  focus?: number;
  up?: Depth;
  down?: Depth;
  // Show done and dropped nodes.
  closed?: true;
  // Without a focus, show nodes with no edge to another drawn node.
  isolated?: true;
  // Draw nodes loose instead of inside the epics they belong to.
  flat?: true;
}

const flag = (v: unknown): true | undefined => (v === true || v === "1" || v === 1 ? true : undefined);

// The project page (docs/domain-model.md §Addresses). Only the graph view
// exists yet; epics and board are the other two the address reserves.
export const Route = createFileRoute("/projects/$slug/")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    focus: Number.isInteger(Number(s.focus)) && Number(s.focus) > 0 ? Number(s.focus) : undefined,
    up: parseDepth(s.up),
    down: parseDepth(s.down),
    closed: flag(s.closed),
    isolated: flag(s.isolated),
    flat: flag(s.flat),
  }),
  component: ProjectPage,
});

const hops = (d: Depth | undefined) => (d === "all" ? Infinity : (d ?? 2));

function ProjectPage() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data, error, isPending, dataUpdatedAt } = useProjectGraph(slug);

  const graph = useMemo(() => (data ? buildGraph(data.nodes, data.edges) : undefined), [data]);
  const byNumber = useMemo(() => {
    const m = new Map<number, Node>();
    for (const n of data?.nodes ?? []) m.set(Number(n.number), n);
    return m;
  }, [data]);
  const focusNode = search.focus ? byNumber.get(search.focus) : undefined;
  const focus = focusNode?.id;

  const ids = useMemo(
    () =>
      graph
        ? visibleIds(graph, {
            focus,
            up: hops(search.up),
            down: hops(search.down),
            showClosed: !!search.closed,
            showIsolated: !!focus || !!search.isolated,
          })
        : new Set<string>(),
    [graph, focus, search.up, search.down, search.closed, search.isolated],
  );
  const grouping = useMemo(() => (graph && !search.flat ? groupByParent(graph, ids) : undefined), [graph, ids, search.flat]);
  const chain = useMemo(() => (graph && focus ? longestOpenChain(graph, focus) : []), [graph, focus]);
  const chainKeys = useMemo(() => chainEdges(chain), [chain]);

  const set = (patch: Partial<Search>) => void navigate({ search: (s) => ({ ...s, ...patch }) });
  const focusOn = (id: string | undefined) => {
    const n = id ? graph?.nodes.get(id) : undefined;
    set({ focus: n ? Number(n.number) : undefined });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2.5 md:px-5">
        <div className="flex items-baseline gap-2">
          <Link to="/projects" className="text-lg font-semibold text-muted hover:text-text">Projects</Link>
          <span className="text-lg text-faint">/</span>
          <h1 className="text-lg font-semibold">{slug}</h1>
          <span className="text-xs text-faint">blocking graph, from skift</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs">
          <FindNode onFind={(n) => set({ focus: n })} />
          {focus && (
            <>
              <DepthPicker label="waits on" value={search.up ?? 2} onChange={(d) => set({ up: d === 2 ? undefined : d })} />
              <DepthPicker label="waited on by" value={search.down ?? 2} onChange={(d) => set({ down: d === 2 ? undefined : d })} />
            </>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-muted">
            <input type="checkbox" checked={!search.flat} onChange={(e) => set({ flat: e.target.checked ? undefined : true })} />
            group by epic
          </label>
          {!focus && (
            <label className="flex cursor-pointer items-center gap-1.5 text-muted">
              <input type="checkbox" checked={!!search.isolated} onChange={(e) => set({ isolated: e.target.checked ? true : undefined })} />
              show unconnected
            </label>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-muted">
            <input type="checkbox" checked={!!search.closed} onChange={(e) => set({ closed: e.target.checked ? true : undefined })} />
            show done
          </label>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {error ? (
            <Centered>skift could not be read: {error.message}</Centered>
          ) : isPending || !graph ? (
            <Centered>Loading {slug}…</Centered>
          ) : ids.size === 0 ? (
            <Centered>Nothing to draw with these filters. Tick "show done" or "show unconnected" to see more.</Centered>
          ) : (
            <GraphCanvas
              graph={graph}
              ids={ids}
              grouping={grouping}
              focus={focus}
              chain={chainKeys}
              onSelect={(id) => focusOn(id === focus ? undefined : id)}
            />
          )}
          <Legend />
        </div>
        {graph && (
          <aside data-testid="graph-panel" className="hidden w-80 shrink-0 overflow-y-auto border-l border-border bg-surface md:block">
            {focusNode ? (
              <FocusPanel graph={graph} node={focusNode} chain={chain} onFocus={focusOn} />
            ) : (
              <SummaryPanel graph={graph} shown={ids.size} onFocus={focusOn} />
            )}
            <div className="border-t border-border px-4 py-2 text-[10px] text-faint">
              read {dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : "—"}, refreshed every 15s
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-faint">{children}</div>;
}

function FindNode({ onFind }: { onFind: (n: number) => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(value.replace(/^.*#/, ""));
        if (Number.isInteger(n) && n > 0) onFind(n);
        setValue("");
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="focus #…"
        className="mono w-24 rounded-md border border-border bg-surface px-2 py-1 text-xs text-text placeholder:text-faint focus:border-accent focus:outline-none"
      />
    </form>
  );
}

function DepthPicker({ label, value, onChange }: { label: string; value: Depth; onChange: (d: Depth) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-muted">{label}</span>
      <div className="flex rounded-md border border-border">
        {depths.map((d) => (
          <button
            key={d}
            onClick={() => onChange(d)}
            className={cn("mono px-1.5 py-0.5", value === d ? "bg-surface-3 text-text" : "text-faint hover:text-text")}
          >
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}

const legendOrder: NodeState[] = ["ready", "claimed", "held", "blocked", "open", "done", "dropped"];

function Legend() {
  return (
    <div className="pointer-events-none absolute top-3 left-3 flex gap-3 rounded-md border border-border bg-surface/90 px-2.5 py-1.5 text-[11px]">
      {legendOrder.map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <StateIcon state={s} />
          <span className="text-muted">{s}</span>
        </span>
      ))}
      <span className="flex items-center gap-1.5 whitespace-nowrap text-muted">
        <span className="h-0.5 w-4 bg-accent" /> longest open chain
      </span>
    </div>
  );
}

function NodeLink({ graph, id, onFocus, extra }: { graph: ProjectGraph; id: string; onFocus: (id: string) => void; extra?: ReactNode }) {
  const n = graph.nodes.get(id);
  if (!n) return null;
  const state = nodeState(n);
  return (
    <button onClick={() => onFocus(id)} className="flex w-full items-start gap-2 rounded px-1.5 py-1 text-left hover:bg-surface-2">
      <StateIcon state={state} className="mt-1" />
      <span className="min-w-0 flex-1">
        <span className="mono text-[11px] text-accent">{n.reference}</span>{" "}
        <span className={cn("text-xs", isClosed(n) ? "text-muted line-through" : "text-text")}>{n.title}</span>
      </span>
      {extra && <span className="mono shrink-0 text-[11px] text-faint">{extra}</span>}
    </button>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="border-t border-border px-3 py-3 first:border-t-0">
      <h2 className="px-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{title}</h2>
      {hint && <p className="px-1.5 pt-0.5 text-[11px] text-faint">{hint}</p>}
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

function List({ graph, ids, onFocus, empty }: { graph: ProjectGraph; ids: string[]; onFocus: (id: string) => void; empty: string }) {
  if (ids.length === 0) return <p className="px-1.5 text-xs text-faint">{empty}</p>;
  return (
    <>
      {ids.map((id) => (
        <NodeLink key={id} graph={graph} id={id} onFocus={onFocus} />
      ))}
    </>
  );
}

function FocusPanel({ graph, node, chain, onFocus }: { graph: ProjectGraph; node: Node; chain: string[]; onFocus: (id: string | undefined) => void }) {
  const state = nodeState(node);
  const parent = node.parentId ? graph.nodes.get(node.parentId) : undefined;
  const waitsOn = openBlockers(graph, node.id);
  const waitedOnBy = (graph.dependents.get(node.id) ?? []).filter((d) => !isClosed(graph.nodes.get(d)));
  const frees = unblocks(graph, node.id);
  const behind = [...downstream(graph, node.id).keys()].filter((d) => !isClosed(graph.nodes.get(d))).length;
  const children = graph.children.get(node.id) ?? [];
  // The node in full (body, hold, result, comments), read for this node
  // alone. The graph's own read already has the summary fields, so the
  // header renders at once and the rest fills in.
  const detail = useNodeDetail(node.reference);
  const full = detail.data?.node ?? node;
  const created = toMs(full.createdAt);
  const result = state === "done" ? detail.data?.result?.body : undefined;
  const comments = detail.data?.comments ?? [];
  return (
    <div>
      <div className="px-4 pt-3 pb-2" data-testid="node-detail" data-loaded={detail.isSuccess ? "true" : "false"}>
        <div className="flex items-center gap-2 text-xs">
          <span className="mono text-accent">{node.reference}</span>
          <StateIcon state={state} />
          <span className={cn("mono", stateStyle[state].label)}>{state}</span>
          <button onClick={() => onFocus(undefined)} className="ml-auto text-faint hover:text-text">clear focus ✕</button>
        </div>
        <h2 className="mt-1 text-sm font-semibold leading-snug">{node.title}</h2>
        <div className="mt-1.5 flex flex-wrap gap-1" data-testid="node-tags">
          {full.kind && <Tag>{full.kind}</Tag>}
          {full.priority !== Priority.UNSPECIFIED && <Tag strong={full.priority <= Priority.P1}>{priorityName(full.priority)}</Tag>}
          {full.labels.map((l) => (
            <Tag key={l} label>
              {l}
            </Tag>
          ))}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-faint">
          {created > 0 && <span title={exactTime(created)}>created {timeAgo(created, Date.now())}</span>}
          <span>{behind} open node{behind === 1 ? "" : "s"} wait on this, transitively</span>
          {detail.isPending && <span>loading details…</span>}
        </div>
        {parent && (
          <button onClick={() => onFocus(parent.id)} className="mt-1 text-left text-[11px] text-muted hover:text-text">
            part of <span className="mono text-accent">{parent.reference}</span> {parent.title}
          </button>
        )}
        {full.hold && (
          <div data-testid="node-hold" className="mt-2 rounded-md border border-state-held/40 bg-state-held/10 px-2.5 py-1.5 text-xs">
            <div className="flex items-center gap-1.5 text-state-held">
              <StateIcon state="held" />
              <span className="font-semibold">Held</span>
              <span className="text-faint">
                by <Principal id={full.hold.by} />
                {full.hold.at && <span title={exactTime(toMs(full.hold.at))}> · {timeAgo(toMs(full.hold.at), Date.now())}</span>}
              </span>
            </div>
            {full.hold.reason && <p className="mt-0.5 text-text">{full.hold.reason}</p>}
          </div>
        )}
      </div>
      {full.body && (
        <Section title="Description">
          <div data-testid="node-body" className="px-1.5 text-xs leading-relaxed text-text">
            <Markdown text={full.body} />
          </div>
        </Section>
      )}
      {result && (
        <Section title="Result">
          <div data-testid="node-result" className="px-1.5 text-xs leading-relaxed text-text">
            <Markdown text={result} />
          </div>
        </Section>
      )}
      <Section title="Waits on" hint="open nodes that must finish first">
        <List graph={graph} ids={waitsOn} onFocus={onFocus} empty="Nothing open: no blocker stands in its way." />
      </Section>
      <Section title="Finishing it unblocks" hint="dependents left with no other open blocker">
        <List graph={graph} ids={frees} onFocus={onFocus} empty="Nothing on its own." />
      </Section>
      <Section title="Waited on by">
        <List graph={graph} ids={waitedOnBy} onFocus={onFocus} empty="Nothing open waits on it." />
      </Section>
      {chain.length > 1 && (
        <Section title={`Longest open chain · ${chain.length - 1} step${chain.length === 2 ? "" : "s"} before it`} hint="the most nodes that still have to finish one after another">
          <List graph={graph} ids={chain.slice(0, -1)} onFocus={onFocus} empty="" />
        </Section>
      )}
      {children.length > 0 && (
        <Section title={`Children · ${children.length}`}>
          <List graph={graph} ids={children} onFocus={onFocus} empty="" />
        </Section>
      )}
      {comments.length > 0 && (
        <Section title={`Comments · ${comments.length}`}>
          <ol data-testid="node-comments" className="flex flex-col gap-2 px-1.5">
            {comments.map((c) => (
              <li key={c.id} className={cn("rounded-md border border-border px-2.5 py-1.5", c.resolvedAt && "opacity-70")}>
                <div className="flex items-center gap-2 text-[11px] text-faint">
                  <Principal id={c.author} />
                  {c.revisions.length > 1 && <span>edited</span>}
                  {c.resolvedAt && <span className="ml-auto text-state-done">resolved</span>}
                </div>
                <div className="mt-0.5 text-xs leading-relaxed text-text">
                  <Markdown text={c.body} />
                </div>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}

function SummaryPanel({ graph, shown, onFocus }: { graph: ProjectGraph; shown: number; onFocus: (id: string) => void }) {
  const counts = new Map<NodeState, number>();
  for (const n of graph.nodes.values()) counts.set(nodeState(n), (counts.get(nodeState(n)) ?? 0) + 1);
  let edges = 0;
  for (const list of graph.blockers.values()) edges += list.length;
  const blocking = mostBlocking(graph, 12);
  return (
    <div>
      <div className="px-4 pt-3 pb-2">
        <h2 className="text-sm font-semibold">Whole project</h2>
        <p className="mt-1 text-[11px] text-faint">
          {graph.nodes.size} nodes · {edges} blocking edges · {shown} drawn
          {graph.external > 0 && ` · ${graph.external} edges to other projects not drawn`}
        </p>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          {(["ready", "claimed", "held", "blocked", "open", "done", "dropped"] as NodeState[])
            .filter((s) => counts.get(s))
            .map((s) => (
              <span key={s} className="flex items-center gap-1.5">
                <StateIcon state={s} />
                <span className="mono text-text">{counts.get(s)}</span>
                <span className="text-muted">{s}</span>
              </span>
            ))}
        </div>
      </div>
      <Section title="Holding up the most" hint="open nodes ranked by how much open work waits on them; click one to focus">
        {blocking.length === 0 ? (
          <p className="px-1.5 text-xs text-faint">No open node blocks another.</p>
        ) : (
          blocking.map(({ id, waiting }) => <NodeLink key={id} graph={graph} id={id} onFocus={onFocus} extra={`${waiting} behind`} />)
        )}
      </Section>
    </div>
  );
}

function Tag({ children, strong, label }: { children: ReactNode; strong?: boolean; label?: boolean }) {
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

const priorityName = (p: Priority): string => (p === Priority.UNSPECIFIED ? "" : `p${p - 1}`);

// A skift principal, by id: skift serves no display name for one yet, so the
// id is shortened to its tail, with the whole of it on hover.
function Principal({ id }: { id: string }) {
  if (!id) return <span>someone</span>;
  return (
    <span className="mono" title={id}>
      …{id.slice(-6)}
    </span>
  );
}

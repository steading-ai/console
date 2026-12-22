import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient, type Transport } from "@connectrpc/connect";
import { createQueryOptions } from "@connectrpc/connect-query";
import { GraphService, View } from "@/gen/skift/v1/service_pb";
import { Status, type Comment, type Edge, type Node } from "@/gen/skift/v1/skift_pb";
import { useTransports } from "@/routes/__root";
import { GRAPH_KEY, NODE_TEXTS_KEY, useSkiftWatchEngine, type ChangeLog, type ChangePosition } from "./watch";

// Nothing here polls. skift's WatchEvents stream (watch.ts) invalidates
// these reads when an event names their project, and each refetch reads
// again only the nodes the stream named since the last read, from the
// ChangeLog: one ListNodes walk plus one GetNode per changed node, rather
// than one per node.

// How many GetNode calls run at once.
const CONCURRENCY = 16;

export interface ProjectGraphData {
  nodes: Node[];
  edges: Edge[];
  // Where in the stream's ChangeLog this read was taken, so the next one
  // reads only what changed after it. Absent on a read that was not.
  asOf?: ChangePosition;
}

// What an incremental read starts from: the last read, and the nodes the
// stream named since it.
export interface Since<T> {
  prev: T;
  changed: ReadonlySet<string>;
}

// fetchProjectGraph reads every node of a project and every edge touching
// one. skift serves a node's edges only on GetNode, so this is one
// ListNodes walk plus one GetNode per node. A bulk read of a project's
// edges is the fact to file against skift if this proves slow.
//
// Given `since`, it reads the nodes in full as ever (ListNodes carries
// every node's derived state, which changes with its neighbors') but the
// edges only of the nodes that changed or are new, and keeps the last
// read's other edges. An edge's events name both its ends (watch.ts
// nodesOf), so an edge that changed touches a changed node, and one that
// touches a node that is gone goes with it.
export async function fetchProjectGraph(
  transport: Transport,
  project: string,
  signal?: AbortSignal,
  since?: Since<ProjectGraphData>,
): Promise<ProjectGraphData> {
  const client = createClient(GraphService, transport);

  const nodes: Node[] = [];
  let pageToken = "";
  do {
    // VIEW_FULL rather than VIEW_SUMMARY because the summary leaves out
    // parent_id, which the epic boxes and "part of" need; it also carries
    // each body. Adding parent_id to VIEW_SUMMARY is the fact to file
    // against skift.
    const res = await client.listNodes(
      { filter: { projects: [project] }, view: View.FULL, pageToken },
      { signal },
    );
    nodes.push(...res.nodes);
    pageToken = res.nextPageToken;
  } while (pageToken);

  const { read, kept } = since ? edgesToRead(since, nodes) : { read: nodes, kept: [] };
  const edges: Edge[] = [...kept];
  let next = 0;
  const worker = async () => {
    while (next < read.length) {
      const n = read[next++];
      const res = await client.getNode({ node: n.reference, view: View.REFS }, { signal });
      edges.push(...res.edges);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, read.length) }, worker));

  return { nodes, edges };
}

// edgesToRead is the incremental graph read's merge step: of the nodes
// read now, which need their edges read again (changed since the last
// read, or new), and which of the last read's edges still stand (neither
// end re-read, and neither end a node that is gone).
export function edgesToRead(since: Since<Pick<ProjectGraphData, "nodes" | "edges">>, nodes: readonly Node[]): { read: Node[]; kept: Edge[] } {
  const before = new Set(since.prev.nodes.map((n) => n.id));
  const now = new Set(nodes.map((n) => n.id));
  const read = nodes.filter((n) => since.changed.has(n.id) || !before.has(n.id));
  const reread = new Set(read.map((n) => n.id));
  const gone = (id: string) => reread.has(id) || (before.has(id) && !now.has(id));
  return { read, kept: since.prev.edges.filter((e) => !gone(e.from) && !gone(e.to)) };
}

// textsToRead is the incremental per-node read's merge step: of the given
// nodes, which to read again (changed since the last read, or not in it),
// and what the last read kept of the rest. A node no longer given is left
// out.
export function textsToRead<N extends Pick<Node, "id">>(
  since: Since<NodeTexts> | undefined,
  nodes: readonly N[],
): { read: N[]; kept: NodeTexts } {
  const kept: NodeTexts = new Map();
  if (!since) return { read: [...nodes], kept };
  for (const n of nodes) {
    const last = since.prev.get(n.id);
    if (last && !since.changed.has(n.id)) kept.set(n.id, last);
  }
  return { read: nodes.filter((n) => !kept.has(n.id)), kept };
}

// sinceLast is what an incremental read starts from: the last read and
// what the stream named after it, or undefined for a full read (no last
// read, or one from before the log was reset).
function sinceLast<T extends { asOf?: ChangePosition }>(prev: T | undefined, changes: ChangeLog): Since<T> | undefined {
  if (!prev?.asOf) return undefined;
  const changed = changes.changedSince(prev.asOf);
  return changed && { prev, changed };
}

export const projectGraphKey = (project: string) => [...GRAPH_KEY, project] as const;

export function useProjectGraph(project: string) {
  const { skift } = useTransports();
  const queryClient = useQueryClient();
  const { changes } = useSkiftWatchEngine();
  const queryKey = projectGraphKey(project);
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      // The position before the read: anything the stream names from here
      // on is read next time, even if this read already saw it.
      const asOf = changes.position();
      const since = sinceLast(queryClient.getQueryData<ProjectGraphData>(queryKey), changes);
      return { ...(await fetchProjectGraph(skift, project, signal, since)), asOf };
    },
    enabled: project !== "",
  });
}

// What the per-node read keeps of each node, by node id: its comments,
// and its result body once it is done (domain/filter.ts's NodeText).
export interface NodeText {
  comments: Comment[];
  result?: string;
}
export type NodeTexts = Map<string, NodeText>;

// fetchNodeTexts reads every given node in full (GetNode, VIEW_FULL) and
// keeps its comments and result, for a text search that includes them
// (console#13, console#123). skift has no bulk read of a project's
// comments or results; one is the fact to file against skift if this
// proves slow. Given `since`, it reads only the nodes that changed or are
// new, and keeps the last read's texts of the rest.
export async function fetchNodeTexts(
  transport: Transport,
  nodes: readonly Pick<Node, "id" | "reference">[],
  signal?: AbortSignal,
  since?: Since<NodeTexts>,
): Promise<NodeTexts> {
  const client = createClient(GraphService, transport);
  const { read, kept: texts } = textsToRead(since, nodes);
  nodes = read;
  // The first failure stops every other worker: the attempt has failed, and
  // each read still going is a node read in full for nothing (a retry reads
  // them all again). The caller's signal stops them too.
  const stop = new AbortController();
  const onAbort = () => stop.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort);
  let next = 0;
  const worker = async () => {
    while (next < nodes.length && !stop.signal.aborted) {
      const n = nodes[next++];
      const res = await client.getNode({ node: n.reference, view: View.FULL }, { signal: stop.signal });
      texts.set(n.id, { comments: res.comments, result: res.result?.body });
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, nodes.length) }, () =>
        worker().catch((e: unknown) => {
          stop.abort(e);
          throw e;
        }),
      ),
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return texts;
}

// Which nodes the per-node read covers: every node while the search
// includes comments, only the done ones (only a done node has a result)
// for Result alone, none while it includes neither or has no text.
export type NodeTextsScope = "all" | "done" | "off";

export const nodeTextsScope = (want: { comments: boolean; result: boolean }): NodeTextsScope =>
  want.comments ? "all" : want.result ? "done" : "off";

// The scope is part of the key. Disabling a query keeps its watcher, and so
// its cached data; a key of its own for "off" leaves the read that was on
// truly unwatched, so gcTime drops it. Moving between "done" and "all"
// reads afresh under the other key, for the same reason.
export const nodeTextsKey = (project: string, scope: NodeTextsScope) => [...NODE_TEXTS_KEY, project, scope] as const;

interface TextsRead {
  byNode: NodeTexts;
  asOf: ChangePosition;
}

// useNodeTexts reads the comments and results of the graph's nodes in
// `scope`, kept current by the stream like the graph. It is a query of its
// own, beside the graph's: the graph keeps its edges-only read whatever the
// search does, so a slow or failing read here never touches the canvas, and
// turning Comments and Result off leaves the read unwatched.
//
// An unwatched read is dropped at once (gcTime 0) rather than cached, so the
// next toggle reads every node afresh rather than trust a read the console
// stopped keeping current (principle 10). One retry, not three: the first
// attempt reads every node in scope.
export function useNodeTexts(project: string, graphNodes: readonly Node[] | undefined, scope: NodeTextsScope) {
  const { skift } = useTransports();
  const queryClient = useQueryClient();
  const { changes } = useSkiftWatchEngine();
  const enabled = scope !== "off";
  const queryKey = nodeTextsKey(project, scope);
  const nodes = useMemo(
    () => (scope === "done" ? graphNodes?.filter((n) => n.status === Status.DONE) : graphNodes),
    [graphNodes, scope],
  );
  const query = useQuery({
    queryKey,
    // The graph's latest nodes, so a node filed (or done) since the last
    // read is read at the next one.
    queryFn: async ({ signal }): Promise<TextsRead> => {
      const asOf = changes.position();
      const last = queryClient.getQueryData<TextsRead>(queryKey);
      const since = sinceLast(last, changes);
      const byNode = await fetchNodeTexts(skift, nodes ?? [], signal, since && { prev: since.prev.byNode, changed: since.changed });
      return { byNode, asOf };
    },
    select: (read) => read.byNode,
    enabled: enabled && !!nodes && project !== "",
    gcTime: 0,
    retry: 1,
  });
  // One write can file a node and comment on it (or complete it): its event
  // invalidates this read and the graph's together, and this one runs with
  // the graph's nodes from before it. So once the graph has a node in scope
  // this read didn't cover, it reads again (only that node; textsToRead).
  // Only after a read that succeeded: a failed one keeps the last data,
  // which never covers the node, and is retried by the query's own retry,
  // by the next event in this project (watch.ts invalidateFor), and by the
  // stream's reconnect, not here in a loop.
  const covered = query.data;
  const settled = !query.isFetching && !query.isError;
  useEffect(() => {
    if (!enabled || !nodes || !covered || !settled) return;
    if (nodes.some((n) => !covered.has(n.id))) void queryClient.invalidateQueries({ queryKey, exact: true });
    // queryKey is rebuilt every render; project and scope are what it holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, covered, settled, enabled, project, scope, queryClient]);
  return query;
}

// useNodeDetail reads one node in full: GetNode under VIEW_FULL, which adds
// what the graph's own reads leave out (comments, the hold, the result, the
// node's usage). It is for the one node a person is looking at, focused or
// hovered, never for every node in the graph. Pass no reference to read
// nothing. The stream invalidates it with its project's events (watch.ts),
// so the panel keeps up with the canvas.
// `retry` overrides the client's default for this reader only (the cache
// entry is shared): the reference popover gives up at once on a node that
// doesn't exist (console#143).
export function useNodeDetail(reference: string | undefined, { retry }: { retry?: (failures: number, error: Error) => boolean } = {}) {
  const { skift } = useTransports();
  return useQuery({
    ...createQueryOptions(
      GraphService.method.getNode,
      { node: reference ?? "", view: View.FULL },
      { transport: skift },
    ),
    enabled: !!reference,
    ...(retry ? { retry } : {}),
  });
}

// useProjects reads every project the caller may read, archived ones left
// out: the one read behind /projects and the project switcher, so the two
// share its cache. The stream invalidates it with any project's events,
// which refetches it only while a reader keeps it live. A reader that
// passes live: false still gets one read, when nothing is cached yet.
export function useProjects({ live = true }: { live?: boolean } = {}) {
  const { skift } = useTransports();
  return useQuery({
    ...createQueryOptions(GraphService.method.listProjects, { includeArchived: false }, { transport: skift }),
    enabled: (query) => live || query.state.data === undefined,
  });
}

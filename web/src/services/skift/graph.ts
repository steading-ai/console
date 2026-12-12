import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient, type Transport } from "@connectrpc/connect";
import { createQueryOptions } from "@connectrpc/connect-query";
import { GraphService, View } from "@/gen/skift/v1/service_pb";
import type { Comment, Edge, Node } from "@/gen/skift/v1/skift_pb";
import { useTransports } from "@/routes/__root";
import { COMMENTS_KEY, GRAPH_KEY, useSkiftWatchEngine, type ChangeLog, type ChangePosition } from "./watch";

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

// commentsToRead is the incremental comment read's merge step: of the given
// nodes, which to read again (changed since the last read, or not in it),
// and the last read's comments of the rest. A node no longer given is left
// out.
export function commentsToRead<N extends Pick<Node, "id">>(
  since: Since<ProjectComments> | undefined,
  nodes: readonly N[],
): { read: N[]; kept: ProjectComments } {
  const kept: ProjectComments = new Map();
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

// Each node's comments, by node id.
export type ProjectComments = Map<string, Comment[]>;

// fetchProjectComments reads every given node in full (GetNode, VIEW_FULL)
// and keeps only its comments, for a text search that includes them
// (console#13). skift has no bulk read of a project's comments; one is the
// fact to file against skift if this proves slow. Given `since`, it reads
// only the nodes that changed or are new, and keeps the last read's
// comments of the rest.
export async function fetchProjectComments(
  transport: Transport,
  nodes: readonly Pick<Node, "id" | "reference">[],
  signal?: AbortSignal,
  since?: Since<ProjectComments>,
): Promise<ProjectComments> {
  const client = createClient(GraphService, transport);
  const { read, kept: comments } = commentsToRead(since, nodes);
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
      comments.set(n.id, res.comments);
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
  return comments;
}

// Whether the read is on is part of the key. Disabling a query keeps its
// watcher, and so its cached data; a key of its own for "off" leaves the
// "on" read truly unwatched, so gcTime drops it.
export const projectCommentsKey = (project: string, on: boolean) => [...COMMENTS_KEY, project, on ? "on" : "off"] as const;

interface CommentsRead {
  byNode: ProjectComments;
  asOf: ChangePosition;
}

// useProjectComments reads the comments of the graph's nodes, kept current
// by the stream like the graph, only while `enabled` (the search includes
// comments and has text to search for). It is a query of its own, beside
// the graph's: the graph keeps its edges-only read whatever the search
// does, so a slow or failing comment read never touches the canvas, and
// turning comments off leaves the read unwatched.
//
// An unwatched comment read is dropped at once (gcTime 0) rather than
// cached, so the next toggle reads every node afresh rather than trust a
// read the console stopped keeping current (principle 10). One retry, not
// three: the first attempt reads every node.
export function useProjectComments(project: string, nodes: readonly Node[] | undefined, enabled: boolean) {
  const { skift } = useTransports();
  const queryClient = useQueryClient();
  const { changes } = useSkiftWatchEngine();
  const queryKey = projectCommentsKey(project, enabled);
  const query = useQuery({
    queryKey,
    // The graph's latest nodes, so a node filed since the last read is read
    // at the next one.
    queryFn: async ({ signal }): Promise<CommentsRead> => {
      const asOf = changes.position();
      const last = queryClient.getQueryData<CommentsRead>(queryKey);
      const since = sinceLast(last, changes);
      const byNode = await fetchProjectComments(skift, nodes ?? [], signal, since && { prev: since.prev.byNode, changed: since.changed });
      return { byNode, asOf };
    },
    select: (read) => read.byNode,
    enabled: enabled && !!nodes && project !== "",
    gcTime: 0,
    retry: 1,
  });
  // One write can file a node and comment on it: its event invalidates
  // this read and the graph's together, and this one runs with the graph's
  // nodes from before it. So once the graph has a node this read didn't
  // cover, it reads again (only that node; commentsToRead).
  // Only after a read that succeeded: a failed one keeps the last data,
  // which never covers the node, and is retried by the query's own retry
  // and by the stream's reconnect (watch.ts), not here in a loop.
  const covered = query.data;
  const settled = !query.isFetching && !query.isError;
  useEffect(() => {
    if (!enabled || !nodes || !covered || !settled) return;
    if (nodes.some((n) => !covered.has(n.id))) void queryClient.invalidateQueries({ queryKey, exact: true });
    // queryKey is rebuilt every render; project and enabled are what it holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, covered, settled, enabled, project, queryClient]);
  return query;
}

// useNodeDetail reads one node in full: GetNode under VIEW_FULL, which adds
// what the graph's own reads leave out (comments, the hold, the result, the
// node's usage). It is for the one node a person is looking at, focused or
// hovered, never for every node in the graph. Pass no reference to read
// nothing. The stream invalidates it with its project's events (watch.ts),
// so the panel keeps up with the canvas.
export function useNodeDetail(reference: string | undefined) {
  const { skift } = useTransports();
  return useQuery({
    ...createQueryOptions(
      GraphService.method.getNode,
      { node: reference ?? "", view: View.FULL },
      { transport: skift },
    ),
    enabled: !!reference,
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

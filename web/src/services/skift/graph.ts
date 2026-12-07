import { useQuery } from "@tanstack/react-query";
import { createClient, type Transport } from "@connectrpc/connect";
import { createQueryOptions } from "@connectrpc/connect-query";
import { GraphService, View } from "@/gen/skift/v1/service_pb";
import type { Comment, Edge, Node } from "@/gen/skift/v1/skift_pb";
import { useTransports } from "@/routes/__root";

// How often the graph view refetches. skift's WatchEvents is the live
// source principle 10 wants, and the console has no skift watch hook yet;
// until it does, this poll stands in behind the one hook, the way mill's
// watch polled Status before WatchRuns existed. Slower than
// SKIFT_POLL_INTERVAL_MS because each refetch is one GetNode per node.
export const GRAPH_POLL_INTERVAL_MS = 15000;

// How many GetNode calls run at once.
const CONCURRENCY = 16;

export interface ProjectGraphData {
  nodes: Node[];
  edges: Edge[];
}

// fetchProjectGraph reads every node of a project and every edge touching
// one. skift serves a node's edges only on GetNode, so this is one
// ListNodes walk plus one GetNode per node. A bulk read of a project's
// edges is the fact to file against skift if this proves slow.
export async function fetchProjectGraph(transport: Transport, project: string, signal?: AbortSignal): Promise<ProjectGraphData> {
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

  const edges: Edge[] = [];
  let next = 0;
  const worker = async () => {
    while (next < nodes.length) {
      const n = nodes[next++];
      const res = await client.getNode({ node: n.reference, view: View.REFS }, { signal });
      edges.push(...res.edges);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, nodes.length) }, worker));

  return { nodes, edges };
}

export function useProjectGraph(project: string) {
  const { skift } = useTransports();
  return useQuery({
    queryKey: ["skift", "project-graph", project],
    queryFn: ({ signal }) => fetchProjectGraph(skift, project, signal),
    refetchInterval: GRAPH_POLL_INTERVAL_MS,
    enabled: project !== "",
  });
}

// Each node's comments, by node id.
export type ProjectComments = Map<string, Comment[]>;

// fetchProjectComments reads every given node in full (GetNode, VIEW_FULL)
// and keeps only its comments, for a text search that includes them
// (console#13). skift has no bulk read of a project's comments; one is the
// fact to file against skift if this proves slow.
export async function fetchProjectComments(
  transport: Transport,
  nodes: readonly Pick<Node, "id" | "reference">[],
  signal?: AbortSignal,
): Promise<ProjectComments> {
  const client = createClient(GraphService, transport);
  const comments: ProjectComments = new Map();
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
export const projectCommentsKey = (project: string, on: boolean) => ["skift", "project-comments", project, on ? "on" : "off"] as const;

// useProjectComments reads the comments of the graph's nodes, polled with
// the graph, only while `enabled` (the search includes comments and has text
// to search for). It is a query of its own, beside the graph's: the graph
// keeps its edges-only read whatever the search does, so a slow or failing
// comment read never touches the canvas, and turning comments off leaves
// the read unwatched, which stops its polling.
//
// An unwatched comment read is dropped at once (gcTime 0) rather than
// cached: it stopped polling when it lost its watcher, so searching it on
// the next toggle would treat facts the console stopped watching as current
// (principle 10). One retry, not three: each attempt reads every node.
export function useProjectComments(project: string, nodes: readonly Node[] | undefined, enabled: boolean) {
  const { skift } = useTransports();
  return useQuery({
    queryKey: projectCommentsKey(project, enabled),
    // The graph's latest nodes, so a node filed since the last poll is read
    // at the next one.
    queryFn: ({ signal }) => fetchProjectComments(skift, nodes ?? [], signal),
    refetchInterval: GRAPH_POLL_INTERVAL_MS,
    enabled: enabled && !!nodes && project !== "",
    gcTime: 0,
    retry: 1,
  });
}

// useNodeDetail reads one node in full: GetNode under VIEW_FULL, which adds
// what the graph's own reads leave out (comments, the hold, the result, the
// node's usage). It is for the one node a person is looking at, focused or
// hovered, never for every node in the graph. Pass no reference to read
// nothing. It refetches on the graph's poll, so the panel keeps up with
// the canvas.
export function useNodeDetail(reference: string | undefined) {
  const { skift } = useTransports();
  return useQuery({
    ...createQueryOptions(
      GraphService.method.getNode,
      { node: reference ?? "", view: View.FULL },
      { transport: skift },
    ),
    refetchInterval: GRAPH_POLL_INTERVAL_MS,
    enabled: !!reference,
  });
}

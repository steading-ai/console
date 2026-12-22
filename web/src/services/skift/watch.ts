import { createContext, useContext, useSyncExternalStore } from "react";
import { Code, ConnectError, type Client, type Transport } from "@connectrpc/connect";
import type { JsonObject } from "@bufbuild/protobuf";
import type { Query, QueryClient } from "@tanstack/react-query";
import { EventService, GraphService } from "@/gen/skift/v1/service_pb";
import type { Event } from "@/gen/skift/v1/skift_pb";
import { useWhileShown } from "@/services/visible";

// docs/adrs/004: watch.ts reads skift's WatchEvents stream, the console's
// one live source for skift (principle 10), in place of the polls that
// stood in for it. Every skift read goes through gateTransport, which holds
// it until the stream has taken its opening position, so a change made
// while a screen loads arrives as an event after that position and is never
// lost. Each event invalidates the queries that read what it names (see
// invalidateFor); a burst is flushed together, and a read already in
// flight finishes before it is asked again. A dropped stream reconnects
// from the last cursor with capped, jittered backoff and marks the state
// stale meanwhile; once it is back, every skift read that failed meanwhile
// is retried. A cursor skift refuses (expired: OutOfRange; malformed:
// InvalidArgument; a well-formed one from another database is accepted,
// console#92) resubscribes from now and, once that stream is
// open, refetches every skift query and flags resynced for
// RESYNC_NOTICE_MS so the screen can say so. The root stops the stream
// while the tab is hidden and resumes it from the cursor when it's shown
// (useSkiftWatch).

const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 15_000;
const BACKOFF_JITTER = 0.3;
// How long events are collected before their invalidations go out: one
// patch is several events (an update, its edges, a lease), and each
// invalidation cancels the fetch the previous one started.
const FLUSH_MS = 20;
// How long the screen says it resynchronized.
export const RESYNC_NOTICE_MS = 5000;
// How long a resumed stream has to stay open, without a message, to count
// as live. skift sends an opening position only on a stream started from
// now; a resumed one says nothing until there is an event (console#89).
export const RESUME_GRACE_MS = 1500;
// How long reads wait for the stream's first answer before going out
// anyway (and being read again once it holds a position): a stream that
// neither answers nor fails must not leave every screen loading.
export const GATE_TIMEOUT_MS = 5000;
// Ops that change nothing the console shows: a heartbeat only moves a
// lease's expiry, and agents send one every few minutes per claim.
const UNSHOWN_OPS = new Set(["heartbeat_lease"]);

export interface SkiftWatchState {
  // The stream has taken a position at least once.
  ready: boolean;
  // The stream is down and reconnecting (or, before ready, can't connect).
  stale: boolean;
  // A cursor had expired and everything was refetched, just now.
  resynced: boolean;
}

// A point in the change log: a consumer that read at one asks, next time,
// which nodes changed after it. A different epoch means the log was reset
// (the stream resynchronized, or opened fresh after reads went out
// ungated), and nothing short of a full read is current.
export interface ChangePosition {
  epoch: number;
  seq: number;
}

// ChangeLog records which nodes events have named, so the graph's reads
// refetch only those (console#42) rather than every node. It holds the
// last change of each node, not a list, so it is bounded by the nodes the
// stream has ever named.
export class ChangeLog {
  private epoch = 0;
  private seq = 0;
  private last = new Map<string, number>();

  mark(ids: Iterable<string>): void {
    this.seq++;
    for (const id of ids) this.last.set(id, this.seq);
  }

  reset(): void {
    this.epoch++;
    this.last.clear();
  }

  position(): ChangePosition {
    return { epoch: this.epoch, seq: this.seq };
  }

  // The nodes changed after p, or undefined when p is from before a reset
  // and the consumer has to read everything again.
  changedSince(p: ChangePosition): Set<string> | undefined {
    if (p.epoch !== this.epoch) return undefined;
    const changed = new Set<string>();
    for (const [id, seq] of this.last) if (seq > p.seq) changed.add(id);
    return changed;
  }
}

// The graph's own queries, keyed by project slug (services/skift/graph.ts).
export const GRAPH_KEY = ["skift", "project-graph"] as const;
export const NODE_TEXTS_KEY = ["skift", "node-texts"] as const;

export interface SkiftWatchEngine {
  readonly changes: ChangeLog;
  start(): void;
  stop(): void;
  // Resolves once a read may go out: the stream has taken its opening
  // position, or its first attempt failed or took GATE_TIMEOUT_MS (a read
  // then goes out rather than wait on a skift that may be down; see
  // refetchOnOpen).
  opened(): Promise<void>;
  getState(): SkiftWatchState;
  subscribe(listener: () => void): () => void;
}

interface CreateSkiftWatchOptions {
  client: Pick<Client<typeof EventService>, "watchEvents">;
  queryClient: Pick<QueryClient, "invalidateQueries" | "getQueryCache">;
}

// The nodes an event names: its node, and both ends of an edge it adds or
// removes (an edge's event is on its waiting end, `to`; the other end may
// be in another project's graph).
export function nodesOf(event: Event): string[] {
  const ids = new Set<string>();
  if (event.nodeId) ids.add(event.nodeId);
  for (const side of [event.before, event.after]) {
    // skift records an edge's change as its stored row, whose ends are
    // FromNode and ToNode.
    for (const key of ["FromNode", "ToNode"]) {
      const v = (side as JsonObject | undefined)?.[key];
      if (typeof v === "string" && v !== "") ids.add(v);
    }
  }
  return [...ids];
}

function isSkiftQuery(query: Query): boolean {
  const [head, props] = query.queryKey as [unknown, { serviceName?: unknown } | undefined];
  if (head === "skift") return true;
  return head === "connect-query" && typeof props?.serviceName === "string" && props.serviceName.startsWith("skift.");
}

function isMethod(query: Query, method: { name: string }): boolean {
  const [head, props] = query.queryKey as [unknown, { serviceName?: unknown; methodName?: unknown } | undefined];
  return head === "connect-query" && props?.serviceName === GraphService.typeName && props?.methodName === method.name;
}

const isGraphQuery = (query: Query, prefix: readonly string[]) =>
  query.queryKey[0] === prefix[0] && query.queryKey[1] === prefix[1];

interface Cached {
  node?: { id?: string; projectId?: string };
  nodes?: { id?: string; projectId?: string; reference?: string }[];
  edges?: { from?: string; to?: string }[];
}

// The project a query's cached data is in, when it says.
function projectOf(data: Cached | undefined): string | undefined {
  return data?.node?.projectId || data?.nodes?.[0]?.projectId || undefined;
}

// Whether a query's cached data holds one of the nodes, or an edge to one:
// an edge across projects is recorded in its waiting end's project, so the
// other end's graph hears of it only by the node.
function holdsAny(data: Cached | undefined, nodes: ReadonlySet<string>): boolean {
  if (!data) return false;
  if (data.node?.id && nodes.has(data.node.id)) return true;
  if (data.nodes?.some((n) => n.id && nodes.has(n.id))) return true;
  return !!data.edges?.some((e) => (e.from && nodes.has(e.from)) || (e.to && nodes.has(e.to)));
}

// invalidateFor says which skift queries a batch of events touches. The
// architecture's rule (docs/architecture.md, the services table) is: a
// node event invalidates that node, its project's lists, and the inbox.
// In the console that is:
// - GetNode: every read in the event's project, not only the node's own,
//   because a node's derived state (ready, blocked, its epic's rollup)
//   changes with its neighbors' without an event of its own. Few are
//   cached (the focused node, a run's node) and only those on screen
//   refetch. A read with no data (it has only failed, or not answered yet)
//   names its node by reference alone, so its project, id and edges are
//   the cached graph's for the reference's slug (cachedNode). Were it
//   invalidated by any project's events, a node whose read fails would be
//   read again, retries and all, for every change anywhere in the org, and
//   its failure would never settle (console#140). With no graph cached for
//   the slug, or an empty one, its project is the one the cached project
//   list gives that slug: always cached beside a reference's popover of
//   another project's node (console#143); elsewhere, as on a run page,
//   only if something read it this session. With neither, it still can't
//   be told, and is invalidated as before.
// - ListNodes, GetProject, ListProjects: all of them; they are cheap and
//   rarely on screen.
// - The project graph: those in the event's project, or whose project is
//   unknown (no data yet, or an empty project). Its read refetches only
//   the nodes the ChangeLog names (graph.ts).
// - Its per-node texts (comments and results): the same, by the graph's
//   project. Their data names no project, and their key names the project
//   by slug, not by the id an event carries, so the project is the cached
//   graph's for that slug (graphProject); texts read only that graph's
//   nodes, so it is there whenever they are. Were they invalidated by any
//   project's events, a node whose read fails (and so is never covered)
//   would be read again for every change anywhere in the org (console#138).
//   One case still reads it: an edge recorded in another project, between
//   one of its nodes and a node these texts cover, names that node. That is
//   rare, and costs one read and its retry per such event, never a loop.
// - The inbox: it has no skift read yet (routes/inbox.tsx is fixtures).
// A GetNode, graph or texts read that holds a node the events name (or, for
// the first two, an edge to one) is invalidated whatever its project.
function invalidateFor(
  projects: ReadonlySet<string>,
  nodes: ReadonlySet<string>,
  graph: (slug: string) => Cached | undefined,
  projectId: (slug: string) => string | undefined,
): (query: Query) => boolean {
  const graphProject = (slug: unknown) => (typeof slug === "string" ? projectOf(graph(slug)) : undefined);
  return (query) => {
    if (isMethod(query, GraphService.method.listNodes)) return true;
    if (isMethod(query, GraphService.method.getProject)) return true;
    if (isMethod(query, GraphService.method.listProjects)) return true;
    if (isMethod(query, GraphService.method.getNode) || isGraphQuery(query, GRAPH_KEY)) {
      const data = (query.state.data as Cached | undefined) ?? cachedNode(query, graph, projectId);
      const project = projectOf(data);
      return project === undefined || projects.has(project) || holdsAny(data, nodes);
    }
    if (isGraphQuery(query, NODE_TEXTS_KEY)) {
      const project = graphProject(query.queryKey[2]);
      const read = query.state.data as { byNode?: ReadonlyMap<string, unknown> } | undefined;
      return project === undefined || projects.has(project) || [...nodes].some((id) => read?.byNode?.has(id));
    }
    return false;
  };
}

// A GetNode read with no data of its own, as the graph cached for its
// reference's slug knows the node: its id, its project, and the edges that
// touch it (cross-project ones included), so an event naming a neighbor in
// another project still counts, as it does for a read with data. When the
// graph is cached but doesn't hold the node (one filed since), just the
// project. With no graph cached for the slug (or an empty one), just the
// project the project list gives the slug. Undefined when neither knows
// it, or for any other query.
function cachedNode(query: Query, graph: (slug: string) => Cached | undefined, projectOfSlug: (slug: string) => string | undefined): Cached | undefined {
  if (!isMethod(query, GraphService.method.getNode)) return undefined;
  const input = (query.queryKey[1] as { input?: { node?: unknown } } | undefined)?.input;
  const reference = typeof input?.node === "string" ? input.node : "";
  const hash = reference.lastIndexOf("#");
  if (hash <= 0) return undefined;
  // A reference may be qualified by its org ("org/slug#7"); a graph is
  // cached by the slug alone, and its nodes' references are "slug#7".
  const slug = reference.slice(0, hash).split("/").pop()!;
  const cached = graph(slug);
  const projectId = cached?.nodes?.[0]?.projectId;
  if (!cached?.nodes || !projectId) {
    const listed = projectOfSlug(slug);
    return listed ? { node: { projectId: listed } } : undefined;
  }
  const short = `${slug}${reference.slice(hash)}`;
  const id = cached.nodes.find((n) => n.reference === short)?.id;
  if (!id) return { node: { projectId } };
  return { node: { id, projectId }, edges: cached.edges?.filter((e) => e.from === id || e.to === id) };
}

export function createSkiftWatch({ client, queryClient }: CreateSkiftWatchOptions): SkiftWatchEngine {
  const changes = new ChangeLog();
  let state: SkiftWatchState = { ready: false, stale: false, resynced: false };
  let cursor = "";
  let stopped = true;
  // Set when reads may have gone out without a position under them: the
  // first attempt failed or timed out and the gate opened anyway, or the
  // cursor was refused. The next stream to open refetches everything once
  // it holds a position.
  let refetchOnOpen = false;
  let controller: AbortController | undefined;
  let backoff = BACKOFF_BASE_MS;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let resyncTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let gateTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingProjects = new Set<string>();
  const pendingNodes = new Set<string>();
  // Reads an event touched while they were in flight, by query hash: each
  // is invalidated again once it settles (see flush). Kept, with the cache
  // subscription that settles them, for the engine's whole life rather
  // than only while the stream runs: a tab hidden while such a read is in
  // flight still owes it that re-read, and the stream shown again resumes
  // past the event that asked for it.
  const deferred = new Set<string>();
  let subscribed = false;
  const seen = new Set<string>();
  const listeners = new Set<() => void>();
  let gateOpen = false;
  const waiters: (() => void)[] = [];

  function setState(next: SkiftWatchState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function openGate() {
    if (gateOpen) return;
    gateOpen = true;
    clearTimeout(gateTimer);
    gateTimer = undefined;
    for (const resolve of waiters.splice(0)) resolve();
  }

  // Invalidating a read in flight would cancel it and start it again, and
  // a steady run of events would then keep a slow read (a big project's
  // ListNodes walk) from ever finishing. So a read in flight is left to
  // finish and invalidated once it has: it reads again, and the ChangeLog
  // tells it what changed.
  function invalidate(predicate: (query: Query) => boolean) {
    void queryClient.invalidateQueries({
      predicate: (query) => {
        if (!predicate(query)) return false;
        if (query.state.fetchStatus !== "fetching") return true;
        deferred.add(query.queryHash);
        return false;
      },
    });
  }

  function onCacheEvent(event: { type: string; query: Query }) {
    const { query } = event;
    if (!deferred.has(query.queryHash) || query.state.fetchStatus === "fetching") return;
    deferred.delete(query.queryHash);
    if (event.type === "removed") return;
    void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
  }

  // The graph cached for a slug, if any.
  function cachedGraph(slug: string): Cached | undefined {
    return queryClient.getQueryCache().find({ queryKey: [...GRAPH_KEY, slug], exact: true })?.state.data as Cached | undefined;
  }

  // The id of the project a slug names, from any cached project list.
  function listedProject(slug: string): string | undefined {
    for (const query of queryClient.getQueryCache().getAll()) {
      if (!isMethod(query, GraphService.method.listProjects)) continue;
      const projects = (query.state.data as { projects?: { id?: string; slug?: string }[] } | undefined)?.projects;
      const id = projects?.find((p) => p.slug === slug)?.id;
      if (id) return id;
    }
    return undefined;
  }

  function flush() {
    flushTimer = undefined;
    if (pendingProjects.size === 0) return;
    const predicate = invalidateFor(new Set(pendingProjects), new Set(pendingNodes), cachedGraph, listedProject);
    pendingProjects.clear();
    pendingNodes.clear();
    invalidate(predicate);
  }

  function onEvent(event: Event) {
    // Delivery is at least once; a resumed stream may hand back an event
    // it delivered just before it dropped.
    if (event.id) {
      if (seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 1000) seen.delete(seen.values().next().value as string);
    }
    if (UNSHOWN_OPS.has(event.op)) return;
    const nodes = nodesOf(event);
    changes.mark(nodes);
    for (const id of nodes) pendingNodes.add(id);
    pendingProjects.add(event.projectId);
    flushTimer ??= setTimeout(flush, FLUSH_MS);
  }

  // The stream holds a position: its first message, or a resumed stream
  // that has stayed open for RESUME_GRACE_MS.
  function onOpen() {
    backoff = BACKOFF_BASE_MS;
    const resynced = refetchOnOpen && state.ready;
    if (refetchOnOpen) {
      refetchOnOpen = false;
      changes.reset();
      void queryClient.invalidateQueries({ predicate: isSkiftQuery });
    } else if (state.stale) {
      // Back after a drop: reads that failed while it was down are not
      // named by any event, so retry them here.
      void queryClient.invalidateQueries({ predicate: (q) => isSkiftQuery(q) && q.state.status === "error" });
    }
    setState({ ready: true, stale: false, resynced: resynced || state.resynced });
    if (resynced) {
      clearTimeout(resyncTimer);
      resyncTimer = setTimeout(() => {
        resyncTimer = undefined;
        if (!stopped) setState({ ...state, resynced: false });
      }, RESYNC_NOTICE_MS);
    }
    openGate();
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        resolve();
      }, ms);
    });
  }

  // Reads go out without a position: refetch them once a stream holds one.
  function openUngated() {
    if (gateOpen) return;
    refetchOnOpen = true;
    openGate();
  }

  async function handleDrop() {
    // Never connected: let reads go out (they show skift's error, or
    // succeed if only the stream failed).
    openUngated();
    if (!state.stale) setState({ ...state, stale: true });
    const jitter = backoff * BACKOFF_JITTER * (Math.random() * 2 - 1);
    const delay = Math.max(0, backoff + jitter);
    backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
    await sleep(delay);
  }

  async function run(signal: AbortSignal) {
    // Checks its own signal, not `stopped`: under StrictMode a stop and a
    // start come back to back, and the aborted loop must not carry on
    // beside the new one.
    while (!signal.aborted) {
      let open = false;
      const opened = () => {
        if (open || signal.aborted) return;
        open = true;
        onOpen();
      };
      // A resumed stream sends nothing until there is something to send.
      // The timer belongs to this attempt alone: it is cleared the moment
      // the attempt ends, before any backoff, or a failed attempt would
      // count as live while the next one waits.
      const grace = cursor !== "" ? setTimeout(opened, RESUME_GRACE_MS) : undefined;
      let failure: { error: unknown } | undefined;
      try {
        for await (const response of client.watchEvents({ cursor }, { signal })) {
          if (response.event) onEvent(response.event);
          cursor = response.cursor;
          opened();
        }
      } catch (error) {
        failure = { error };
      } finally {
        clearTimeout(grace);
      }
      if (signal.aborted) return;
      if (failure) {
        const code = ConnectError.from(failure.error).code;
        if (code === Code.OutOfRange || (code === Code.InvalidArgument && cursor !== "")) {
          // The cursor is older than skift's replay window, or malformed:
          // events after it may be gone. Start from now, and refetch once
          // that holds. (A well-formed cursor from another skift database
          // is accepted, and may skip events: console#92.)
          cursor = "";
          refetchOnOpen = true;
          backoff = BACKOFF_BASE_MS;
          continue;
        }
      }
      // A failure, or a clean end (skift is draining): resume from the
      // cursor after a backoff.
      await handleDrop();
    }
  }

  return {
    changes,
    start() {
      if (!stopped) return;
      stopped = false;
      controller = new AbortController();
      if (!subscribed) {
        subscribed = true;
        queryClient.getQueryCache().subscribe(onCacheEvent);
      }
      if (!gateOpen) gateTimer = setTimeout(openUngated, GATE_TIMEOUT_MS);
      void run(controller.signal);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      controller?.abort();
      controller = undefined;
      // What the stream already named is still owed its invalidation.
      clearTimeout(flushTimer);
      flush();
      for (const t of [reconnectTimer, resyncTimer, gateTimer]) clearTimeout(t);
      reconnectTimer = resyncTimer = gateTimer = undefined;
    },
    opened() {
      if (gateOpen) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    getState() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// gateTransport is the skift transport every read uses: each call waits
// for the stream's opening position before it goes out (subscribe before
// you fetch). The stream itself is opened on the ungated transport.
export function gateTransport(inner: Transport, opened: () => Promise<void>): Transport {
  return {
    async unary(...args) {
      await opened();
      return inner.unary(...args);
    },
    async stream(...args) {
      await opened();
      return inner.stream(...args);
    },
  };
}

// The one place a SkiftWatchEngine runs: the root route creates it and
// mounts it with useSkiftWatch, which runs it while the tab is shown.
// Everything else reads it through SkiftWatchContext.
export function useSkiftWatch(engine: SkiftWatchEngine): void {
  useWhileShown(engine);
}

export const SkiftWatchContext = createContext<SkiftWatchEngine | undefined>(undefined);

export function useSkiftWatchEngine(): SkiftWatchEngine {
  const engine = useContext(SkiftWatchContext);
  if (!engine) throw new Error("useSkiftWatchEngine must be used within RootComponent");
  return engine;
}

export function useSkiftWatchState(): SkiftWatchState {
  const engine = useSkiftWatchEngine();
  return useSyncExternalStore(engine.subscribe, engine.getState);
}

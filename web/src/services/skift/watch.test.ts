import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { WatchEventsResponseSchema, type WatchEventsResponse } from "@/gen/skift/v1/service_pb";
import { EventSchema } from "@/gen/skift/v1/skift_pb";
import type { Transport } from "@connectrpc/connect";
import { ChangeLog, createSkiftWatch, GATE_TIMEOUT_MS, gateTransport, nodesOf, RESUME_GRACE_MS, RESYNC_NOTICE_MS, type SkiftWatchState } from "./watch";
import { createConnectQueryKey } from "@connectrpc/connect-query";
import { GraphService, ListProjectsResponseSchema } from "@/gen/skift/v1/service_pb";
import { nodeKey } from "./queries";
import { nodeTextsKey, projectGraphKey } from "./graph";

// The one mocked skift wire in the repo (AGENTS.md): createSkiftWatch takes
// its client as a plain argument, so the state machine runs against a
// scripted stream. The query cache is a real QueryClient, so what is
// asserted is what a screen would refetch.

interface Ev {
  id: string;
  node?: string;
  before?: Record<string, string>;
  project?: string;
  op?: string;
  after?: Record<string, string>;
}

function response(cursor: string, ev?: Ev): WatchEventsResponse {
  return create(WatchEventsResponseSchema, {
    cursor,
    event: ev
      ? create(EventSchema, { id: ev.id, nodeId: ev.node ?? "", projectId: ev.project ?? "p1", op: ev.op ?? "update_node", before: ev.before, after: ev.after })
      : undefined,
  });
}

// One stream attempt: what it yields, each after `delays[i]` ms, and what
// it does once that runs out: stays open (the default, like a real
// connection with nothing left to say), ends cleanly, or throws.
interface Attempt {
  items: WatchEventsResponse[];
  delays?: number[];
  then?: "end" | ConnectError;
}

function scriptedClient(attempts: Attempt[]) {
  const watchEvents = vi.fn();
  for (const attempt of attempts) {
    watchEvents.mockImplementationOnce((_req: unknown, options?: { signal?: AbortSignal }) => {
      return (async function* () {
        for (const [i, item] of attempt.items.entries()) {
          const delay = attempt.delays?.[i] ?? 0;
          if (delay > 0) await new Promise((r) => setTimeout(r, delay));
          yield item;
        }
        if (attempt.then instanceof ConnectError) throw attempt.then;
        if (attempt.then === "end") return;
        await new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new ConnectError("aborted", Code.Canceled)));
        });
      })();
    });
  }
  return { watchEvents };
}

// A GetNode read of `ref`, as a screen would hold it: the query counts its
// fetches and answers with a node in project p1.
function watchNode(queryClient: QueryClient, ref: string, id: string) {
  const fetches = vi.fn(async () => ({ node: { id, projectId: "p1", reference: ref } }));
  return { fetches, unsubscribe: observe(queryClient, nodeKey({ node: ref }), fetches) };
}

// An observer, as a mounted screen holds: it fetches on subscribing and
// refetches when invalidated.
function observe(queryClient: QueryClient, queryKey: QueryKey, queryFn: () => Promise<unknown>) {
  return new QueryObserver(queryClient, { queryKey, queryFn }).subscribe(() => {});
}

describe("createSkiftWatch", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("holds reads until the stream has taken its opening position", async () => {
    const client = scriptedClient([{ items: [response("c0")], delays: [50] }]);
    const engine = createSkiftWatch({ client, queryClient });
    const opened = vi.fn();

    engine.start();
    void engine.opened().then(opened);
    await vi.advanceTimersByTimeAsync(49);
    expect(opened).not.toHaveBeenCalled();
    expect(engine.getState()).toEqual({ ready: false, stale: false, resynced: false });

    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: false });
    engine.stop();
  });

  it("does not lose an event emitted between the stream's opening position and a screen's first read", async () => {
    // The screen's read is sent through the gate before the stream has
    // answered; it goes out once the stream opens at c0. The change lands
    // while that read is in flight, so the read may or may not have seen
    // it: the event, after the opening position, makes the screen read again.
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n1" })], delays: [20, 30] }]);
    const engine = createSkiftWatch({ client, queryClient });
    const sent = vi.fn();
    const transport = gateTransport({ unary: async () => sent(), stream: async () => sent() } as unknown as Transport, engine.opened);
    const fetches = vi.fn(async () => {
      await (transport.unary as unknown as () => Promise<void>)();
      await new Promise((r) => setTimeout(r, 40));
      return { node: { id: "n1", projectId: "p1" } };
    });

    engine.start();
    const unsubscribe = observe(queryClient, nodeKey({ node: "p#1" }), fetches);
    await vi.advanceTimersByTimeAsync(10);
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(200);
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(engine.changes.changedSince({ epoch: 0, seq: 0 })).toEqual(new Set(["n1"]));
    unsubscribe();
    engine.stop();
  });

  it("invalidates the event's project and leaves another project's reads alone", async () => {
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n9", project: "p2" })], delays: [0, 30] }]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await engine.opened();
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toHaveBeenCalledTimes(1);
    unsubscribe();
    engine.stop();
  });

  it("invalidates another project's read that holds an edge to a node the event names", async () => {
    // An edge from n1 (p1) into n9 (p2) is recorded on n9, in p2.
    const client = scriptedClient([
      { items: [response("c0"), response("c1", { id: "e1", node: "n9", project: "p2", op: "remove_edge", after: { FromNode: "n1", ToNode: "n9" } })], delays: [0, 30] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await engine.opened();
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toHaveBeenCalledTimes(2);
    unsubscribe();
    engine.stop();
  });

  // The text search's per-node texts of project "slug" (id p1), beside the
  // graph they read from (graph.ts useNodeTexts): the texts count their
  // fetches and hold n1, the one node their read covered.
  function watchTexts(withGraph = true) {
    const graph = withGraph
      ? observe(queryClient, projectGraphKey("slug"), async () => ({ nodes: [{ id: "n1", projectId: "p1" }, { id: "n2", projectId: "p1" }], edges: [] }))
      : () => {};
    const fetches = vi.fn(async () => ({ byNode: new Map([["n1", { comments: [] }]]) }));
    const texts = observe(queryClient, nodeTextsKey("slug", "all"), fetches);
    return {
      fetches,
      unsubscribe: () => {
        texts();
        graph();
      },
    };
  }

  async function textsFetchesAfter(ev: Ev, withGraph = true): Promise<number> {
    const client = scriptedClient([{ items: [response("c0"), response("c1", ev)], delays: [0, 30] }]);
    const engine = createSkiftWatch({ client, queryClient });
    engine.start();
    await engine.opened();
    const { fetches, unsubscribe } = watchTexts(withGraph);
    await vi.advanceTimersByTimeAsync(100);
    const n = fetches.mock.calls.length;
    unsubscribe();
    engine.stop();
    return n;
  }

  it("leaves a graph's texts alone for an event in another project", async () => {
    // A node whose texts can't be read is never covered, so every refetch
    // reads it again: an unrelated project's change must not ask for one.
    expect(await textsFetchesAfter({ id: "e1", node: "n9", project: "p2" })).toBe(1);
  });

  it("invalidates a graph's texts for an event in their own project", async () => {
    expect(await textsFetchesAfter({ id: "e1", node: "n2", project: "p1" })).toBe(2);
  });

  it("invalidates a graph's texts for an event naming a node they hold, whatever its project", async () => {
    expect(await textsFetchesAfter({ id: "e1", node: "n1", project: "p2" })).toBe(2);
  });

  it("invalidates texts whose graph isn't cached, since their project can't be told", async () => {
    expect(await textsFetchesAfter({ id: "e1", node: "n9", project: "p2" }, false)).toBe(2);
  });

  // A GetNode read of slug#1 (or `ref`) that always fails, so it has no
  // data of its own (console#140), beside the graph of project "slug" (id
  // p1) that holds the node as n1, blocked by n9 in project p2, and
  // slug#2 as n2, which no edge touches; n8, in p2, blocks n3.
  // `graph` "empty" caches a graph with no nodes, which names no project;
  // `listed` caches the project list, which names slug's project, p1.
  async function failedNodeFetchesAfter(ev: Ev, withGraph: boolean | "empty" = true, ref = "slug#1", listed = false): Promise<number> {
    const client = scriptedClient([{ items: [response("c0"), response("c1", ev)], delays: [0, 30] }]);
    const engine = createSkiftWatch({ client, queryClient });
    engine.start();
    await engine.opened();
    if (listed)
      queryClient.setQueryData(
        createConnectQueryKey({ schema: GraphService.method.listProjects, input: { includeArchived: false }, cardinality: "finite" }),
        create(ListProjectsResponseSchema, {
          projects: [
            { id: "p1", slug: "slug" },
            { id: "p2", slug: "other" },
          ],
        }),
      );
    const graph = withGraph === "empty"
      ? observe(queryClient, projectGraphKey("slug"), async () => ({ nodes: [], edges: [] }))
      : withGraph
      ? observe(queryClient, projectGraphKey("slug"), async () => ({
          nodes: [
            { id: "n1", projectId: "p1", reference: "slug#1" },
            { id: "n2", projectId: "p1", reference: "slug#2" },
          ],
          edges: [
            { from: "n9", to: "n1" },
            { from: "n8", to: "n3" },
          ],
        }))
      : () => {};
    const fetches = vi.fn(async () => {
      throw new ConnectError("unreadable", Code.Internal);
    });
    const read = observe(queryClient, nodeKey({ node: ref }), fetches);
    await vi.advanceTimersByTimeAsync(100);
    const n = fetches.mock.calls.length;
    read();
    graph();
    engine.stop();
    return n;
  }

  it("leaves a node read that has only failed alone for an event in another project", async () => {
    // Read again for every change anywhere, its retries and all, its
    // failure would never settle. (n7 is unrelated: not n9, its neighbor.)
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n7", project: "p2" })).toBe(1);
  });

  it("invalidates a node read that has only failed for an event in its own project", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n2", project: "p1" })).toBe(2);
  });

  it("invalidates a node read that has only failed for an event naming its node, whatever its project", async () => {
    // An edge from n1 into n9 (p2) is recorded on n9, in p2; the graph knows
    // slug#1 is n1.
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2", op: "remove_edge", after: { FromNode: "n1", ToNode: "n9" } })).toBe(2);
  });

  it("invalidates a node read that has only failed for an event naming a neighbor across projects", async () => {
    // n9, in p2, blocks n1: its completion names only n9, and changes n1.
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2", op: "complete_node" })).toBe(2);
  });

  it("knows a node that no edge touches by its own id: an event naming it re-reads it, whatever its project", async () => {
    // n2 has no edge in the graph, so only its id can match.
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n7", project: "p2", op: "add_edge", after: { FromNode: "n2", ToNode: "n7" } }, true, "slug#2")).toBe(2);
  });

  it("takes only its own node's edges from the graph: a neighbor of another node changing elsewhere leaves it alone", async () => {
    // n8, in p2, blocks n3, not n1.
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n8", project: "p2", op: "complete_node" })).toBe(1);
  });

  it("knows an org-qualified reference's node by the graph's own reference", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n1", project: "p2" }, true, "org/slug#1")).toBe(2);
    expect(await failedNodeFetchesAfter({ id: "e2", node: "n8", project: "p2" }, true, "org/slug#1")).toBe(1);
  });

  it("invalidates a node read that has only failed when neither a graph nor the project list knows its slug, since its project can't be told", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2" }, false)).toBe(2);
  });

  // console#143: another project's node in a reference's popover, or a run
  // page's node, has no graph cached; the project list names its project.
  it("with no graph cached for its slug, knows a failed node read's project from the project list: another project's event leaves it alone", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2" }, false, "slug#1", true)).toBe(1);
  });

  it("with no graph cached for its slug, invalidates a failed node read for an event in the project the list names", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p1" }, false, "slug#1", true)).toBe(2);
  });

  it("knows an org-qualified reference's project from the project list by its slug", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2" }, false, "org/slug#1", true)).toBe(1);
  });

  it("with an empty graph cached for its slug, which names no project, falls back to the project list", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2" }, "empty", "slug#1", true)).toBe(1);
  });

  it("with an empty graph cached for its slug and no project list, can't tell its project, and invalidates it", async () => {
    expect(await failedNodeFetchesAfter({ id: "e1", node: "n9", project: "p2" }, "empty", "slug#1", false)).toBe(2);
  });

  it("flushes a burst of events as one invalidation", async () => {
    const burst = [response("c0"), response("c1", { id: "e1", node: "n1" }), response("c2", { id: "e2", node: "n2" }), response("c3", { id: "e3", node: "n3" })];
    const client = scriptedClient([{ items: burst }]);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(engine.changes.changedSince({ epoch: 0, seq: 0 })).toEqual(new Set(["n1", "n2", "n3"]));
    engine.stop();
  });

  it("skips an event a resumed stream hands back again", async () => {
    // Delivery is at least once: the resume from c1 repeats e1.
    const client = scriptedClient([
      { items: [response("c0"), response("c1", { id: "e1", node: "n1" })], delays: [0, 50], then: "end" },
      { items: [response("c1", { id: "e1", node: "n1" })] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await engine.opened();
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(100);
    const after = engine.changes.position();
    expect(fetches).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(client.watchEvents).toHaveBeenCalledTimes(2);
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(engine.changes.position()).toEqual(after);
    unsubscribe();
    engine.stop();
  });

  it("reconnects from the last cursor after a drop, and is live once the resumed stream has stayed open", async () => {
    // As skift does: a resumed stream sends nothing until there is an
    // event (console#89), here 3s after it opens.
    const client = scriptedClient([
      { items: [response("c0"), response("c1", { id: "e1", node: "n1" })], then: new ConnectError("gone", Code.Unavailable) },
      { items: [response("c2", { id: "e2", node: "n2" })], delays: [3000] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const states: SkiftWatchState[] = [];
    engine.subscribe(() => states.push(engine.getState()));

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getState()).toEqual({ ready: true, stale: true, resynced: false });

    // The 500ms backoff, then the grace period on the quiet resumed stream.
    await vi.advanceTimersByTimeAsync(500 + RESUME_GRACE_MS - 1);
    expect(engine.getState().stale).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: false });
    expect(client.watchEvents).toHaveBeenCalledTimes(2);
    expect(client.watchEvents.mock.calls[0][0]).toEqual({ cursor: "" });
    expect(client.watchEvents.mock.calls[1][0]).toEqual({ cursor: "c1" });

    // The change made while it was down arrives on the resumed stream.
    await vi.advanceTimersByTimeAsync(3000);
    expect(engine.changes.changedSince({ epoch: 0, seq: 0 })).toEqual(new Set(["n1", "n2"]));
    engine.stop();
  });

  it("stays reconnecting through an outage, however long, with its backoff growing to the cap", async () => {
    // Live at c0, then every resumed attempt fails at once.
    const down = new ConnectError("down", Code.Unavailable);
    const client = scriptedClient([{ items: [response("c0")], then: down }, ...Array.from({ length: 12 }, () => ({ items: [], then: down }))]);
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const states: SkiftWatchState[] = [];
    engine.subscribe(() => states.push(engine.getState()));

    engine.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states[0]).toEqual({ ready: true, stale: false, resynced: false });
    expect(states.slice(1).every((st) => st.stale)).toBe(true);
    // Attempts at 0, 0.5, 1.5, 3.5, 7.5, 15.5, 30.5 and 45.5s (waits of 0.5,
    // 1, 2, 4, 8, then the 15s cap); the next is at 60.5s.
    expect(client.watchEvents).toHaveBeenCalledTimes(8);
    engine.stop();
  });

  it("re-reads a read an event deferred even if the tab is hidden before it settles", async () => {
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n1" })], delays: [0, 100] }, { items: [] }]);
    const engine = createSkiftWatch({ client, queryClient });
    let finished = 0;
    const fetches = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 300));
      finished++;
      return { node: { id: "n1", projectId: "p1" } };
    });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribe = observe(queryClient, nodeKey({ node: "p#1" }), fetches);
    // The event lands mid-read (at 100ms) and is flushed (at 120ms).
    await vi.advanceTimersByTimeAsync(150);
    engine.stop();
    await vi.advanceTimersByTimeAsync(400);
    expect(finished).toBeGreaterThanOrEqual(1);
    expect(fetches).toHaveBeenCalledTimes(2);
    engine.start();
    unsubscribe();
    engine.stop();
  });

  it("retries the reads that failed while it was down, once it is back", async () => {
    const client = scriptedClient([
      { items: [response("c0")], then: new ConnectError("gone", Code.Unavailable) },
      { items: [] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    let fail = true;
    const fetches = vi.fn(async () => {
      if (fail) throw new Error("skift is down");
      return { node: { id: "n1", projectId: "p1" } };
    });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribe = observe(queryClient, nodeKey({ node: "p#1" }), fetches);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryState(nodeKey({ node: "p#1" }))?.status).toBe("error");

    fail = false;
    await vi.advanceTimersByTimeAsync(500 + RESUME_GRACE_MS);
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(nodeKey({ node: "p#1" }))?.status).toBe("success");
    unsubscribe();
    engine.stop();
  });

  it("backs off with a cap between failed attempts", async () => {
    const down = new ConnectError("down", Code.Unavailable);
    const client = scriptedClient(Array.from({ length: 12 }, () => ({ items: [], then: down })));
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    engine.start();
    // 500 + 1000 + 2000 + 4000 + 8000 + 15000 + 15000: seven waits, eight attempts.
    await vi.advanceTimersByTimeAsync(45_500);
    expect(client.watchEvents).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(client.watchEvents).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.watchEvents).toHaveBeenCalledTimes(9);
    engine.stop();
  });

  it("opens reads when the first attempt fails, and refetches them once a stream holds a position", async () => {
    const client = scriptedClient([{ items: [], then: new ConnectError("down", Code.Unavailable) }, { items: [response("c0")] }]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await engine.opened();
    expect(engine.getState()).toEqual({ ready: false, stale: true, resynced: false });
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(0);
    const before = engine.changes.position();

    await vi.advanceTimersByTimeAsync(1000);
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: false });
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(engine.changes.changedSince(before)).toBeUndefined();
    unsubscribe();
    engine.stop();
  });

  it("on an expired cursor, resubscribes from now, refetches everything once open, and says so", async () => {
    const client = scriptedClient([
      { items: [response("c0")], then: new ConnectError("gone", Code.Unavailable) },
      { items: [], then: new ConnectError("cursor expired", Code.OutOfRange) },
      { items: [response("d0")], delays: [40] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    const other = vi.fn(async () => ["something"]);
    const unsubscribeOther = observe(queryClient, ["skift", "project-graph", "p"], other);
    await vi.advanceTimersByTimeAsync(0);
    const before = engine.changes.position();

    // The drop's backoff (500ms), then the refused resume, then the fresh
    // stream still opening: nothing is refetched until it holds a position.
    await vi.advanceTimersByTimeAsync(520);
    expect(client.watchEvents).toHaveBeenCalledTimes(3);
    expect(client.watchEvents.mock.calls[1][0]).toEqual({ cursor: "c0" });
    expect(client.watchEvents.mock.calls[2][0]).toEqual({ cursor: "" });
    expect(fetches).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(20);
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(2);
    expect(engine.changes.changedSince(before)).toBeUndefined();
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: true });

    await vi.advanceTimersByTimeAsync(RESYNC_NOTICE_MS);
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: false });
    unsubscribe();
    unsubscribeOther();
    engine.stop();
  });

  it("starts from now and refetches everything when skift finds the cursor malformed", async () => {
    // A cursor skift can't decode is InvalidArgument. (One from another
    // skift database decodes, and isn't caught: console#92.)
    const client = scriptedClient([
      { items: [response("c0")], then: new ConnectError("gone", Code.Unavailable) },
      { items: [], then: new ConnectError("malformed cursor", Code.InvalidArgument) },
      { items: [response("d0")] },
    ]);
    const engine = createSkiftWatch({ client, queryClient });
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(client.watchEvents.mock.calls.map(([req]) => (req as { cursor: string }).cursor)).toEqual(["", "c0", ""]);
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: true });
    unsubscribe();
    engine.stop();
  });

  it("ignores a lease heartbeat, which changes nothing on screen", async () => {
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n1", op: "heartbeat_lease" })] }]);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(spy).not.toHaveBeenCalled();
    expect(engine.changes.changedSince({ epoch: 0, seq: 0 })).toEqual(new Set());
    engine.stop();
  });

  it("lets a read in flight finish, then reads once more, however many events arrive meanwhile", async () => {
    // Ten events 50ms apart while a read takes 300ms: cancelling on each
    // would never let it finish.
    const items = [response("c0"), ...Array.from({ length: 10 }, (_, i) => response(`c${i + 1}`, { id: `e${i}`, node: "n1" }))];
    const client = scriptedClient([{ items, delays: [0, 100, ...Array(9).fill(50)] }]);
    const engine = createSkiftWatch({ client, queryClient });
    let finished = 0;
    const fetches = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 300));
      finished++;
      return { node: { id: "n1", projectId: "p1" } };
    });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribe = observe(queryClient, nodeKey({ node: "p#1" }), fetches);
    await vi.advanceTimersByTimeAsync(2000);
    // The first read, one after the events it overlapped, one after the rest.
    expect(finished).toBe(fetches.mock.calls.length);
    expect(fetches.mock.calls.length).toBeLessThanOrEqual(4);
    expect(finished).toBeGreaterThanOrEqual(2);
    unsubscribe();
    engine.stop();
  });

  it("lets reads go out after GATE_TIMEOUT_MS when the stream neither answers nor fails, and refetches them once it does", async () => {
    const client = scriptedClient([{ items: [response("c0")], delays: [GATE_TIMEOUT_MS + 1000] }]);
    const engine = createSkiftWatch({ client, queryClient });
    const opened = vi.fn();

    engine.start();
    void engine.opened().then(opened);
    await vi.advanceTimersByTimeAsync(GATE_TIMEOUT_MS - 1);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveBeenCalledTimes(1);
    const { fetches, unsubscribe } = watchNode(queryClient, "p#1", "n1");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetches).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(engine.getState().ready).toBe(true);
    expect(fetches).toHaveBeenCalledTimes(2);
    unsubscribe();
    engine.stop();
  });

  it("stop() still invalidates for the events it had collected", async () => {
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n1" })] }]);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(spy).not.toHaveBeenCalled();
    engine.stop();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("resumes from the cursor after a stop and start, as a hidden tab shown again does", async () => {
    const client = scriptedClient([{ items: [response("c0"), response("c1", { id: "e1", node: "n1" })] }, { items: [] }]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(100);
    engine.stop();
    engine.start();
    await vi.advanceTimersByTimeAsync(RESUME_GRACE_MS);
    expect(client.watchEvents.mock.calls[1][0]).toEqual({ cursor: "c1" });
    expect(engine.getState()).toEqual({ ready: true, stale: false, resynced: false });
    engine.stop();
  });

  it("stop() aborts the stream, and a restart opens exactly one new stream", async () => {
    const client = scriptedClient([{ items: [response("c0")] }, { items: [response("c0")] }]);
    const engine = createSkiftWatch({ client, queryClient });

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const [, options] = client.watchEvents.mock.calls[0] as [unknown, { signal?: AbortSignal }];
    expect(options.signal?.aborted).toBe(false);

    // StrictMode's stop-then-start.
    engine.stop();
    expect(options.signal?.aborted).toBe(true);
    engine.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.watchEvents).toHaveBeenCalledTimes(2);

    engine.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.watchEvents).toHaveBeenCalledTimes(2);
  });
});

describe("nodesOf", () => {
  it("names an edge event's both ends", () => {
    const ev = create(EventSchema, { nodeId: "to", op: "add_edge", after: { FromNode: "from", ToNode: "to", Kind: "blocks" } });
    expect(nodesOf(ev).sort()).toEqual(["from", "to"]);
  });
});

describe("ChangeLog", () => {
  it("names the nodes changed after a position, and none after a reset", () => {
    const log = new ChangeLog();
    log.mark(["a"]);
    const p = log.position();
    log.mark(["b"]);
    log.mark(["a"]);
    expect(log.changedSince(p)).toEqual(new Set(["a", "b"]));
    expect(log.changedSince(log.position())).toEqual(new Set());
    log.reset();
    expect(log.changedSince(p)).toBeUndefined();
  });
});

describe("gateTransport", () => {
  it("sends no read until the stream is open, then sends each one held", async () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const unary = vi.fn(async () => "answered");
    const stream = vi.fn(async () => "streamed");
    const gated = gateTransport({ unary, stream } as unknown as Transport, () => opened);
    const call = (gated.unary as unknown as () => Promise<string>)();
    const streamCall = (gated.stream as unknown as () => Promise<string>)();

    await Promise.resolve();
    expect(unary).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();

    open();
    await expect(call).resolves.toBe("answered");
    await expect(streamCall).resolves.toBe("streamed");
  });
});

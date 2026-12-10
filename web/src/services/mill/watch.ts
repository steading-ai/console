import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { Code, ConnectError, type Client } from "@connectrpc/connect";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { StoreService } from "@/gen/mill/v1/store_pb";
import { useWhileShown } from "@/services/visible";
import { runKey, runsKey, inboxKey, homeKey, historyKey, listWorkflowsKey, costKey, endedRunsKey } from "./queries";

// docs/adrs/004: watch.ts reads mill's WatchRuns stream. It opens the
// stream at the held cursor, takes the opening position from the stream's
// first message, and invalidates by the rules below on each event. A
// dropped stream reconnects from the last cursor with jittered backoff and
// marks the position stale meanwhile; a cursor mill has expired invalidates
// everything, resubscribes from now, and flags resynced for one render.

const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 15_000;
const BACKOFF_JITTER = 0.3;

const WORKER_PREFIX: QueryKey = ["worker"];

// Ops that put a run into or take it out of needing operator attention.
const ATTENTION_OPS = new Set(["mark_waiting", "park", "failed", "resume", "reopen", "rerun", "done", "abandoned", "cancel_requested"]);
// Ops after which a run will not change again.
const TERMINAL_OPS = new Set(["done", "failed", "abandoned"]);
// Worker-lifecycle ops that carry no step_run_id but still concern a worker.
const WORKER_OPS = new Set(["record_workspace", "finish_workspace"]);

export interface WatchState {
  ready: boolean;
  stale: boolean;
  resynced: boolean;
}

export interface MillWatchEngine {
  start(): void;
  stop(): void;
  whenReady(): Promise<void>;
  getState(): WatchState;
  subscribe(listener: () => void): () => void;
}

interface CreateMillWatchOptions {
  client: Pick<Client<typeof StoreService>, "watchRuns">;
  queryClient: Pick<QueryClient, "invalidateQueries">;
}

export function createMillWatch({ client, queryClient }: CreateMillWatchOptions): MillWatchEngine {
  let state: WatchState = { ready: false, stale: false, resynced: false };
  let cursor = "";
  let stopped = true;
  let controller: AbortController | undefined;
  let backoff = BACKOFF_BASE_MS;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let resyncTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const waiters: (() => void)[] = [];

  function setState(next: WatchState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function invalidate(key: QueryKey) {
    void queryClient.invalidateQueries({ queryKey: key });
  }

  function invalidateForEvent(op: string, runId: string, stepRunId: string) {
    invalidate(runKey(runId));
    invalidate(runsKey());
    if (stepRunId !== "" || WORKER_OPS.has(op)) invalidate(WORKER_PREFIX);
    if (ATTENTION_OPS.has(op)) {
      invalidate(inboxKey());
      invalidate(homeKey());
    }
    if (TERMINAL_OPS.has(op)) {
      invalidate(historyKey());
      invalidate(listWorkflowsKey());
      invalidate(costKey());
      invalidate(endedRunsKey());
    }
  }

  function markReady() {
    const wasReady = state.ready;
    if (!state.ready || state.stale) setState({ ...state, ready: true, stale: false });
    if (!wasReady) {
      for (const resolve of waiters.splice(0)) resolve();
    }
  }

  function resync() {
    void queryClient.invalidateQueries({});
    cursor = "";
    backoff = BACKOFF_BASE_MS;
    setState({ ...state, stale: false, resynced: true });
    resyncTimer = setTimeout(() => {
      resyncTimer = undefined;
      if (!stopped) setState({ ...state, resynced: false });
    }, 0);
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        resolve();
      }, ms);
    });
  }

  async function handleDrop() {
    if (!state.stale) setState({ ...state, stale: true });
    const jitter = backoff * BACKOFF_JITTER * (Math.random() * 2 - 1);
    const delay = Math.max(0, backoff + jitter);
    backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
    await sleep(delay);
  }

  async function run(signal: AbortSignal) {
    // Checks its own signal, not `stopped`: a stop and a start can come
    // back to back (StrictMode, or a tab hidden and shown), and the aborted
    // loop must not carry on beside the new one.
    while (!signal.aborted) {
      try {
        let first = true;
        for await (const response of client.watchRuns({ cursor }, { signal })) {
          if (response.event) {
            const { op, runId, stepRunId } = response.event;
            invalidateForEvent(op, runId, stepRunId);
          }
          cursor = response.cursor;
          if (first) {
            first = false;
            backoff = BACKOFF_BASE_MS;
            markReady();
          }
        }
        if (signal.aborted) return;
        await handleDrop();
      } catch (err) {
        if (signal.aborted) return;
        if (ConnectError.from(err).code === Code.FailedPrecondition) {
          resync();
        } else {
          await handleDrop();
        }
      }
    }
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      controller = new AbortController();
      void run(controller.signal);
    },
    stop() {
      stopped = true;
      controller?.abort();
      controller = undefined;
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      clearTimeout(resyncTimer);
      resyncTimer = undefined;
    },
    whenReady() {
      if (state.ready) return Promise.resolve();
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

// The one place a MillWatchEngine is mounted: useMillWatch owns it and runs
// it while the tab is shown (useWhileShown: hidden tabs give their
// connections back, and resume from the cursor). Every other consumer reads its state
// through MillWatchContext/useMillWatchState instead of calling this again
// — a second call would open a second stream of mill.
export function useMillWatch(
  client: Pick<Client<typeof StoreService>, "watchRuns">,
  queryClient: Pick<QueryClient, "invalidateQueries">,
): WatchState {
  const engineRef = useRef<MillWatchEngine | undefined>(undefined);
  if (!engineRef.current) {
    engineRef.current = createMillWatch({ client, queryClient });
  }
  const engine = engineRef.current;

  useWhileShown(engine);

  return useSyncExternalStore(engine.subscribe, engine.getState);
}

export const MillWatchContext = createContext<WatchState>({ ready: false, stale: false, resynced: false });

export function useMillWatchState(): WatchState {
  return useContext(MillWatchContext);
}

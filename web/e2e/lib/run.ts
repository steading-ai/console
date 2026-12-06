// startRun and advanceTo poll mill's own StoreService over its unix
// socket — the same Connect protocol the console's proxy forwards
// (internal/server/proxy.go, proven in steading#2's own
// `curl -X POST .../mill.v1.StoreService/Health` example) — never the
// screen and never a CLI shell-out. `mill status`/`mill inspect` print
// human text only; there is no `--output json` to parse (confirmed
// against the real binary: it refuses the flag outright).
import http from "node:http";

// callMill POSTs a Connect-JSON request to method on mill.v1.StoreService,
// over the unix socket at socketPath, and returns the decoded response.
export function callMill<T>(socketPath: string, method: string, body: unknown): Promise<T> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: `/mill.v1.StoreService/${method}`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((res.statusCode ?? 0) >= 400) {
            reject(new Error(`callMill: ${method}: ${res.statusCode} ${text}`));
            return;
          }
          try {
            resolve(JSON.parse(text) as T);
          } catch (err) {
            reject(new Error(`callMill: ${method}: could not parse response ${text}: ${err}`));
          }
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

interface Run {
  id: string;
  workflowId: string;
  status: string;
}

interface RunSummary {
  run: Run;
}

interface ListRunsResponse {
  runs: RunSummary[];
}

// startRun polls mill's ListRuns until a run naming nodeRef appears in
// project, and returns its id. It does not itself start anything: the
// worker mill work spawns (global-setup.ts) is what claims the node the
// moment it is ready, and "starts" here means the act of filing the node
// that worker then claims (Deliverables: "startRun(nodeRef) starts mill
// work ... and returns the run id from Status"). Polling ListRuns rather
// than restarting a worker per call is what keeps this within the
// acceptance criterion's 10s bound against an already-warm worker.
//
// statuses is forwarded to ListRuns as-is; omitting it (every caller but
// step-page.spec.ts's still-open-attempt scenarios) keeps the default this
// function has always had — ListRuns's own empty-statuses default of
// done/failed/abandoned, ordered by ended_at, so the call only resolves
// once the run is fully finished. A caller that needs to land on a run
// while a step is still executing must pass the live statuses (e.g.
// ["RUN_STATUS_RUNNING"]) explicitly: there is no way to observe a run
// mid-attempt through the terminal-only default.
// NoRunError is what startRun throws when its timeout elapses with no run
// for the node: the one failure a caller can read as "this node never got
// a run", as distinct from mill being unreachable or answering an error.
export class NoRunError extends Error {
  override name = "NoRunError";
}

export async function startRun(
  millSocket: string,
  project: string,
  nodeRef: string,
  timeoutMs = 10000,
  statuses?: string[],
): Promise<string> {
  const start = Date.now();
  for (;;) {
    const res = await callMill<ListRunsResponse>(millSocket, "ListRuns", {
      project,
      nodeRef,
      ...(statuses ? { statuses } : {}),
    });
    // protojson omits a repeated field entirely when it is empty, rather
    // than emitting []; an in-flight ListRuns before the worker has
    // claimed anything looks like {} on the wire, not {"runs":[]}.
    const runs = res.runs ?? [];
    if (runs.length > 0) return runs[0].run.id;
    if (Date.now() - start > timeoutMs) {
      throw new NoRunError(`startRun: no run for ${nodeRef} in ${project} within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

interface StepRun {
  stepName: string;
  attempt: number;
  status: string;
}

interface StepRunDetail {
  stepRun: StepRun;
}

export interface InspectResponse {
  summary: { run: { status: string } };
  steps: StepRunDetail[];
}

const RUNNING = "STEP_RUN_STATUS_RUNNING";
const CLOSED = "STEP_RUN_STATUS_CLOSED";
const RUN_DONE = "RUN_STATUS_DONE";
const RUN_FAILED = "RUN_STATUS_FAILED";

// advanceTo polls mill's Inspect until step's latest attempt is running
// or closed, and returns. It never looks at the screen: this is the same
// polling global-setup.ts uses to wait for the whole scripted run to
// reach `done` before any spec runs.
export async function advanceTo(millSocket: string, runId: string, step: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const res = await callMill<InspectResponse>(millSocket, "Inspect", { id: runId });
    const latest = latestAttempt(res.steps ?? [], step);
    if (latest && (latest.status === RUNNING || latest.status === CLOSED)) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`advanceTo: ${step} on run ${runId} did not reach running/closed within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// waitForDone polls mill's Inspect until runId's run reaches a terminal
// status, and throws if that status is not done — global-setup.ts's own
// use of it is what makes every spec that runs afterward see a finished
// scripted run rather than a race (ADR-006).
export async function waitForDone(millSocket: string, runId: string, timeoutMs = 120000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const res = await callMill<InspectResponse>(millSocket, "Inspect", { id: runId });
    const status = res.summary.run.status;
    if (status === RUN_DONE) return;
    if (status === RUN_FAILED) {
      throw new Error(`waitForDone: run ${runId} ended in ${status}, not ${RUN_DONE}`);
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitForDone: run ${runId} did not reach ${RUN_DONE} within ${timeoutMs}ms (last: ${status})`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

// The statuses mill's Runner.Resumable picks from (internal/run/reclaim.go).
// Resumable narrows further: the run's worker_ref must be the worker's own,
// and its last step must have aborted or its lease be empty, so a `running`
// run whose worker still holds the lease is not reclaimed. This list is the
// superset, which is the safe side to err on: a run in none of these
// statuses is never reclaimed, whatever else is true of it.
export const RESUMABLE_RUN_STATUSES = ["RUN_STATUS_RUNNING", "RUN_STATUS_SELECTING", "RUN_STATUS_STOPPED"];

// Every RunStatus but UNSPECIFIED, for a ListRuns that must find a run in
// any state: ListRuns with no statuses returns terminal runs only.
export const ANY_RUN_STATUS = [
  ...RESUMABLE_RUN_STATUSES,
  "RUN_STATUS_WAITING",
  "RUN_STATUS_PARKED",
  "RUN_STATUS_DONE",
  "RUN_STATUS_FAILED",
  "RUN_STATUS_ABANDONED",
];

// waitForNotResumable polls mill's Inspect until runId's run is in a status
// outside RESUMABLE_RUN_STATUSES, and returns that status. Every worker the
// e2e suite spawns shares one worker_ref (account@host), so a spec that
// leaves its run resumable strands the next spec's `mill work` on it
// (steading-ai/console#40). It decides nothing about which ending is
// acceptable; the caller checks the status it returns, because what a
// later spec can live with (a failed run, for one, counts as "died" in the
// workflow funnel) depends on the suite, not on mill.
export async function waitForNotResumable(millSocket: string, runId: string, timeoutMs = 30000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const res = await callMill<InspectResponse>(millSocket, "Inspect", { id: runId });
    const status = res.summary.run.status;
    if (!RESUMABLE_RUN_STATUSES.includes(status)) return status;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitForNotResumable: run ${runId} was still resumable after ${timeoutMs}ms (last: ${status})`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

const RUN_ABANDONED = "RUN_STATUS_ABANDONED";

// waitForAbandoned polls ListRuns for nodeRef until the run mill restart
// abandoned shows up there. ABANDONED is terminal, so ListRuns's own doc
// ("empty statuses means every terminal state") is what makes the plain,
// unfiltered call below eventually surface it — the same rule waitForDone
// leans on for DONE. mill restart's own exit code is not usable as the
// signal: closing the pull request it names in its restart comment fails
// under a forge-less e2e setup and the CLI exits nonzero even once the
// abandon has already landed, so global-setup.ts calls this afterward
// regardless of that exit code.
export async function waitForAbandoned(
  millSocket: string,
  project: string,
  nodeRef: string,
  timeoutMs = 10000,
): Promise<{ runId: string; workflowId: string }> {
  const start = Date.now();
  for (;;) {
    const res = await callMill<ListRunsResponse>(millSocket, "ListRuns", { project, nodeRef });
    const run = (res.runs ?? [])[0]?.run;
    if (run?.status === RUN_ABANDONED) return { runId: run.id, workflowId: run.workflowId };
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitForAbandoned: ${nodeRef} did not reach ${RUN_ABANDONED} within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

function latestAttempt(steps: StepRunDetail[], step: string): StepRun | undefined {
  let latest: StepRun | undefined;
  for (const s of steps) {
    if (s.stepRun.stepName !== step) continue;
    if (!latest || s.stepRun.attempt > latest.attempt) latest = s.stepRun;
  }
  return latest;
}

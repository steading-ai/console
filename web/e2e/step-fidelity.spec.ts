// steading#11's AC4: "A 300 KB scripted tool result renders whole under an
// unfollowed read and with `truncated` under `follow`, expanding per
// step-page." `step-fidelity` is a dedicated fixture workflow this spec
// alone pushes and drives (not registered in global-setup.ts, so it cannot
// affect nodeRef/secondNodeRef or the regressed workflow other specs depend
// on), modeled on `scripted-logs` (web/e2e/testdata/workflows/scripted-logs/)
// but trimmed to this one scenario and sized to the criterion's own number
// rather than resizing scripted-logs's ~77 KB fixture, which step-page.spec.ts
// already owns.
//
// mill's followed-stream truncate() (internal/server/logs.go) clears every
// string and bytes field of a body once it passes its 64 KiB cut point —
// including ToolResult.call_id — so the oversized "big-result-1"/inspect.read
// result arrives on the live tail with no call_id to match its tool_call by,
// and folds.ts's toolResult case falls to its orphan-stderr branch instead of
// ToolRow's own (dead, at this pinned mill SHA) `resultRecord?.truncated`
// branch. That orphan row's ExpandButton does an unfollowed after+limit:1
// read, which returns the body whole (docs/activity.md: "unfollowed reads
// get bodies whole"; internal/server/logs.go:20-23), and the next fold pass
// reattaches it under its tool_call for real — exactly the flow
// step-page.spec.ts:395's smaller-scale test already proves.
import { execFile, execFileSync, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import type { State } from "./global-setup";
import { callMill, startRun } from "./lib/run";
import { spawnService, waitForSocket } from "./services";
import { fmtUsd } from "../src/domain/cost";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "step-fidelity");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

// createNode mirrors step-page.spec.ts's own local helper: a plain
// execFileSync("skift", ["create", ...]) against the shared skift serve, so
// this spec's fixture never competes with another spec's claim on a shared
// node.
async function createNode(title: string, body: string): Promise<string> {
  const args = ["create", title, "--body", body, "--socket", state.skiftSocket, "-p", state.project];
  const parse = (out: string) => (JSON.parse(out) as { nodes: { reference: string }[] }).nodes[0].reference;
  try {
    return parse(execFileSync("skift", args).toString());
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("not reachable")) throw err;
    spawnService(state.servicesDir, "skift", "skift", ["serve", "--socket", state.skiftSocket, "--database-url", state.skiftDatabaseURL]);
    await waitForSocket(state.skiftSocket, 15000);
    return parse(execFileSync("skift", args).toString());
  }
}

let pushed = false;
// pushWorkflowOnce pushes step-fidelity the first time any test in this file
// needs it; mill workflow push is a no-op to push the same content twice,
// but there is no need to pay even that cost more than once per run.
function pushWorkflowOnce(): void {
  if (pushed) return;
  execFileSync("mill", ["workflow", "push", FIXTURE_DIR, "--socket", state.millSocket, "--scope", "org"], {
    env: { ...process.env, MILL_ACCEPTANCE: "1" },
  });
  pushed = true;
}

function commonArgs(): string[] {
  return [
    "--socket",
    state.millSocket,
    "--skift-socket",
    state.skiftSocket,
    "--project",
    state.project,
    "--workflow",
    "step-fidelity",
    "--workflow-dir",
    FIXTURE_DIR,
    "--origin",
    join(state.servicesDir, "repo.git"),
    "--workspace",
    "local",
    "--workspace-dir",
    join(state.servicesDir, "workspaces"),
    "--log-dir",
    join(state.servicesDir, "logs"),
  ];
}

const execFileAsync = promisify(execFile);

// runInBackground drives nodeRef's node through step-fidelity without
// blocking: this fixture's implement turn needs to still be running, lease
// held, when recordImplementUsage below reads it back (see implement.yaml's
// header for why usage is recorded this way rather than carried on the turn
// itself). The returned promise settles once mill run exits, rejecting with
// its stderr on a nonzero code.
function runInBackground(nodeRef: string): Promise<void> {
  return execFileAsync("mill", ["run", nodeRef, ...commonArgs(), "--no-ask"], {
    env: { ...process.env, MILL_ACCEPTANCE: "1" },
  }).then(() => undefined);
}

interface InspectStepRun {
  id: string;
  stepName: string;
  attempt: number;
  status: string;
  leaseId?: string;
}
interface InspectModelTotal {
  model: string;
  usd?: number;
  priced?: boolean;
}
interface InspectStepDetail {
  stepRun: InspectStepRun;
  totals?: InspectModelTotal[];
}
interface InspectResponse {
  summary?: { totals?: InspectModelTotal[] };
  steps: InspectStepDetail[];
}

async function inspectRun(runId: string): Promise<InspectResponse> {
  return callMill<InspectResponse>(state.millSocket, "Inspect", { id: runId });
}

// sumUsdRaw mirrors domain/cost.ts's sumUsd over the raw connect-JSON shape
// Inspect answers with (InspectModelTotal, not the generated ModelTotals
// message), so a priced total read straight off the wire can be compared
// against what the UI renders without pulling proto-typed fixtures into an
// e2e spec.
function sumUsdRaw(totals: InspectModelTotal[]): number | undefined {
  const priced = totals.filter((t) => t.priced);
  if (priced.length === 0) return undefined;
  return priced.reduce((n, t) => n + (t.usd ?? 0), 0);
}

function findStepRun(res: InspectResponse, step: string): InspectStepDetail | undefined {
  let latest: InspectStepDetail | undefined;
  for (const s of res.steps ?? []) {
    if (s.stepRun.stepName !== step) continue;
    if (!latest || s.stepRun.attempt > latest.stepRun.attempt) latest = s;
  }
  return latest;
}

const STEP_RUN_RUNNING = "STEP_RUN_STATUS_RUNNING";

// pollRunningStepRun polls runId's Inspect until step's latest attempt is
// running and carries a lease, so recordImplementUsage has a lease id the
// run genuinely holds (mill's RecordUsage fences on it — a stale or empty
// lease id is rejected, never silently accepted).
async function pollRunningStepRun(runId: string, step: string, timeoutMs = 30000): Promise<InspectStepDetail> {
  const start = Date.now();
  for (;;) {
    const res = await inspectRun(runId);
    const found = findStepRun(res, step);
    if (found?.stepRun.status === STEP_RUN_RUNNING && found.stepRun.leaseId) return found;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`pollRunningStepRun: ${step} on run ${runId} did not reach a leased running attempt within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// recordImplementUsage posts the implement step's usage over the public
// RecordUsage RPC (mill.v1.StoreService/RecordUsage — proto/mill/v1/store.proto),
// using the lease Inspect just reported it holds. This is the same fencing
// a real harness adapter's turn.Wait() would go through
// (internal/run/finish.go's recordUsage): the scripted harness never calls
// it because it has no usage to report, so this spec calls it directly
// instead, from outside the run, while implement.yaml's `terminal.after: 3s`
// keeps the lease held long enough to do so.
async function recordImplementUsage(runId: string): Promise<void> {
  const step = await pollRunningStepRun(runId, "implement");
  await callMill(state.millSocket, "RecordUsage", {
    leaseId: step.stepRun.leaseId,
    stepRunId: step.stepRun.id,
    usage: [{ stepRunId: step.stepRun.id, model: "claude-opus-5", inputTokens: 100000, outputTokens: 20000 }],
  });
}

test.describe("a finished step-fidelity attempt", () => {
  let runHref: string;
  let stepHref: string;
  let implementTotals: InspectModelTotal[];
  let runTotals: InspectModelTotal[];

  test.beforeAll(async () => {
    pushWorkflowOnce();
    const nodeRef = await createNode(
      "step-fidelity: a 300 KB scripted tool result",
      "Driven to done in the foreground so AC4's truncated/expand scenario reads a settled backlog.",
    );
    const done = runInBackground(nodeRef);
    const runId = await startRun(state.millSocket, state.project, nodeRef, 10000, ["RUN_STATUS_RUNNING"]);
    await recordImplementUsage(runId);
    await done;
    const res = await inspectRun(runId);
    const step = findStepRun(res, "implement");
    if (!step) throw new Error(`finished step-fidelity fixture: no implement step run for ${runId}`);
    runHref = `/runs/${runId}`;
    stepHref = `/runs/${runId}/steps/${step.stepRun.id}`;
    implementTotals = step.totals ?? [];
    runTotals = res.summary?.totals ?? [];
  });

  test("a 300 KB tool result truncates on the live tail and renders whole once expanded", async ({ page }) => {
    await page.goto(`${state.baseURL}${stepHref}`);
    await expect(page.getByTestId("transcript")).toBeVisible();

    // Truncated under follow: the oversized result arrives on the initial
    // tail+follow open as an orphan stderr row (ToolRow's own
    // `resultRecord?.truncated` branch never fires — see the file header),
    // with its ExpandButton showing the cut record's own byte count.
    const orphanRow = page.locator("[data-seq]", { hasText: "orphan result for" });
    await expect(orphanRow).toBeVisible();
    const expandButton = orphanRow.getByRole("button", { name: /show full/ });
    await expect(expandButton).toBeVisible();

    // Whole under an unfollowed read, expanding per step-page: clicking
    // "show full" calls expand() (web/src/services/mill/logs.ts), an
    // after+limit:1 read with no follow, which returns the body whole.
    await expandButton.click();
    await expect(page.getByText("orphan result for")).toHaveCount(0);

    // The orphan row is gone and the real inspect.read tool call now shows
    // its full ~300 KB content, no truncation marker: the first and last of
    // its 3,452 filler lines are both visible, and its header shows the
    // whole content's byte count rather than "cut · N B".
    const toolRow = page.locator("[data-seq]", { hasText: "inspect.read" });
    await toolRow.getByRole("button", { name: /inspect\.read/ }).click();
    await expect(toolRow.getByText("line 00000")).toBeVisible();
    await expect(toolRow.getByText("line 03451")).toBeVisible();
    await expect(toolRow.getByText(/^\d+ b$/)).toBeVisible();
    await expect(toolRow.getByText(/^cut ·/)).toHaveCount(0);
  });

  // steading#17's AC1, the priced (non-dash) case: beforeAll records the
  // implement step's usage itself (recordImplementUsage), priced by
  // testdata/mill-config.yaml, so this run's totals are the one place in
  // the suite with a real, non-zero `usd`. The assertion reads that figure
  // back off Inspect and compares the UI's rendered text against `fmtUsd`
  // of it, not a hardcoded dollar string — proving the console shows what
  // mill reports, not a fabricated number.
  test("?unit=usd on the run header shows mill's own priced total, not a dash", async ({ page }) => {
    const want = fmtUsd(sumUsdRaw(runTotals));
    expect(want).not.toBe("—");

    await page.goto(`${state.baseURL}${runHref}?unit=usd`);
    // "dollars as mill reports them" is the cost stat's title once it has a
    // real priced total (RunHeader.tsx's costHint falls back to this string
    // only when useUnit().hint() returns undefined) — the same title
    // run-page.spec.ts's dash scenario locates the unpriced stat by.
    const cost = page.getByTitle("dollars as mill reports them").first();
    await expect(cost).toBeVisible();
    await expect(cost).toContainText(want);
  });

  test("the step page's cost tab shows mill's own priced per-model total, not a dash", async ({ page }) => {
    const opus = implementTotals.find((t) => t.model === "claude-opus-5");
    if (!opus) throw new Error("finished step-fidelity fixture: no claude-opus-5 totals row on the implement step");
    const want = fmtUsd(opus.usd);
    expect(want).not.toBe("—");

    await page.goto(`${state.baseURL}${stepHref}`);
    await page.getByRole("tab", { name: "cost" }).click();
    const row = page.locator("tbody tr").filter({ hasText: "claude-opus-5" });
    await expect(row.getByText(want, { exact: true })).toBeVisible();
  });
});

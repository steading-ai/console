// /runs/history's own acceptance scenarios, against real `mill serve`/
// `skift serve` (docs/adrs/006-real-services-under-every-test.md): a node
// restarted from a dying `review-plan` into a delivered generation 2 (AC1,
// AC2/Scenario 1, AC3), a window deep enough that "show more" is real
// pagination with no held cursor (AC4/Scenario 2), a live top-of-the-list
// update with no reload (AC5), and the fake fixture actually gone (AC6).
import { execFileSync, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { State } from "./global-setup";
import { callMill, waitForAbandoned } from "./lib/run";
import { restartSkift } from "./services";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");
// review-plan always revises here, so a run on it parks rather than lands
// on plan-approval — the same shape as global-setup.ts's own regressed
// fixture, but pushed under its own name (below) so this file's own
// review-plan death lands on a workflow version of its own, not a second
// run counted against global-setup's — workflows.spec.ts's own acceptance
// test (steading#20) asserts that funnel cell is exactly one death.
const REGRESSED_FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature-history-regressed");
const REGRESSED_WORKFLOW_NAME = "scripted-feature-history-regressed";
const PAGE = 25;

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;
const bareRepo = join(state.servicesDir, "repo.git");

// A day key (YYYY-MM-DD), computed the same way domain/history.ts's own
// dayOf does, but kept local rather than imported: no existing e2e spec
// resolves web/tsconfig.json's `@/*` alias, and this is the app's whole
// dependency on it.
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// sumTokens/fmtTokens mirror web/src/domain/cost.ts and domain/rounds.ts
// exactly, so AC2's total is checked against what the real code would
// render, not a value this spec invents.
interface ModelTotals {
  inputTokens?: string;
  outputTokens?: string;
}
const sumTokens = (totals: ModelTotals[]) => totals.reduce((n, t) => n + Number(t.inputTokens ?? 0) + Number(t.outputTokens ?? 0), 0);
const fmtTokens = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
};

interface RunFull {
  id: string;
  status: string;
}
interface RunSummaryFull {
  run: RunFull;
  totals?: ModelTotals[];
}
interface ListRunsFull {
  runs?: RunSummaryFull[];
}

const ENDED = ["RUN_STATUS_DONE", "RUN_STATUS_FAILED", "RUN_STATUS_ABANDONED"];

// ensureSkiftAlive mirrors runs-index.spec.ts's own helper: it brings skift
// back if no skift serve is running for the suite's socket. In a full run,
// run-page.spec.ts's "when dagger goes unreachable" block has replaced the
// original skift with one it leaves running for the specs after it; this
// matters when this file runs alone, or after a skift that died. (Before
// console#146, that replacement's output was piped to the worker that
// started it, and died with it after any failed test.) createNode below
// calls the skift CLI directly, with no retry of its own, so this has to be
// resolved before the first call.
function currentSkiftPid(): number {
  const out = execFileSync("pgrep", ["-f", `skift serve .*${state.skiftSocket}`]).toString().trim();
  const pids = out.split("\n").filter(Boolean).map(Number);
  if (pids.length !== 1) {
    throw new Error(`currentSkiftPid: expected exactly one skift serve process for ${state.skiftSocket}, found ${pids.length}`);
  }
  return pids[0];
}
async function ensureSkiftAlive(): Promise<void> {
  try {
    currentSkiftPid();
    return;
  } catch {
    // no matching process — fall through and restart it
  }
  await restartSkift(state.servicesDir, state.skiftSocket, state.skiftDatabaseURL);
}

// createNode mirrors runs-index.spec.ts's own helper: one fresh node per
// scenario, so no scenario in this file (or another spec file) reads
// another's fixture.
function createNode(title: string, body: string): string {
  const created = JSON.parse(
    execFileSync("skift", ["create", title, "--body", body, "--socket", state.skiftSocket, "-p", state.project]).toString(),
  ) as { nodes: { reference: string }[] };
  return created.nodes[0].reference;
}

function runArgs(nodeRef: string, workflowDir: string, workflowName = "scripted-feature"): string[] {
  return [
    "run",
    nodeRef,
    "--workflow",
    workflowName,
    "--workflow-dir",
    workflowDir,
    "--socket",
    state.millSocket,
    "--skift-socket",
    state.skiftSocket,
    "--project",
    state.project,
    "--origin",
    bareRepo,
    "--workspace",
    "local",
    "--workspace-dir",
    join(state.servicesDir, "workspaces"),
    "--log-dir",
    join(state.servicesDir, "logs"),
    "--no-ask",
  ];
}

function runBlocking(nodeRef: string, workflowDir: string, workflowName?: string): void {
  execFileSync("mill", runArgs(nodeRef, workflowDir, workflowName), { env: { ...process.env, MILL_ACCEPTANCE: "1" } });
}

// runAsync is runBlocking's non-blocking twin, for AC4's filler runs: many
// of these need to be in flight at once, which execFileSync cannot do.
function runAsync(nodeRef: string, workflowDir: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn("mill", runArgs(nodeRef, workflowDir), { env: { ...process.env, MILL_ACCEPTANCE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    proc.stdout?.on("data", (c) => (out += c.toString()));
    proc.stderr?.on("data", (c) => (out += c.toString()));
    proc.once("exit", (code) => (code === 0 ? resolvePromise() : reject(new Error(`mill run ${nodeRef} exited ${code}:\n${out}`))));
  });
}

function restartBlocking(nodeRef: string): void {
  try {
    execFileSync("mill", [
      "restart",
      nodeRef,
      "--socket",
      state.millSocket,
      "--skift-socket",
      state.skiftSocket,
      "--project",
      state.project,
      "--workspace",
      "local",
      "--workspace-dir",
      join(state.servicesDir, "workspaces"),
    ]);
  } catch {
    // waitForAbandoned is the real check (see lib/run.ts's own comment on
    // why a forge-less restart's exit code is not usable as the signal).
  }
}

interface ExplainResponse {
  reasons?: { blocked?: { blocker?: { reference?: string } } }[];
}

// clearParkGate resolves the skift gate park() files, which survives
// mill restart and otherwise leaves generation 2 unclaimable forever
// (docs/plans/2026-09-28-steading-16.md, this node's Step 6).
function clearParkGate(nodeRef: string): void {
  const explanation = JSON.parse(
    execFileSync("skift", ["explain", nodeRef, "--socket", state.skiftSocket, "-p", state.project]).toString(),
  ) as ExplainResponse;
  const blocker = explanation.reasons?.find((r) => r.blocked?.blocker?.reference)?.blocked?.blocker;
  if (!blocker?.reference) {
    throw new Error(`clearParkGate: no blocked reason names a blocker for ${nodeRef}: ${JSON.stringify(explanation)}`);
  }
  execFileSync("skift", [
    "complete",
    blocker.reference,
    "--result",
    "restarted; resolving the park gate for generation 2",
    "--socket",
    state.skiftSocket,
    "-p",
    state.project,
  ]);
}

async function endedCountInWindow(): Promise<number> {
  const res = await callMill<ListRunsFull>(state.millSocket, "ListRuns", {
    project: state.project,
    statuses: ENDED,
    endedAfter: new Date(Date.now() - 7 * 86_400_000).toISOString(),
    limit: 200,
  });
  return (res.runs ?? []).length;
}

test.describe.serial("the spine: review-plan dies, mill restart replaces it, generation 2 delivers", () => {
  let nodeRef: string;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    await ensureSkiftAlive();
    nodeRef = createNode("runs-history spine fixture", "Proves AC1-AC3 over a real restart; steading#16.");
    // Stored under its own name (see REGRESSED_FIXTURE_DIR's comment above) so
    // this run's review-plan death lands on a workflow version of its own,
    // not global-setup.ts's canonical regressed fixture's.
    execFileSync("mill", ["workflow", "push", REGRESSED_FIXTURE_DIR, "--socket", state.millSocket, "--scope", "org"], {
      env: { ...process.env, MILL_ACCEPTANCE: "1" },
    });
    // Parks at review-plan, 3/3 attempts — global-setup.ts:236-262's own
    // pattern for its regressed fixture.
    runBlocking(nodeRef, REGRESSED_FIXTURE_DIR, REGRESSED_WORKFLOW_NAME);
    restartBlocking(nodeRef);
  });

  test("AC1: generation 1 reads abandoned at review-plan, and the day strip counts it, before generation 2 exists", async ({ page }) => {
    await waitForAbandoned(state.millSocket, state.project, nodeRef, 10_000);
    clearParkGate(nodeRef);

    // validateSearch reads `status` as the RunStatus enum's own numeric
    // value (Number(s.status)), not its word — RunStatus.ABANDONED = 7
    // (gen/mill/v1/mill_pb.ts).
    await page.goto(`${state.baseURL}/runs/history?since=7&status=7`);
    const row = page.locator("tr", { hasText: nodeRef });
    // OutcomeLine's real ABANDONED branch: "abandoned at {step}", no
    // attempt count (that's the FAILED branch only).
    await expect(row).toContainText("abandoned at review-plan");

    const today = dayOf(Date.now());
    const column = page.locator(`[data-day="${today}"]`);
    const title = await column.getAttribute("title");
    expect(title).toBeTruthy();
    const abandoned = Number(title?.match(/(\d+) abandoned/)?.[1] ?? 0);
    expect(abandoned).toBeGreaterThanOrEqual(1);
  });

  test("AC2/Scenario 1 and AC3: generation 2 delivers, the node's chain and total read right, and ?day narrows and clears", async ({ page }) => {
    test.setTimeout(60_000);
    // Generation 2 does not park the way generation 1 did: no --tier
    // override, so plan-approval's own auto condition (tier <= feature)
    // passes on its own.
    runBlocking(nodeRef, FIXTURE_DIR);

    const listed = await callMill<ListRunsFull>(state.millSocket, "ListRuns", { project: state.project, nodeRef, statuses: ENDED });
    const summaries = listed.runs ?? [];
    expect(summaries).toHaveLength(2);
    const expectedTotal = fmtTokens(sumTokens(summaries.flatMap((s) => s.totals ?? [])));

    await page.goto(`${state.baseURL}/runs/history?since=7&group=node`);
    const row = page.locator("tr", { hasText: nodeRef });
    await expect(row).toContainText("delivered");

    const generations = row.locator("ol > li");
    await expect(generations).toHaveCount(2);
    // ByNode's generation-chain link only ever renders o.step, never
    // o.attempts, regardless of status — the plan's own grounding, read
    // directly against RunsHistory.tsx.
    await expect(generations.nth(0)).toContainText("g1");
    await expect(generations.nth(0)).toContainText("abandoned");
    await expect(generations.nth(0)).toContainText("at review-plan");
    await expect(generations.nth(1)).toContainText("g2");
    await expect(generations.nth(1)).toContainText("done");

    await expect(row.locator("td").last()).toHaveText(expectedTotal);

    // AC3: ?day keeps only today's rows, state in the URL.
    const today = dayOf(Date.now());
    await page.goto(`${state.baseURL}/runs/history?since=7&day=${today}`);
    await expect(page).toHaveURL(new RegExp(`day=${today}`));
    // "by day" grouping (the default here) rows by run, not by node — both
    // generations of this node ended today, so two rows carry its ref.
    await expect(page.locator("tr", { hasText: nodeRef }).first()).toBeVisible();
    await page.locator(`[data-day="${today}"]`).click();
    await expect(page).not.toHaveURL(/day=/);
  });
});

test.describe("AC4/Scenario 2: the strip counts the window, the list pages, and paging has no held cursor", () => {
  test("the strip totals the whole window while the list is capped at one page; show more grows the URL's limit; a fresh goto to that url reconstructs the same page", async ({ page }) => {
    test.setTimeout(300_000);

    // The plan explicitly allows reusing whatever the window already holds
    // (global-setup.ts's own two fixtures, the spine above, any other spec
    // file's own ended runs) rather than assuming a fixed filler count —
    // top up only however far short of one full page-plus-one it is.
    const have = await endedCountInWindow();
    const need = Math.max(0, PAGE + 1 - have);
    if (need > 0) {
      const fillers = Array.from({ length: need }, (_, i) => createNode(`runs-history AC4 filler ${i + 1}`, "Padding the 7-day window past one page; steading#16."));
      await Promise.all(fillers.map((ref) => runAsync(ref, FIXTURE_DIR)));
    }
    // The strip's own ListRuns call has no `project` filter (routes/runs.history.tsx),
    // so it counts every ended run in the window; PROJECT is the only project this
    // whole suite ever files against (global-setup.ts), so counting the window
    // scoped to it here reads the same total the strip renders.
    const windowTotal = await endedCountInWindow();
    expect(windowTotal).toBeGreaterThan(PAGE);

    await page.goto(`${state.baseURL}/runs/history?since=7`);
    // A run row always renders all 6 <td>s (some merely hidden by a
    // responsive class); a day-header row is a single <td colSpan={6}>, so
    // this selector counts run rows only, not the Fragment's day headers
    // (AC5's own comment: "tbody's first tr is today's day-header").
    const runRows = page.locator("tbody tr:has(td:nth-child(6))");

    // Scenario 2: the strip counts the whole window, not the page.
    await expect(page.getByText(/^\d+ runs$/)).toHaveText(`${windowTotal} runs`);
    // ...while the list itself is bounded to one page until "show more" is clicked.
    await expect(runRows).toHaveCount(PAGE);

    const showMore = page.getByRole("link", { name: `show ${PAGE} more` });
    await expect(showMore).toBeVisible({ timeout: 15_000 });
    await showMore.click();
    await expect(page).toHaveURL(/limit=\d+/);

    // expectedAfterMore is necessarily > PAGE: windowTotal > PAGE (asserted
    // above) and PAGE * 2 > PAGE, so their min is too — "show more" actually
    // appended rows.
    const expectedAfterMore = Math.min(windowTotal, PAGE * 2);
    await expect(runRows).toHaveCount(expectedAfterMore);

    const url = page.url();

    // A fresh goto, not a click: this is what proves the page is
    // reconstructed from the URL's own limit rather than a held cursor.
    await page.goto(url);
    await expect(runRows).toHaveCount(expectedAfterMore);
  });
});

test.describe("AC5: a newly ended run appears live, no reload", () => {
  test("the new row lands at the top of the window with no page.reload()", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/history`);
    const nodeRef = createNode("runs-history AC5 fixture", "Proves watch.ts's TERMINAL_OPS invalidation reaches endedRunsKey()'s live queries; steading#16.");
    runBlocking(nodeRef, FIXTURE_DIR);

    // tbody's first tr is today's day-header (ByDay's own Fragment), so
    // the first *run* row is the second tr — the one TERMINAL_OPS's
    // invalidation put there with no reload.
    await expect.poll(async () => (await page.locator("tbody tr").nth(1).innerText()).includes(nodeRef), { timeout: 15_000 }).toBe(true);
  });
});

test.describe("AC6: the fake history fixture is gone", () => {
  test("no reference to fake/history remains in web/src", () => {
    let matched = false;
    try {
      execFileSync("grep", ["-rn", "fake/history", "web/src"], { cwd: REPO_ROOT });
      matched = true;
    } catch (err) {
      // grep exits 1 for "no matches" — the expected outcome; anything
      // else (2+) is a real error worth re-throwing.
      if ((err as { status?: number }).status !== 1) throw err;
    }
    expect(matched).toBe(false);
  });
});

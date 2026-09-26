// The run page's own acceptance scenarios: a finished scripted run's
// rounds/grid/waterfall views, a second run advancing on screen with no
// reload, dagger going down and coming back, and every link this page
// renders resolving somewhere real. Reads go through the steading binary's
// own /mill proxy (internal/server/proxy.go), the same path a browser takes
// (docs/adrs/006) — never a raw socket, except where this spec spawns and
// owns a process of its own.
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { State } from "./global-setup";
import { startRun } from "./lib/run";
import { stopByPid } from "./services";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

// The scripted review turns (testdata/workflows/scripted-feature/scripts/review.yaml):
// review/1 revises with two blocking findings, review/2 approves. The
// findings themselves are asserted only once mill returns them (mill#78).

// firstRunId discovers the run global-setup.ts already drove to done:
// ListRuns through the binary's own proxy. Its result never changes across
// this file, so it's fetched once and cached.
let cachedFirstRunId: Promise<string> | undefined;
async function firstRunId(request: APIRequestContext): Promise<string> {
  cachedFirstRunId ??= (async () => {
    const res = await (
      await request.post(`${state.baseURL}/mill/mill.v1.StoreService/ListRuns`, {
        data: { project: state.project, nodeRef: state.nodeRef },
      })
    ).json();
    return res.runs[0].run.id;
  })();
  return cachedFirstRunId;
}

test.describe("the first scripted run's views", () => {
  test("rounds view shows round 3 caused by review/1's revise", async ({
    page,
    request,
  }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    // clean-tree/1 fails first (workflow.yaml: on_failure: revise commit),
    // reopening at commit/2 as round 2's cause; review/1's revise is round
    // 3's cause.
    const round3 = page.getByTestId("round-3");
    await expect(round3).toBeVisible();
    await expect(round3).toContainText("caused by review/1");
    // The verdict's findings are not asserted: mill records a revise as a
    // failed review step and persists no verdict evidence for it, so
    // Inspect carries neither the findings nor their count (mill#78). The
    // cause is on the wire; the findings render once mill serves them.

    // Round 1's superseded attempts (implement/simplify/commit/clean-tree's
    // first pass) render struck, per StepCard.tsx's line-through class.
    const round1 = page.getByTestId("round-1");
    await expect(round1.locator(".line-through")).not.toHaveCount(0);
  });

  test("grid view shows the revise row from review/1 back to implement", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}?view=grid`);

    await expect(page.getByTestId("view-grid")).toBeVisible();
    const revise = page.getByTestId("revise-3");
    await expect(revise).toBeVisible();
    await expect(revise).toContainText("revise implement ← review/1");
  });

  test("waterfall view shows one bar per attempt, including both review attempts", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}?view=waterfall`);

    const waterfall = page.getByTestId("view-waterfall");
    await expect(waterfall).toBeVisible();
    await expect(waterfall).toContainText("review#1");
    await expect(waterfall).toContainText("review#2");
  });
});

test.describe("every link this page renders", () => {
  test("resolves somewhere real; the gate chip is plain text, not a link", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    // No href with an empty trailing param, on the node-ref, step-card, or
    // gate-chip links this page renders.
    const hrefs = await page.locator("a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    for (const href of hrefs) {
      expect(href, `broken link: ${href}`).toBeTruthy();
      expect(href, `broken link: ${href}`).not.toMatch(/\/(nodes|steps|workers)\/?$/);
    }

    // The node ref navigates to its project/node page.
    const nodeLink = page.getByRole("link", { name: state.nodeRef });
    await expect(nodeLink).toBeVisible();
    await nodeLink.click();
    await expect(page).toHaveURL(/\/projects\/[^/]+\/nodes\/\d+/);
    await expect(page.getByText(/not found/i)).toHaveCount(0);
    await page.goBack();

    // The worker this run's own worker claimed it under navigates too.
    const workerLink = page.locator('a[href^="/workers/"]').first();
    if (await workerLink.count()) {
      await workerLink.click();
      await expect(page.getByText(/not found/i)).toHaveCount(0);
      await page.goBack();
    }

    // plan-approval's gate evidence is plain text: no nested <a>.
    const gateCard = page.locator('[data-testid^="step-card-"]', { hasText: "plan-approval" });
    await expect(gateCard.locator("a", { hasText: /gate|auto-approved/ })).toHaveCount(0);
  });

  test("holds at phone width too", async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    await expect(page.getByTestId("stepper-status")).toBeVisible();
    const round3 = page.getByTestId("round-3");
    await expect(round3).toContainText("caused by review/1");

    await page.goto(`${state.baseURL}/runs/${runId}?view=grid`);
    await expect(page.getByTestId("revise-3")).toBeVisible();

    await page.goto(`${state.baseURL}/runs/${runId}?view=waterfall`);
    await expect(page.getByTestId("view-waterfall")).toBeVisible();
  });
});

// runningStep reads the Stepper's own live-dot (Stepper.tsx's ring.running)
// and returns the step-pill-{name} testid it's inside, or null when no step
// is currently running.
async function runningStep(page: Page): Promise<string | null> {
  const dot = page.locator('[data-testid="stepper"] .live-dot').first();
  if (!(await dot.count())) return null;
  return dot.locator("xpath=ancestor::*[@data-testid][1]").getAttribute("data-testid");
}

test.describe("a run advances on screen", () => {
  let worker: ChildProcess | undefined;

  test.afterAll(async () => {
    if (worker?.pid) await stopByPid(worker.pid);
  });

  test("the run page updates as steps close, with no reload", async ({ page }) => {
    worker = spawn(
      "mill",
      [
        "work",
        "--config",
        "/dev/null",
        "--socket",
        state.millSocket,
        "--skift-socket",
        state.skiftSocket,
        "--project",
        state.project,
        "--workflow",
        "scripted-feature",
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
        "--concurrency",
        "1",
      ],
      { env: { ...process.env, MILL_ACCEPTANCE: "1" }, stdio: ["ignore", "pipe", "pipe"] },
    );

    const runId = await startRun(state.millSocket, state.project, state.secondNodeRef, 10000);
    await page.goto(`${state.baseURL}/runs/${runId}`);
    // A marker in this page's own JS context: still true after the poll
    // below only if nothing ever navigated/reloaded the page.
    await page.evaluate(() => {
      (window as unknown as { __noReload: boolean }).__noReload = true;
    });

    await expect.poll(() => runningStep(page), { timeout: 20000, intervals: [500] }).not.toBeNull();
    const initialStep = await runningStep(page);
    const initialCards = await page.locator('[data-testid^="step-card-"]').count();

    // The running pill moves off initialStep onto whatever step comes next.
    await expect
      .poll(
        async () => {
          const step = await runningStep(page);
          return step !== null && step !== initialStep;
        },
        { timeout: 60000, intervals: [500] },
      )
      .toBe(true);
    // The rounds view gained a card for the step now running.
    await expect
      .poll(() => page.locator('[data-testid^="step-card-"]').count(), { timeout: 5000 })
      .toBeGreaterThan(initialCards);

    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  });
});

test.describe.serial("when dagger goes unreachable", () => {
  let restarted: ChildProcess | undefined;

  test.afterAll(async () => {
    if (restarted?.pid) await stopByPid(restarted.pid);
  });

  // Scenario: One service down — mill's half of the page still renders
  // (the run's rounds) while dagger is unreachable, and the header degrades
  // rather than throwing.
  test("One service down: the run's rounds still render, the header degrades, then recovers once dagger is back", async ({
    page,
    request,
  }) => {
    const runId = await firstRunId(request);
    await stopByPid(state.skiftPid);

    await page.goto(`${state.baseURL}/runs/${runId}`);
    await expect(page.getByText(state.nodeRef)).toBeVisible();
    await expect(page.getByText("skift unreachable — node details unavailable")).toBeVisible();
    await expect(page.locator('a[href*="/tree/"]')).toHaveCount(0);
    await expect(page.getByTestId("round-3")).toBeVisible();
    await expect(page.getByTestId("round-3")).toContainText("caused by review/1");

    restarted = spawn(
      "skift",
      ["serve", "--socket", state.skiftSocket, "--database-url", state.skiftDatabaseURL],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    // Two of the page's own SKIFT_POLL_INTERVAL_MS (3s) ticks, plus room
    // for skift serve itself to bind and the page to refetch and re-render.
    await expect(page.getByText("skift unreachable — node details unavailable")).toHaveCount(0, { timeout: 15000 });
    await expect(page.locator('a[href*="/tree/"]')).toHaveCount(1);
  });
});

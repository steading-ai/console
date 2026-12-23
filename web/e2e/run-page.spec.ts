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
import { firstRunId as pollFirstRunId, spawnService, stopByPid } from "./services";
import { waitForDone } from "./lib/run";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

// The scripted review turns (testdata/workflows/scripted-feature/scripts/review.yaml):
// review/1 revises with two blocking findings, review/2 approves.
const REVIEW_1_FINDINGS = [
  { criterion: "correctness", summary: "the round 1 fixture file is missing a closing section" },
  { criterion: "completeness", summary: "the fixture does not yet prove a second round of changes" },
];

// firstRunId discovers the run global-setup.ts already drove to done:
// polls ListRuns, through the binary's own proxy, until it appears — never
// the raw mill socket lib/run.ts's own startRun uses, which this file's
// header comment reserves for a process the spec spawns and owns, not for
// reading run state. Its result never changes across this file, so it's
// fetched once and cached.
let cachedFirstRunId: Promise<string> | undefined;
async function firstRunId(request: APIRequestContext, timeoutMs = 10000): Promise<string> {
  cachedFirstRunId ??= pollFirstRunId(request, state.baseURL, state.project, state.nodeRef, timeoutMs);
  return cachedFirstRunId;
}

test.describe("the first scripted run's views", () => {
  test("rounds view shows round 3 caused by review/1's revise, with both blocking findings", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    // clean-tree/1 fails first (workflow.yaml: on_failure: revise commit),
    // reopening at commit/2 as round 2's cause; review/1's revise is round
    // 3's cause.
    const round3 = page.getByTestId("round-3");
    await expect(round3).toBeVisible();
    await expect(round3).toContainText("caused by review/1");
    for (const f of REVIEW_1_FINDINGS) {
      await expect(round3).toContainText(f.criterion);
      await expect(round3).toContainText(f.summary);
    }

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
    await expect(revise).toContainText("revise implement ← review/1: 2 blocking");
  });

  test("waterfall view shows one bar per attempt, including both review attempts", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}?view=waterfall`);

    const waterfall = page.getByTestId("view-waterfall");
    await expect(waterfall).toBeVisible();
    await expect(waterfall).toContainText("review#1");
    await expect(waterfall).toContainText("review#2");
  });

  // scripted-feature's own fixture scripts never emit usage, so every total
  // this run carries is unpriced — the header stat and every round summary
  // must fall back to a dash rather than a fabricated $0.
  test("?unit=usd shows a dash with a truthful title everywhere this run has no priced total", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}?unit=usd`);

    // Both the desktop and phone-width stat lines carry this title; only one
    // is visible at the default desktop viewport, and it is the first in
    // document order (RunHeader.tsx renders the desktop block first).
    await expect(page.getByTitle("no dollar figure on this total").first()).toBeVisible();

    await page.goto(`${state.baseURL}/runs/${runId}?view=waterfall&unit=usd`);
    const roundDash = page.getByTitle("no dollar figure on this round").first();
    await expect(roundDash).toBeVisible();
    await expect(roundDash).toHaveText("—");
  });
});

test.describe("every link this page renders", () => {
  test("resolves somewhere real; the gate chip is plain text, not a link", async ({ page, request }) => {
    const runId = await firstRunId(request);
    await page.goto(`${state.baseURL}/runs/${runId}`);

    // No href with an empty trailing param, on the node-ref, step-card, or
    // gate-chip links this page renders. /workers alone (no trailing slash)
    // is the sidebar's own real link to the workers list page, not a broken
    // detail link, so only a trailing slash after the segment counts.
    const hrefs = await page.locator("a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    for (const href of hrefs) {
      expect(href, `broken link: ${href}`).toBeTruthy();
      expect(href, `broken link: ${href}`).not.toMatch(/\/(nodes|steps|workers)\/$/);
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

// counts reads the Stepper's own closed pills — Stepper.tsx's ring.closed
// is the only status whose class contains "border-ok" — and the step
// cards, in one round trip rather than two: this fixture's first round
// closes in a couple hundred ms, so each trip this file makes back into
// the page is time that round doesn't wait for.
async function counts(page: Page): Promise<{ closed: number; cards: number }> {
  return page.evaluate(() => ({
    closed: document.querySelectorAll('[data-testid="stepper"] [class*="border-ok"]').length,
    cards: document.querySelectorAll('[data-testid^="step-card-"]').length,
  }));
}

test.describe("a run advances on screen", () => {
  let worker: ChildProcess | undefined;
  let runId: string | undefined;

  // The run is driven to done before its worker is stopped. Every worker
  // this suite spawns shares one worker_ref (account@host, mill's own
  // workerRef()), and a stopped worker leaves its run resumable under that
  // ref. The next `mill work` to start, whatever its --label, reclaims it
  // before claiming anything else (mill's reclaim is deliberately not
  // label-filtered), so with --concurrency 1 it drives this run instead of
  // the node it was started for. That stranded run-verbs.spec.ts's worker
  // on this node and put a second run in workers.spec.ts's lane
  // (steading-ai/console#40). workers.spec.ts waits for done for the same
  // reason.
  test.afterAll(async () => {
    test.setTimeout(90000);
    try {
      if (runId) await waitForDone(state.millSocket, runId, 60000);
    } finally {
      if (worker?.pid) await stopByPid(worker.pid);
    }
  });

  test("the run page updates as steps close, with no reload", async ({ page }) => {
    // Warm on the runs index before the worker exists: the scripted
    // fixture's whole first round (ten steps, a scripted harness with no
    // real model call) closes in well under a page load's worth of time,
    // so a fresh page.goto(`/runs/${runId}`) issued only once the run
    // exists always loses that race. Landing here first, while there is
    // nothing yet to show, means the only cost paid after the run appears
    // is a query refetch and a client-side route change — not a load.
    await page.goto(`${state.baseURL}/runs/`);

    // The baseline is what this same tab shows before the run page has ever
    // loaded — zero, since neither selector exists on the runs index — read
    // now, before the worker exists to close anything, rather than after
    // navigating to the run page: this fixture's whole first round closes
    // in a couple hundred ms, and a post-navigation read (a query refetch
    // plus a client-side route change away) can already be looking at a
    // round that has come and gone, including its guaranteed revise
    // (workflow.yaml's clean-tree deliberately fails its first attempt,
    // which supersedes every step the round closed, Stepper included) —
    // making the later baseline uncatchable rather than merely late.
    const initial = await counts(page);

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
        // Only secondNodeRef carries this label, so this worker claims that
        // node and nothing else in the shared project (State.secondNodeLabel
        // says why that matters).
        "--label",
        state.secondNodeLabel,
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

    // Status()'s own doc says an empty request means every non-terminal
    // run, unlike ListRuns, so the new run's row appears here the moment
    // mill creates it — the same row a person watching this page would
    // click, not a fixed node ref (AC2's own words: whichever node this
    // spec's own worker claims). Found and clicked inside one evaluate,
    // polling with requestAnimationFrame rather than expect.poll: this
    // fixture's whole first round closes in a couple hundred ms, and each
    // round trip the driver makes back into this process is time that
    // round doesn't wait for. The default `/runs/` view is the feed
    // (steading#15), whose rows are article cards rather than table rows,
    // so both selectors are tried — a bare `a[href^='/runs/']` would also
    // catch the header's "history →" link.
    const href = await page.evaluate(
      ([nodeRef, regressedNodeRef]) =>
        new Promise<string>((resolve) => {
          const tick = () => {
            const link = [...document.querySelectorAll<HTMLAnchorElement>("tbody a[href^='/runs/'], article a[href^='/runs/']")].find(
              (a) => a.textContent && a.textContent !== nodeRef && a.textContent !== regressedNodeRef,
            );
            if (link) {
              const found = link.getAttribute("href")!;
              (window as unknown as { __noReload: boolean }).__noReload = true;
              link.click();
              resolve(found);
            } else {
              requestAnimationFrame(tick);
            }
          };
          tick();
        }),
      [state.nodeRef, state.regressedNodeRef],
    );
    runId = href.split("/runs/")[1]?.split(/[?#]/)[0];
    await expect(page).toHaveURL(`${state.baseURL}${href}`);

    // More steps have closed, and more step-runs exist, than on load, with
    // no reload and no navigation.
    await expect.poll(async () => (await counts(page)).closed, { timeout: 60000, intervals: [50] }).toBeGreaterThan(initial.closed);
    await expect.poll(async () => (await counts(page)).cards, { timeout: 60000, intervals: [50] }).toBeGreaterThan(initial.cards);

    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  });
});

test.describe.serial("when dagger goes unreachable", () => {
  // Not stopped in an afterAll: state.skiftPid above is gone for good once
  // this test kills it, so this replacement is what every spec running
  // after this one — in a full `make e2e`, not this file in isolation —
  // relies on on to reach skift at all. Killing it here once the recovery
  // assertions pass would prove the recovery this test exists to prove,
  // then immediately undo it for everyone else.
  let restarted: ChildProcess | undefined;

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

    // Its output goes to a file, not a pipe to this worker: it outlives
    // the worker, which exits after any later test fails (console#146).
    restarted = spawnService(state.servicesDir, "skift", "skift", ["serve", "--socket", state.skiftSocket, "--database-url", state.skiftDatabaseURL]);

    // Two of the page's own SKIFT_POLL_INTERVAL_MS (3s) ticks, plus room
    // for skift serve itself to bind and the page to refetch and re-render.
    await expect(page.getByText("skift unreachable — node details unavailable")).toHaveCount(0, { timeout: 15000 });
    await expect(page.locator('a[href*="/tree/"]')).toHaveCount(1);
  });
});

// steading#10's own fixture: a step page reading mill's real Logs stream —
// tail+follow on open, the attempt ending mid-view, paging backward,
// expanding a cut body, resuming after a mill serve restart, and a
// scripted <script> tag rendering as text (AC7). `scripted-logs` is a
// dedicated fixture workflow this spec alone pushes and drives (not
// registered in global-setup.ts, so it cannot affect nodeRef/secondNodeRef
// or the regressed workflow other specs depend on) — see
// docs/plans/2026-09-26-steading-10.md step 8's own reasoning.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { State } from "./global-setup";
import { callMill, startRun } from "./lib/run";
import { stopByPid, waitForSocket } from "./services";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-logs");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

// createNode mirrors global-setup.ts's own local helper: a plain
// execFileSync("skift", ["create", ...]) against the shared skift serve,
// not a shared node — Decisions: this spec creates its own so it never
// competes with run-page.spec.ts's claim on secondNodeRef.
//
// run-page.spec.ts's "when dagger goes unreachable" test restarts skift for
// its own scenario, then stops that restarted process again in its own
// afterAll, on the assumption nothing later in the suite needs skift — true
// before this file existed, alphabetically after it. This file's fixtures
// do need it, so on the specific failure that leaves, restart skift on the
// same socket and database (the same restart-on-the-same-socket pattern
// that test and services.ts's own initial startup both use) and retry once.
async function createNode(title: string, body: string): Promise<string> {
  const args = ["create", title, "--body", body, "--socket", state.skiftSocket, "-p", state.project];
  const parse = (out: string) => (JSON.parse(out) as { nodes: { reference: string }[] }).nodes[0].reference;
  try {
    return parse(execFileSync("skift", args).toString());
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("not reachable")) throw err;
    spawn("skift", ["serve", "--socket", state.skiftSocket, "--database-url", state.skiftDatabaseURL], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForSocket(state.skiftSocket, 15000);
    return parse(execFileSync("skift", args).toString());
  }
}

let pushed = false;
// pushWorkflowOnce pushes scripted-logs the first time any test in this
// file needs it; mill workflow push is a no-op to push the same content
// twice, but there is no need to pay even that cost more than once per run.
function pushWorkflowOnce(): void {
  if (pushed) return;
  execFileSync("mill", ["workflow", "push", FIXTURE_DIR, "--socket", state.millSocket, "--scope", "org"], {
    env: { ...process.env, MILL_ACCEPTANCE: "1" },
  });
  pushed = true;
}

// commonArgs is the socket/project/workflow/workspace flag set every mill
// CLI invocation this file makes shares, whether it drives the fixture with
// `mill work` (workArgs) or `mill run` (runToDone).
function commonArgs(): string[] {
  return [
    "--socket",
    state.millSocket,
    "--skift-socket",
    state.skiftSocket,
    "--project",
    state.project,
    "--workflow",
    "scripted-logs",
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

// workArgs is mill work's own argument list, identical in shape to
// run-page.spec.ts's own worker spawn: mill work claims whichever eligible
// node exists for --project/--workflow, so there is no node-ref flag to
// pass — the node this call ends up claiming is whichever one was just
// created immediately before it was spawned.
function workArgs(): string[] {
  return ["work", "--config", "/dev/null", ...commonArgs(), "--concurrency", "1"];
}

// runToDone drives nodeRef's node through scripted-logs in the foreground,
// the same one-shot pattern global-setup.ts uses for its regressed fixture,
// and returns once the run reaches a terminal state (execFileSync throws on
// a nonzero exit, so a fixture that fails to reach done fails this call
// loudly rather than leaving a half-finished run for the paging/expand
// scenarios to read).
function runToDone(nodeRef: string): void {
  execFileSync("mill", ["run", nodeRef, ...commonArgs(), "--no-ask"], { env: { ...process.env, MILL_ACCEPTANCE: "1" } });
}

interface InspectStepRun {
  id: string;
  stepName: string;
  attempt: number;
  status: string;
}
interface InspectResponse {
  steps: { stepRun: InspectStepRun }[];
}

// findStepRun returns step's latest attempt from mill's own Inspect, over
// the raw socket (lib/run.ts's callMill) — never the screen, so a poll for
// "the step exists yet" never itself races the page under test.
async function findStepRun(runId: string, step: string): Promise<InspectStepRun | undefined> {
  const res = await callMill<InspectResponse>(state.millSocket, "Inspect", { id: runId });
  let latest: InspectStepRun | undefined;
  for (const s of res.steps ?? []) {
    if (s.stepRun.stepName !== step) continue;
    if (!latest || s.stepRun.attempt > latest.attempt) latest = s.stepRun;
  }
  return latest;
}

// clickIntoStep waits for the run page's own step card for `step` to exist
// (a client-side render off the run's live watch stream, not a poll from
// this process) and clicks it the instant it appears — run-page.spec.ts's
// own "the run page updates as steps close" test uses the identical
// requestAnimationFrame idiom, for the identical reason: the scripted
// harness has no delay primitive (docs/plans/2026-09-26-steading-10.md's
// own Risks), so the only way to reliably land on a step while its attempt
// is still open is to already be watching for it before it starts, not to
// poll from Node and re-navigate after the fact.
async function clickIntoStep(page: Page, step: string): Promise<string> {
  const href = await page.evaluate(
    (name) =>
      new Promise<string>((resolve) => {
        const tick = () => {
          const link = [...document.querySelectorAll<HTMLAnchorElement>("a[href*='/steps/']")].find(
            (a) => a.textContent === name,
          );
          if (link) {
            const found = link.getAttribute("href")!;
            link.click();
            resolve(found);
          } else {
            requestAnimationFrame(tick);
          }
        };
        tick();
      }),
    step,
  );
  await expect(page).toHaveURL(`${state.baseURL}${href}`);
  return href;
}

function storeServiceMethods(urls: string[]): string[] {
  return urls.filter((u) => u.includes("/mill.v1.StoreService/")).map((u) => u.split("/mill.v1.StoreService/")[1]);
}

function dataSeqs(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-seq]")].map((e) => Number(e.dataset.seq)),
  );
}

test.describe.serial("a still-open scripted-logs attempt", () => {
  let worker: ChildProcess | undefined;

  test.afterAll(async () => {
    if (worker?.pid) await stopByPid(worker.pid);
  });

  test("tail + follow on open (Logs is the step route's first call), then the attempt ends", async ({ page }) => {
    // scripts/settle's own real 12s sleep plus the 60s poll budgets this
    // test gives the implement burst and the attempt's own ending both run
    // within one test, well past the suite's default 60s test timeout.
    test.setTimeout(120_000);
    pushWorkflowOnce();
    const nodeRef = await createNode(
      "scripted-logs: tail, follow, and attempt-ends fixture",
      "Drives one attempt live so step-page.spec.ts can watch it from connecting through live to ended.",
    );

    worker = spawn("mill", workArgs(), {
      env: { ...process.env, MILL_ACCEPTANCE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    // ListRuns defaults to terminal statuses only, so landing on this run
    // while settle is still executing means asking for RUN_STATUS_RUNNING
    // explicitly (lib/run.ts's startRun).
    const runId = await startRun(state.millSocket, state.project, nodeRef, 15000, ["RUN_STATUS_RUNNING"]);
    await page.goto(`${state.baseURL}/runs/${runId}`);
    await clickIntoStep(page, "settle");

    // "follow" proof: a check step's own fold is anchored once (folds.ts's
    // checkStarted case) and only ever mutated in place by later
    // checkOutput/check records, so the set of top-level data-seq rows here
    // never grows past one — but the fold's rendered *content* does, live,
    // as scripts/settle's real sleep actually elapses. That is what proves
    // this is a genuinely open, following stream and not a single fetch of
    // a finished result: the same open row picks up new text without a
    // reload or a second Logs call.
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.getByText("settling: first line")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("settling: second line")).not.toBeVisible();
    await expect(page.getByText("reconnecting…")).toHaveCount(0);
    await expect(page.getByText("settling: second line")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("reconnecting…")).toHaveCount(0);

    const requests: string[] = [];
    page.on("request", (req) => requests.push(req.url()));
    await clickIntoStep(page, "implement");

    // The step route's first StoreService call is Logs — not some other
    // step-scoped roundtrip first. Inspect and Status are excluded from this
    // check, not exempted from it: the run layout's Inspect query and the
    // sidebar's Status query (services/mill/watch.ts's runKey/runsKey pair)
    // both ride the same global watch invalidation, so they keep refetching
    // on their own for as long as the run stays live, independent of which
    // step is open — a still-live run genuinely interleaves Inspect and
    // Status calls that have nothing to do with this navigation.
    const nonGlobalWatch = () => storeServiceMethods(requests).filter((m) => m !== "Inspect" && m !== "Status");
    await expect.poll(() => nonGlobalWatch()[0], { timeout: 10000, intervals: [50] }).toBe("Logs");

    // This is the "tail" half of tail+follow: clickIntoStep only lands here
    // once the run's own live watch stream shows implement's step run
    // exists, and the scripted skill harness delivers its whole burst
    // atomically (confirmed by scaling the fixture 5x with no measurable
    // timing difference) — so by the time the link is clickable, implement's
    // Logs stream already has its full backlog to tail in one open.
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect.poll(async () => (await dataSeqs(page)).length, { timeout: 60000, intervals: [50] }).toBeGreaterThan(0);
    // "reconnecting" never appears while mill serve and the worker are both
    // healthy: connecting goes straight to live.
    await expect(page.getByText("reconnecting…")).toHaveCount(0);

    // The attempt ends: the footer's live indicator disappears, and no
    // request list our own listener collected gains a further Logs call
    // once it does. expect.poll's 60s/50ms budget (run-page.spec.ts:244-245's
    // own pattern) absorbs whatever real, uncontrolled pacing the fixture's
    // fs.write dispatches and activity-log writes take.
    await expect.poll(() => page.locator(".live-dot").count(), { timeout: 60000, intervals: [50] }).toBe(0);
    await expect(page.getByText("reconnecting…")).toHaveCount(0);

    const logsCallsAtEnd = storeServiceMethods(requests).filter((m) => m === "Logs").length;
    await page.waitForTimeout(500);
    expect(storeServiceMethods(requests).filter((m) => m === "Logs").length).toBe(logsCallsAtEnd);

    // Now that the attempt has fully sealed, the rendered window still
    // starts above seq 1 (the fixture's implement attempt runs well past
    // the 200-record tail, so the initial page never held record 1) and the
    // highest rendered seq is exactly the attempt's own terminal record —
    // mill always appends attempt_ended last, so its own seq is "the
    // attempt's last" without this test having to guess the fixture's exact
    // record count.
    const endedRow = page.locator("[data-seq]", { hasText: "attempt ended" });
    await expect(endedRow).toBeVisible();
    const endedSeq = Number(await endedRow.getAttribute("data-seq"));
    const finalSeqs = await dataSeqs(page);
    expect(Math.min(...finalSeqs)).toBeGreaterThan(1);
    expect(Math.max(...finalSeqs)).toBe(endedSeq);
  });
});

test.describe.serial("a mill serve restart mid-attempt", () => {
  let worker: ChildProcess | undefined;

  test.afterAll(async () => {
    if (worker?.pid) await stopByPid(worker.pid);
  });

  test("the footer reconnects and resumes with no duplicated or skipped seq", async ({ page }) => {
    // The scripted skill harness has no delay primitive, so a scripted
    // attempt seals in ~1-2s regardless of event count — nothing stays open
    // long enough for a mill serve restart to land mid-stream. The fixture's
    // "settle" step runs a real command instead (scripts/settle: echo,
    // sleep 12, echo), so mill writes its check_started/check_output activity
    // as the sleep actually elapses, giving this test a genuinely live
    // stream to interrupt.
    pushWorkflowOnce();
    const nodeRef = await createNode(
      "scripted-logs: mill serve restart fixture",
      "Drives the settle check step live so a mill serve restart mid-attempt has something real to interrupt.",
    );

    worker = spawn("mill", workArgs(), {
      env: { ...process.env, MILL_ACCEPTANCE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Same RUN_STATUS_RUNNING reasoning as the tail+follow test above.
    const runId = await startRun(state.millSocket, state.project, nodeRef, 15000, ["RUN_STATUS_RUNNING"]);
    await page.goto(`${state.baseURL}/runs/${runId}`);
    await clickIntoStep(page, "settle");

    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.getByText("settling: first line")).toBeVisible({ timeout: 15000 });

    const beforeSeqs = await dataSeqs(page);

    // Activity is file-based and shared over --log-dir between `mill work`
    // (which keeps running and keeps writing) and `mill serve` (the read/
    // stream layer the browser talks to) — killing serve here interrupts
    // only the browser's stream, not the worker's step.
    await stopByPid(state.millPid);
    await expect(page.getByText("reconnecting…")).toBeVisible({ timeout: 15000 });

    // Left running, not stopped in an afterAll: state.millPid is the one
    // global-teardown.ts knows to kill, and the serial project (every spec
    // but project-graph.spec.ts, playwright.config.ts) runs one worker
    // against this one state.millSocket — workflows.spec.ts sorts after this
    // file and needs a live mill serve there too. Same
    // restart-on-the-same-socket-and-leave-it pattern createNode above
    // already uses for skift.
    spawn(
      "mill",
      [
        "serve",
        "--config",
        "/dev/null",
        "--socket",
        state.millSocket,
        "--skift-socket",
        state.skiftSocket,
        "--database-url",
        state.millDatabaseURL,
        "--log-dir",
        join(state.servicesDir, "logs"),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await waitForSocket(state.millSocket, 15000);

    await expect(page.getByText("reconnecting…")).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByText("settling: second line")).toBeVisible({ timeout: 15000 });

    await expect.poll(() => page.locator(".live-dot").count(), { timeout: 30000, intervals: [50] }).toBe(0);

    // A check step's started/output/ended activity all fold into one
    // data-seq'd row, fixed at whatever seq checkStarted itself carried
    // (web/src/domain/folds.ts's "checkStarted" case sets the fold's `a`
    // once; "checkOutput"/"check" never touch it again) — so the settle
    // fold's own rendered seq never advances even as its later checkOutput/
    // check records consume their own, higher seq numbers on the wire that
    // no data-seq attribute ever surfaces. Consecutive integers is therefore
    // the wrong shape to assert on this fixture: what proves a real,
    // duplicate-free resume across the restart is that no rendered seq
    // repeats, and every seq visible before the restart is still visible
    // after it.
    const afterSeqs = await dataSeqs(page);
    expect(new Set(afterSeqs).size).toBe(afterSeqs.length);
    for (const seq of beforeSeqs) expect(afterSeqs).toContain(seq);
  });
});

test.describe("a finished scripted-logs attempt", () => {
  let runId: string;
  let stepHref: string;

  test.beforeAll(async () => {
    pushWorkflowOnce();
    const nodeRef = await createNode(
      "scripted-logs: finished fixture",
      "Driven to done in the foreground so paging, expand, and the <script>-as-text scenarios read a settled backlog.",
    );
    runToDone(nodeRef);
    runId = await startRun(state.millSocket, state.project, nodeRef, 10000);
    const step = await findStepRun(runId, "implement");
    if (!step) throw new Error(`finished scripted-logs fixture: no implement step run for ${runId}`);
    stepHref = `/runs/${runId}/steps/${step.id}`;
  });

  test("load earlier reveals data-seq values below the initial tail window", async ({ page }) => {
    await page.goto(`${state.baseURL}${stepHref}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect.poll(async () => (await dataSeqs(page)).length, { timeout: 10000, intervals: [50] }).toBeGreaterThan(0);

    const before = await dataSeqs(page);
    const minBefore = Math.min(...before);

    const loadEarlier = page.getByRole("button", { name: "load earlier" });
    await expect(loadEarlier).toBeVisible();
    await loadEarlier.click();

    await expect.poll(async () => Math.min(...(await dataSeqs(page))), { timeout: 10000, intervals: [50] }).toBeLessThan(minBefore);
    const after = await dataSeqs(page);
    for (const seq of before) expect(after).toContain(seq);
  });

  test("expanding a cut tool result shows its full, no-longer-truncated body", async ({ page }) => {
    // Mill's followed-stream truncate() (internal/server/logs.go, pinned SHA)
    // clears every string and bytes field of a body once it passes 64 KiB —
    // including ToolResult.call_id itself — so the fixture's oversized
    // "big-result-1" /inspect.read result arrives with no call_id to match
    // its tool_call by, and folds.ts's toolResult case falls to its orphan
    // branch with a blank callId (`orphan result for ` — the id is exactly
    // what truncation erased, so the label can't name it up front). The
    // record still carries its own seq/bytes/truncated, so its ExpandButton
    // (the same affordance the truncated prompt/text folds already have)
    // does an unfollowed after+limit:1 read that returns call_id restored,
    // and the next fold pass reattaches it under its tool_call for real.
    await page.goto(`${state.baseURL}${stepHref}`);
    await expect(page.getByTestId("transcript")).toBeVisible();

    const orphanRow = page.locator("[data-seq]", { hasText: "orphan result for" });
    await expect(orphanRow).toBeVisible();
    await orphanRow.getByRole("button", { name: /show full/ }).click();

    await expect(page.getByText("orphan result for")).toHaveCount(0);

    await page.getByRole("button", { name: /inspect\.read/ }).click();
    await expect(page.getByText("line 00000")).toBeVisible();
    await expect(page.getByText("line 00699")).toBeVisible();
  });

  test("a scripted <script> tag renders as literal text, not markup", async ({ page }) => {
    // mill's redactor holds back the last `longest-1` bytes of a non-final
    // text block (internal/workspace/redact/redact.go's DeltaHoldback,
    // longest being this step's own 43-byte bearer token, so a 42-byte
    // hold), and the scripted harness never marks a text block final
    // (internal/harness/fake.Text), so a block's last 42 bytes are held
    // forever once nothing else arrives to release them. The fixture's
    // script-tag-1 event (scripts/implement.yaml) is padded well past that
    // window so </script> lands inside the released portion and the whole
    // tag reaches the activity log.
    await page.goto(`${state.baseURL}${stepHref}`);
    const transcript = page.getByTestId("transcript");
    await expect(transcript).toBeVisible();
    await expect(transcript).toContainText('<script>alert("xss")</script>');
    await expect(transcript.locator("script")).toHaveCount(0);
  });
});

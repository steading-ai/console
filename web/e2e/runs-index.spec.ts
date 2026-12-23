// The runs index's own acceptance scenarios: the moving sentence in both
// views, a run moving live from "moving" to "needs a person," three real
// gated runs grouped and counted correctly with each naming its own gate,
// the status/node filters and the step popover over that same data, and
// skift going unreachable and recovering — all against real `mill serve`/
// `skift serve` (docs/adrs/006-real-services-under-every-test.md). Reads
// go through the steading binary's own /mill and /skift proxies, the same
// path a browser takes, never a raw socket except where this spec spawns
// and owns a process of its own (mirroring run-page.spec.ts's own
// discipline: never `page.reload()`, never `waitForTimeout`).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { State } from "./global-setup";
import { restartSkift, spawnService, stopByPid } from "./services";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, "testdata", "workflows", "scripted-feature");

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;
const bareRepo = join(state.servicesDir, "repo.git");

const MOVING_SENTENCE = "step implement to produce artifact evidence";

// createNode mirrors global-setup.ts's own helper (not exported): one
// fresh node under the e2e project, so each scenario below gets a node no
// earlier test in this file, or another spec file, has already touched.
function createNode(title: string, body: string): string {
  const created = JSON.parse(
    execFileSync("skift", ["create", title, "--body", body, "--socket", state.skiftSocket, "-p", state.project]).toString(),
  ) as { nodes: { reference: string }[] };
  return created.nodes[0].reference;
}

function spawnWorker(): ChildProcess {
  return spawn(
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
      bareRepo,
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
}

// gatedRunArgs drives nodeRef past plan-approval without a person: `--tier
// large` (4) exceeds the gate's `auto: ... && tier <= feature` (3)
// threshold, so the run scripts through on its own and then genuinely
// waits at a filed gate — internal/cli/run.go's own comment says the
// process returns once that gate is filed and the lease released, so this
// is safe to await (spawn) or block on (execFileSync) without hanging.
function gatedRunArgs(nodeRef: string): string[] {
  return [
    "run",
    nodeRef,
    "--tier",
    "large",
    "--no-ask",
    "--workflow",
    "scripted-feature",
    "--workflow-dir",
    FIXTURE_DIR,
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
  ];
}

function spawnGatedRun(nodeRef: string): ChildProcess {
  return spawn("mill", gatedRunArgs(nodeRef), { env: { ...process.env, MILL_ACCEPTANCE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
}

function runGatedRunBlocking(nodeRef: string): void {
  execFileSync("mill", gatedRunArgs(nodeRef), { env: { ...process.env, MILL_ACCEPTANCE: "1" } });
}

async function sidebarRunsCount(page: Page): Promise<number> {
  const text = await page.locator('[data-testid="sidebar"] a[href="/runs"] span.mono').innerText();
  return Number(text);
}

// The chip agrees with the list it sits above, whatever that list holds —
// not a fixed count, since a run left over from an earlier test or a prior
// run of this file on a reused host is in the same pool.
async function expectChipMatchesShownCount(page: Page): Promise<void> {
  const chip = page.getByRole("link", { name: /needs a person/ });
  await expect
    .poll(async () => (await chip.innerText()) === `needs a person ${await page.locator("article").count()}`, { timeout: 15000 })
    .toBe(true);
}

// The skift status dot: the first row of the shell footer (Sidebar.tsx),
// whose second span carries text-bad/text-ok and nothing else.
function skiftDot(page: Page) {
  return page.locator('[data-testid="sidebar"] .mt-auto > div').first().locator("span").last();
}

// currentSkiftPid finds whatever process actually has state.skiftSocket
// open right now, rather than trusting state.skiftPid: run-page.spec.ts's
// own "when dagger goes unreachable" block (this file runs after it,
// alphabetically) already restarts skift under a new pid that global-setup
// never recorded, so the original pid is stale by the time this file runs.
function currentSkiftPid(): number {
  const out = execFileSync("pgrep", ["-f", `skift serve .*${state.skiftSocket}`]).toString().trim();
  const pids = out.split("\n").filter(Boolean).map(Number);
  if (pids.length !== 1) {
    throw new Error(`currentSkiftPid: expected exactly one skift serve process for ${state.skiftSocket}, found ${pids.length}`);
  }
  return pids[0];
}

// ensureSkiftAlive restarts skift if no skift serve is running for the
// suite's socket. In a full run, run-page.spec.ts's "when dagger goes
// unreachable" block has replaced the original skift with one it leaves
// running for the specs after it; this matters when this file runs alone,
// or after a skift that died. (Before console#146, that replacement's
// output was piped to the worker that started it, and died with it after
// any failed test.) createNode below calls the skift CLI directly, with no
// retry of its own, so this has to be resolved before beforeAll's first
// call.
async function ensureSkiftAlive(): Promise<void> {
  try {
    currentSkiftPid();
    return;
  } catch {
    // no matching process — fall through and restart it
  }
  await restartSkift(state.servicesDir, state.skiftSocket, state.skiftDatabaseURL);
}

// Three fresh nodes, each driven to gated WAITING before any test in this
// file runs — a shared fixture for Scenario 2 and everything that reads
// its data afterward (filters, the table view, the popover, the phone
// repeat, and AC5). A run left behind by an earlier test (this file's own
// AC1, a previous invocation on a reused host) can also be in the "needs a
// person" pool, so Scenario 2's chip assertions compare the chip against
// however many rows are actually on screen rather than against
// `gated.length`; they still confirm all three of this fixture's own rows
// are among them.
const gated: string[] = [];
test.beforeAll(async () => {
  await ensureSkiftAlive();
  for (let i = 0; i < 3; i++) {
    const nodeRef = createNode(`runs-index Scenario 2 fixture ${i + 1}`, "Proves grouping, the chip count, and per-row gate resolution over three real gated runs; steading#15.");
    gated.push(nodeRef);
    runGatedRunBlocking(nodeRef);
  }
});

test.describe("AC1: the moving sentence, in both views", () => {
  let worker: ChildProcess | undefined;
  test.afterAll(async () => {
    if (worker?.pid) await stopByPid(worker.pid);
  });

  test("a run under implement shows the identical sentence in the feed and the table", async ({ page }) => {
    const nodeRef = createNode("runs-index AC1 fixture", "Proves AC1's moving sentence in both views; steading#15.");

    // Warm on /runs before the worker exists, same reasoning as
    // run-page.spec.ts's "advances on screen" test: the fixture reaches
    // implement well within a page load's worth of time, so a goto issued
    // after the run exists risks losing the race even with the 8s pace.
    await page.goto(`${state.baseURL}/runs/`);
    worker = spawnWorker();

    const card = page.locator("article", { hasText: nodeRef });
    await expect(card).toContainText(MOVING_SENTENCE, { timeout: 30000 });

    await page.goto(`${state.baseURL}/runs/?show=table`);
    const row = page.locator("tr", { hasText: nodeRef });
    await expect(row).toContainText(MOVING_SENTENCE, { timeout: 5000 });
  });
});

test.describe("Scenario 2: 'needs a person' and its chip, against three real gated runs", () => {
  test("all three rows land under needs a person, chip count three, each naming its own gate", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/?need=person`);

    for (const nodeRef of gated) {
      const card = page.locator("article", { hasText: nodeRef });
      await expect(card).toContainText("a human to answer gate", { timeout: 15000 });
      // plan-approval's own ask title template is `Approve the plan for
      // {{.NodeRef}}?` — distinct per node, so each row names its own gate,
      // not one row's gate repeated three times.
      await expect(card).toContainText(`Approve the plan for ${nodeRef}?`, { timeout: 15000 });
    }

    await expectChipMatchesShownCount(page);
  });

  test("status filters to the three waiting rows; the node filter narrows to one", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/`);

    await page.getByLabel("status").selectOption({ label: "waiting" });
    for (const nodeRef of gated) {
      await expect(page.locator("article", { hasText: nodeRef })).toBeVisible();
    }

    // The project select never renders here: Filters.tsx only shows it
    // when more than one project.slug appears among the composed rows, and
    // this e2e project is the only one this environment ever creates
    // (same single-host limit shared.test.ts's own comment already
    // documents for the worker filter).
    await page.goto(`${state.baseURL}/runs/?node=${encodeURIComponent(gated[0])}`);
    await expect(page.locator("article", { hasText: gated[0] })).toBeVisible();
    await expect(page.locator("article", { hasText: gated[1] })).toHaveCount(0);
    await expect(page.locator("article", { hasText: gated[2] })).toHaveCount(0);
  });

  test("?show=table renders RunsTable, not RunsFeed, for the same rows", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/?need=person&show=table`);
    await expect(page.locator("table")).toBeVisible();
    for (const nodeRef of gated) {
      await expect(page.locator("tr", { hasText: nodeRef })).toBeVisible();
    }
    await expect(page.locator("article")).toHaveCount(0);
  });

  test("hovering a step strip segment opens StepPopover with real evidence, duration, and a link to the step", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/?need=person`);
    const card = page.locator("article", { hasText: gated[0] });
    const tooltip = page.getByRole("tooltip");
    // "plan" is a closed skill step every gated run passed through on its
    // way to plan-approval, so its latest attempt is a real link, not a
    // not-started placeholder cell. HoverCard opens after a short delay
    // (120ms); this page's own SKIFT_POLL_INTERVAL_MS refetch can land in
    // that window and, on a row whose gate just resolved, replace the
    // anchor before the timer fires, losing the hover with no mouse
    // movement to recover it — retry the hover itself, not just the wait.
    await expect(async () => {
      await card.locator('a[aria-label^="plan:"]').hover();
      await expect(tooltip).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 10000 });
    await expect(tooltip).toContainText("artifact"); // "closes on" — the step's real evidence kind, not a placeholder
    await expect(tooltip).toContainText("tokens in + out"); // the cost section, live-rendered from Inspect's own totals
    const openStep = tooltip.getByRole("link", { name: /open step/ });
    await expect(openStep).toBeVisible();
    const href = await openStep.getAttribute("href");
    expect(href).toMatch(/^\/runs\/.+\/steps\/.+/);
  });

  test("holds the needs-a-person grouping and chip count at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${state.baseURL}/runs/?need=person`);

    for (const nodeRef of gated) {
      await expect(page.locator("article", { hasText: nodeRef })).toContainText("a human to answer gate");
    }
    await expectChipMatchesShownCount(page);
  });

  // shared.tsx's NodeRef link must forward the current search params, so
  // ?unit=usd survives the two hops a person actually takes: index card to
  // run, then run to one of its steps. TanStack Router carries every search
  // key across the hop regardless of whether the target route validates it,
  // so `need=person` rides along too — these assertions only care that
  // `unit=usd` survived and the path shape is right, not that unowned keys
  // got dropped.
  test("?unit=usd survives index -> run -> step navigation through the NodeRef link", async ({ page }) => {
    await page.goto(`${state.baseURL}/runs/?need=person&unit=usd`);
    const card = page.locator("article", { hasText: gated[0] });
    await card.getByRole("link", { name: gated[0], exact: true }).click();
    await expect(page).toHaveURL(/\/runs\/[^/?]+\?.*unit=usd/);
    await expect(page.getByRole("radio", { name: "$", exact: true }).first()).toHaveAttribute("aria-checked", "true");

    // "plan" is a closed skill step every gated run passed through on its way
    // to plan-approval — the same step Scenario 2's hover test above already
    // relies on being a real attempt, not a not-started placeholder.
    await page.getByRole("link", { name: "plan", exact: true }).first().click();
    await expect(page).toHaveURL(/\/runs\/[^/?]+\/steps\/[^/?]+\?.*unit=usd/);
    await expect(page.getByRole("radio", { name: "$", exact: true }).first()).toHaveAttribute("aria-checked", "true");
  });
});

test.describe("Scenario 1: a run moves from 'moving' to 'needs a person' live", () => {
  let proc: ChildProcess | undefined;
  test.afterAll(async () => {
    if (proc?.pid) await stopByPid(proc.pid);
  });

  test("the row and the sidebar badge update with no reload, naming the resolved gate", async ({ page }) => {
    const nodeRef = createNode("runs-index Scenario 1 fixture", "Proves the live moving-to-needs-a-person transition; steading#15.");

    await page.goto(`${state.baseURL}/runs/`);
    // The route's own Status query and the sidebar's share one query key, so
    // waiting for the list to paint its first card also means the badge has
    // moved past its pre-resolution 0 — otherwise `before` can be read from
    // the badge before Status resolves (steading#48).
    await expect(page.locator("article").first()).toBeVisible();
    const before = await sidebarRunsCount(page);

    // plan-approval comes before implement, so this run is never on
    // implement; it proves the live transition itself, not AC1's sentence.
    proc = spawnGatedRun(nodeRef);

    // toolchain..review-plan runs unpaced, so the row may already be at the
    // gate on the first poll; this test only proves the live no-reload
    // transition to "needs a person" with a resolved gate, not an
    // intermediate "moving" state.
    const card = page.locator("article", { hasText: nodeRef });
    await expect(card).toContainText("a human to answer gate", { timeout: 60000 });
    // Two of SKIFT_POLL_INTERVAL_MS's own 3s ticks, plus room for the
    // ListNodes round trip itself: the gate's resolved reference and title
    // land asynchronously, after the row already reads "needs a person".
    await expect(card).toContainText(`Approve the plan for ${nodeRef}?`, { timeout: 15000 });
    await expect(card.locator('a[href*="/projects/"]')).toHaveCount(1);

    await expect.poll(() => sidebarRunsCount(page), { timeout: 5000 }).toBe(before + 1);
  });
});

test.describe.serial("AC5: skift goes unreachable and recovers", () => {
  let restarted: ChildProcess | undefined;
  test.afterAll(async () => {
    if (restarted?.pid) await stopByPid(restarted.pid);
  });

  test("a gated row falls back to the bare gate id while skift is down, and recovers once it's back, no reload", async ({ page }) => {
    await stopByPid(currentSkiftPid());

    await page.goto(`${state.baseURL}/runs/`);
    const card = page.locator("article", { hasText: gated[0] });
    await expect(card).toContainText("a human to answer gate");
    // explain()'s own fallback: gate unresolved, so the sentence names the
    // raw gate_node_id rather than the "project#N" reference GateAsk shows
    // once ListNodes can resolve it — no new UI, the existing fallback.
    await expect(card).not.toContainText(`Approve the plan for ${gated[0]}?`);
    await expect(card.locator('a[href*="/projects/"]')).toHaveCount(0);
    await expect(skiftDot(page)).toHaveClass(/text-bad/);

    restarted = spawnService(state.servicesDir, "skift", "skift", ["serve", "--socket", state.skiftSocket, "--database-url", state.skiftDatabaseURL]);

    await expect(card).toContainText(`Approve the plan for ${gated[0]}?`, { timeout: 15000 });
    await expect(skiftDot(page)).toHaveClass(/text-ok/, { timeout: 15000 });
  });
});

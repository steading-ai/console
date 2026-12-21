import { defineConfig } from "@playwright/test";

// How many workers project-graph.spec.ts runs on. Parallelism is opt-in:
// `make e2e` sets STEADING_E2E_GRAPH_WORKERS for the graph run only (see the
// Makefile), and without it every test runs on one worker, as before. It is
// the run's worker cap, so `--workers N` overrides it the usual way. A plain
// `playwright test` runs both projects at once, so with more than one worker
// a serial spec that stops skift could pull it out from under a graph test:
// run more than one only with `--project graph`.
const GRAPH_WORKERS = parseWorkers(process.env.STEADING_E2E_GRAPH_WORKERS);

// parseWorkers reads the variable: unset or blank is one worker, a plain
// positive whole number is that many, anything else is an error rather
// than a run that hangs on NaN workers.
function parseWorkers(raw: string | undefined): number {
  const v = raw?.trim() ?? "";
  if (v === "") return 1;
  if (!/^[1-9]\d*$/.test(v)) {
    throw new Error(`STEADING_E2E_GRAPH_WORKERS must be a positive whole number, not ${JSON.stringify(raw)}`);
  }
  return Number(v);
}

// A real browser against real services
// (docs/adrs/006-real-services-under-every-test.md), not cross-browser
// coverage. testMatch is narrowed to *.spec.ts so this never picks up
// e2e/lib/run.test.ts, which is a Vitest unit test (vite.config.ts narrows
// Vitest the other way, to *.test.ts, for the same reason).
//
// Two projects, by what a spec shares (console#139):
//   - graph: project-graph.spec.ts, most of the suite. It files every
//     project it reads and never stops or restarts the shared services, so
//     its tests are split across the run's workers. Playwright splits them
//     into one contiguous slice per worker, by test count in file order,
//     not as workers free up: a slow stretch of the file lands on one
//     worker. Each slice runs the beforeAll hooks it needs once.
//   - serial: every other spec. They share the seeded steading-e2e project,
//     count what is in it, and stop or restart skift and mill, so they run
//     one at a time.
// `make e2e` runs them as two invocations, graph then serial. Not through a
// project dependency: Playwright skips a dependent project whenever its
// dependency has any failure, which would hide every serial result behind
// one graph failure. Each project writes its own output directory, so the
// second run doesn't clear the first one's traces.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // The cap across both projects; serial caps itself at one below.
  workers: GRAPH_WORKERS,
  reporter: "list",
  // Real postgres, skift serve, mill serve, a scripted worker run and the
  // steading binary all start in globalSetup before the first test — slow
  // next to a typical Playwright suite, so the timeouts are generous.
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  timeout: 60000,
  expect: { timeout: 10000 },
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "graph",
      testMatch: "project-graph.spec.ts",
      fullyParallel: true,
      outputDir: "test-results/graph",
    },
    {
      name: "serial",
      testIgnore: "project-graph.spec.ts",
      workers: 1,
      outputDir: "test-results/serial",
    },
  ],
});

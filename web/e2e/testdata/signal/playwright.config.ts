import { defineConfig } from "@playwright/test";

// A real Playwright runner for services.test.ts's signal tests: global
// setup starts one run's services, the one test waits to be signaled, and
// global teardown undoes it the way e2e/global-teardown.ts does. The test
// file is *.signal.ts so the browser suite's own config (testMatch
// *.spec.ts) never picks it up.
export default defineConfig({
  testDir: ".",
  testMatch: "*.signal.ts",
  workers: 1,
  reporter: "list",
  globalSetup: "./setup.ts",
  globalTeardown: "./teardown.ts",
  timeout: 90000,
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Where the runs these tests start keep their service logs (services.ts's
// reap): a temp folder of their own, not web/test-results/service-logs,
// which holds a Playwright run's. The tests read it, and remove it.
process.env.STEADING_E2E_SERVICE_LOGS ??= mkdtempSync(join(tmpdir(), "steading-vitest-service-logs-"));

// The browser suite's own cleanup (e2e/services.test.ts), against real
// podman, skift and mill: `make e2e` runs it before Playwright. Each test
// starts one or two real runs, so the timeouts are Playwright-sized.
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/services.test.ts"],
    testTimeout: 120000,
    hookTimeout: 60000,
    env: { STEADING_E2E_SERVICE_LOGS: process.env.STEADING_E2E_SERVICE_LOGS },
  },
});

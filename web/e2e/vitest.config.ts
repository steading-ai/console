import { defineConfig } from "vitest/config";

// The browser suite's own cleanup (e2e/services.test.ts), against real
// podman, skift and mill: `make e2e` runs it before Playwright. Each test
// starts one or two real runs, so the timeouts are Playwright-sized.
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/services.test.ts"],
    testTimeout: 120000,
    hookTimeout: 60000,
  },
});

import { test } from "@playwright/test";

// Runs until the runner is signaled; WAITING tells services.test.ts the
// runner is mid-test.
test("waits to be signaled", async () => {
  console.log("WAITING");
  await new Promise((r) => setTimeout(r, 80000));
});

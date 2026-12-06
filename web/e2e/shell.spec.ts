// The shell's per-device view preferences (ADR-005): the nav sidebar's
// collapse survives a reload, through the shared usePref
// (web/src/components/ui/prefs.ts), and a preference stored in the format
// before it ("1"/"0") still reads.
import { expect, test } from "@playwright/test";
import type { State } from "./global-setup";

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;

test("the nav sidebar's collapse survives a reload", async ({ page }) => {
  await page.goto(state.baseURL);
  const sidebar = page.getByTestId("sidebar");
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(sidebar.getByRole("button", { name: "Expand sidebar" })).toBeVisible();

  await page.reload();
  await expect(sidebar.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("steading.sidebar"))).toBe("true");

  await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
  await page.reload();
  await expect(sidebar.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});

test('a collapse stored in the old "1" format still reads as collapsed', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("steading.sidebar", "1"));
  await page.goto(state.baseURL);
  await expect(page.getByTestId("sidebar").getByRole("button", { name: "Expand sidebar" })).toBeVisible();
});

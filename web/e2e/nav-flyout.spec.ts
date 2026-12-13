// The Projects nav item's flyout (console#61), against a real `skift serve`
// (docs/adrs/006-real-services-under-every-test.md): projects of its own
// are filed through skift's CLI, and the flyout must list every project
// skift holds, whichever spec filed it.
import { execFileSync } from "node:child_process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { State } from "./global-setup";

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;
const prefix = `nf${Date.now().toString(36)}`;
const alpha = `${prefix}-alpha`;
const beta = `${prefix}-beta`;

function skift(args: string[]): unknown {
  return JSON.parse(execFileSync("skift", [...args, "--socket", state.skiftSocket, "-o", "json"]).toString());
}

const ids: Record<string, string> = {};

test.beforeAll(() => {
  for (const [slug, title] of [
    [alpha, "Alpha, for the nav flyout"],
    [beta, "Beta, for the nav flyout"],
  ]) {
    skift(["project", "create", title, "--slug", slug]);
    // Two linked nodes: a node with no relationship is not drawn on the graph.
    const [a, b] = ["one", "two"].map(
      (w) => (skift(["create", `${slug} ${w}`, "--body", "for nav-flyout.spec.ts", "-p", slug, "--view", "summary"]) as { nodes: { id: string; reference: string }[] }).nodes[0],
    );
    skift(["link", a.reference, b.reference, "-p", slug]);
    ids[slug] = a.id;
  }
});

const allSlugs = () => (skift(["project", "list"]) as { projects: { slug: string }[] }).projects.map((p) => p.slug);

const sidebar = (page: Page): Locator => page.getByTestId("sidebar");
const projectsItem = (page: Page): Locator => sidebar(page).getByRole("link", { name: "Projects", exact: true });
const flyout = (page: Page): Locator => page.getByTestId("nav-flyout");
// A project's row: a link, or for the project open now a span.
const entry = (scope: Locator, slug: string): Locator => scope.locator("li").filter({ has: scope.page().locator(".mono").getByText(slug, { exact: true }) });
const card = (page: Page, id: string): Locator => page.getByTestId(`rf__node-${id}`);

async function visit(page: Page, slug: string): Promise<void> {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, ids[slug])).toBeVisible();
}

for (const collapsed of [false, true]) {
  test.describe(collapsed ? "with the sidebar collapsed" : "with the sidebar expanded", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((c) => localStorage.setItem("steading.sidebar", String(c)), collapsed);
    });

    test("Jump to another project", async ({ page }) => {
      await visit(page, alpha);
      await expect(sidebar(page).getByRole("button", { name: collapsed ? "Expand sidebar" : "Collapse sidebar" })).toBeVisible();

      // When the pointer rests on the Projects nav item: not at once, but
      // after a pause, a flyout lists the projects, beside the sidebar.
      await projectsItem(page).hover();
      const rested = Date.now();
      await page.waitForTimeout(120);
      await expect(flyout(page)).toHaveCount(0);
      await expect(flyout(page)).toBeVisible();
      expect(Date.now() - rested, "the flyout took too long to open").toBeLessThan(1000);
      const rail = (await sidebar(page).boundingBox())!;
      expect((await flyout(page).boundingBox())!.x).toBeGreaterThanOrEqual(rail.x + rail.width);
      const slugs = allSlugs();
      await expect(flyout(page).locator("li")).toHaveCount(slugs.length);
      for (const slug of slugs) await expect(entry(flyout(page), slug)).toHaveCount(1);

      // alpha, open now, is dimmed, marked current, and not a link.
      const here = entry(flyout(page), alpha).locator("[aria-current=page]");
      await expect(here).toHaveCount(1);
      await expect(here).toHaveCSS("opacity", "0.5");
      await expect(entry(flyout(page), alpha).getByRole("link")).toHaveCount(0);
      await here.click();
      await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));

      // When beta is clicked, the page is beta's project graph.
      await entry(flyout(page), beta).getByRole("link").click();
      await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
      await expect(card(page, ids[beta])).toBeVisible();
      await expect(flyout(page)).toHaveCount(0);
    });

    test("Projects still opens the index", async ({ page }) => {
      await visit(page, alpha);
      await projectsItem(page).click();
      await expect(page).toHaveURL(new RegExp(`/projects$`));
      await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    });
  });
}

test("the pointer can cross from the item into the flyout, and leaving closes it", async ({ page }) => {
  await visit(page, alpha);
  await projectsItem(page).hover();
  await expect(flyout(page)).toBeVisible();
  const link = entry(flyout(page), beta).getByRole("link");
  const to = (await link.boundingBox())!;
  await page.mouse.move(to.x + 10, to.y + to.height / 2, { steps: 8 });
  await page.waitForTimeout(400);
  await expect(flyout(page)).toBeVisible();
  await page.mouse.move(700, 500, { steps: 4 });
  await expect(flyout(page)).toHaveCount(0);
});

test("keyboard: ArrowRight opens, arrows and Tab move, Escape returns, Enter navigates", async ({ page }) => {
  await visit(page, alpha);
  // Tab to Projects, from the item before it.
  await sidebar(page).getByRole("link", { name: /^Inbox/ }).focus();
  await page.keyboard.press("Tab");
  await expect(projectsItem(page)).toBeFocused();
  // Focus alone opens nothing.
  await page.waitForTimeout(400);
  await expect(flyout(page)).toHaveCount(0);

  await page.keyboard.press("ArrowRight");
  await expect(flyout(page)).toBeVisible();
  await expect(projectsItem(page)).toHaveAttribute("aria-expanded", "true");
  const links = flyout(page).getByRole("link");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(links.last()).toBeFocused();
  await page.keyboard.press("Tab");
  // Tab past the last project leaves the flyout, closing it, for the next nav item.
  await expect(flyout(page)).toHaveCount(0);
  await expect(sidebar(page).getByRole("link", { name: /^Runs/ })).toBeFocused();

  // Shift+Tab back to Projects keeps it open; once more, to Inbox, closes it.
  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(projectsItem(page)).toBeFocused();
  await expect(flyout(page)).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(sidebar(page).getByRole("link", { name: /^Inbox/ })).toBeFocused();
  await expect(flyout(page)).toHaveCount(0);
  await expect(projectsItem(page)).toHaveAttribute("aria-expanded", "false");

  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(flyout(page)).toHaveCount(0);
  await expect(projectsItem(page)).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));

  await page.keyboard.press("ArrowRight");
  const target = entry(flyout(page), beta).getByRole("link");
  while (!(await target.evaluate((el) => el === document.activeElement))) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
  await expect(card(page, ids[beta])).toBeVisible();
});

test("a click outside closes a flyout the keyboard opened", async ({ page }) => {
  await visit(page, alpha);
  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(flyout(page)).toBeVisible();
  await page.getByText("blocking graph, from skift").click();
  await expect(flyout(page)).toHaveCount(0);
});

test("focus that moved on while the list loads stays where it went", async ({ page }) => {
  // The list answers late; the flyout opens on "Loading…".
  await page.route("**/ListProjects", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto(`${state.baseURL}/workers`);
  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(flyout(page)).toContainText("Loading");
  await page.keyboard.press("Tab");
  const runs = sidebar(page).getByRole("link", { name: /^Runs/ });
  await expect(runs).toBeFocused();
  await expect(flyout(page)).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(runs).toBeFocused();
  // The list has arrived and is at hand; a hover opens the flyout on it,
  // and the focus asked for by the earlier keyboard open is not taken now.
  await projectsItem(page).hover();
  await expect(flyout(page).getByRole("link").first()).toBeVisible();
  await page.waitForTimeout(200);
  await expect(runs).toBeFocused();
});

test("a press inside a keyboard-opened flyout keeps it open, wherever it lands", async ({ page }) => {
  await visit(page, alpha);
  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(flyout(page).getByRole("link").first()).toBeFocused();
  // The dimmed row and the header take no focus of their own.
  await entry(flyout(page), alpha).locator("[aria-current=page]").click();
  await expect(flyout(page)).toBeVisible();
  await flyout(page).getByText("Projects", { exact: true }).click();
  await expect(flyout(page)).toBeVisible();
  await entry(flyout(page), beta).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
});

for (const path of ["/projects", "/projects/", "/PROJECTS"]) test(`on ${path}, which lists every project, Projects offers no flyout`, async ({ page }) => {
  await page.goto(`${state.baseURL}${path}`);
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await expect(projectsItem(page)).not.toHaveAttribute("aria-expanded");
  await projectsItem(page).hover();
  await page.waitForTimeout(600);
  await expect(flyout(page)).toHaveCount(0);
  await projectsItem(page).focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(100);
  await expect(flyout(page)).toHaveCount(0);
});

test("an open still pending when the page changes is dropped", async ({ page }) => {
  await visit(page, alpha);
  await projectsItem(page).hover();
  // A new page while the pointer rests on Projects, before the pause ends.
  await page.evaluate(() => {
    history.pushState(null, "", "/runs");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL(/\/runs$/);
  await page.waitForTimeout(600);
  await expect(flyout(page)).toHaveCount(0);
});

test("a project opened in a new tab leaves the flyout open", async ({ page, context }) => {
  await visit(page, alpha);
  await projectsItem(page).hover();
  await expect(flyout(page)).toBeVisible();
  const opened = context.waitForEvent("page");
  await entry(flyout(page), beta).getByRole("link").click({ modifiers: ["ControlOrMeta"] });
  await (await opened).close();
  await expect(flyout(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));
});

test("a touch on Projects is not a hover, even with no lift after it", async ({ page }) => {
  await visit(page, alpha);
  // The enter a touch fires, without the leave that follows on lift.
  await projectsItem(page).dispatchEvent("pointerover", { pointerType: "touch", bubbles: true });
  await page.waitForTimeout(600);
  await expect(flyout(page)).toHaveCount(0);
  // The same enter from a mouse opens it, so the probe reaches the item.
  await projectsItem(page).dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
  await expect(flyout(page)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true });

  test("the chevron beside Projects lists the projects inline; a tap navigates and closes the sheet", async ({ page }) => {
    await visit(page, alpha);
    await page.getByTestId("open-nav").tap();
    await expect(sidebar(page)).toBeVisible();
    const chevron = sidebar(page).getByRole("button", { name: "Show projects" });
    await chevron.tap();
    await expect(sidebar(page).getByRole("button", { name: "Hide projects" })).toHaveAttribute("aria-expanded", "true");
    const list = sidebar(page).getByRole("group", { name: "Projects" });
    await expect(list.locator("li")).toHaveCount(allSlugs().length);
    await expect(entry(list, alpha).locator("[aria-current=page]")).toHaveCSS("opacity", "0.5");
    // Inline, inside the sheet: no flyout.
    await expect(flyout(page)).toHaveCount(0);
    const r = (await list.boundingBox())!;
    expect(r.x + r.width).toBeLessThanOrEqual((await sidebar(page).boundingBox())!.x + (await sidebar(page).boundingBox())!.width + 1);

    await entry(list, beta).getByRole("link").tap();
    await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
    await expect(card(page, ids[beta])).toBeVisible();
    await expect(sidebar(page)).toBeHidden();
  });

  test("Back with the sheet open closes it", async ({ page }) => {
    await visit(page, alpha);
    await page.getByTestId("open-nav").tap();
    await sidebar(page).getByRole("button", { name: "Show projects" }).tap();
    await entry(sidebar(page).getByRole("group", { name: "Projects" }), beta).getByRole("link").tap();
    await expect(card(page, ids[beta])).toBeVisible();
    await page.getByTestId("open-nav").tap();
    await expect(sidebar(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));
    await expect(sidebar(page)).toBeHidden();
  });

  test("Back that only undoes a focus closes the sheet", async ({ page }) => {
    await visit(page, alpha);
    await card(page, ids[alpha]).tap();
    await expect(page).toHaveURL(/[?&]focus=/);
    await page.getByTestId("open-nav").tap();
    await expect(sidebar(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));
    await expect(sidebar(page)).toBeHidden();
  });

  test("on /projects there is no chevron, and tapping Projects closes the sheet", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects`);
    await page.getByTestId("open-nav").tap();
    await expect(sidebar(page)).toBeVisible();
    await expect(sidebar(page).getByRole("button", { name: "Show projects" })).toHaveCount(0);
    await projectsItem(page).tap();
    await expect(sidebar(page)).toBeHidden();
    await expect(page).toHaveURL(/\/projects$/);
  });

  test("on a short screen the sheet scrolls to the last project", async ({ page }) => {
    for (let i = 0; i < 15; i++) skift(["project", "create", `Many ${i}`, "--slug", `${prefix}-many-${String(i).padStart(2, "0")}`]);
    await page.setViewportSize({ width: 393, height: 500 });
    await visit(page, alpha);
    await page.getByTestId("open-nav").tap();
    await sidebar(page).getByRole("button", { name: "Show projects" }).tap();
    const list = sidebar(page).getByRole("group", { name: "Projects" });
    await expect(list.locator("li")).toHaveCount(allSlugs().length);
    const last = list.getByRole("link").last();
    const href = (await last.getAttribute("href"))!;
    await last.scrollIntoViewIfNeeded();
    expect(await sidebar(page).locator("nav").evaluate((el) => el.scrollTop), "the nav did not scroll").toBeGreaterThan(0);
    const box = (await last.boundingBox())!;
    expect(box.y + box.height, "the last project is below the screen").toBeLessThanOrEqual(500);
    await last.tap();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(sidebar(page)).toBeHidden();
  });
});

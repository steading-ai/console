// The project switcher on a project page's header (console#100), against a
// real `skift serve` (docs/adrs/006-real-services-under-every-test.md):
// projects of its own are filed through skift's CLI, and the switcher must
// list every project skift holds, whichever spec filed it.
import { execFileSync } from "node:child_process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { State } from "./global-setup";
import { expectNoHorizontalOverflow } from "./lib/layout";

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;
// Three projects sharing a prefix no other spec's project starts with, so
// typing it narrows to exactly them.
const prefix = `sw${Date.now().toString(36)}`;
const alpha = `${prefix}-alpha`;
const beta = `${prefix}-beta`;
const bravo = `${prefix}-bravo`;
// A slug far wider than the switcher's list, which skift accepts.
const long = `${prefix}-long-${"x".repeat(50)}`;

interface Filed {
  id: string;
  reference: string;
}

function skift(args: string[]): unknown {
  return JSON.parse(execFileSync("skift", [...args, "--socket", state.skiftSocket, "-o", "json"]).toString());
}

function create(title: string, project: string): Filed {
  const n = (skift(["create", title, "--body", `${title}, for project-switcher.spec.ts`, "-p", project, "--view", "summary"]) as { nodes: Filed[] }).nodes[0];
  return { id: n.id, reference: n.reference };
}

const ids: Record<string, string[]> = {};

test.beforeAll(() => {
  for (const [slug, title] of [
    [alpha, "Alpha, the first"],
    [beta, "Beta, the second"],
    [bravo, "Bravo, the third"],
    [long, "Long, a slug too wide for its row"],
  ]) {
    skift(["project", "create", title, "--slug", slug]);
    const a = create(`${slug} one`, slug);
    const b = create(`${slug} two`, slug);
    skift(["link", a.reference, b.reference, "-p", slug]);
    ids[slug] = [a.id, b.id];
  }
  // A done node on alpha, so "show done" relayouts its graph.
  const done = create(`${alpha} done`, alpha);
  skift(["link", done.reference, create(`${alpha} after done`, alpha).reference, "-p", alpha]);
  skift(["complete", done.reference, "--result", "done, for project-switcher.spec.ts", "-p", alpha]);
});

// Every project slug skift lists now, as the switcher should.
const allSlugs = () => (skift(["project", "list"]) as { projects: { slug: string }[] }).projects.map((p) => p.slug);

// The project name: a button in the page's h1, named by the slug it shows.
const name = (page: Page): Locator => page.getByRole("heading", { level: 1 }).getByRole("button");
const box = (page: Page): Locator => page.getByRole("combobox", { name: "Switch project" });
const options = (page: Page): Locator => page.getByRole("listbox", { name: "Switch project" }).getByRole("option");
// Each option shows the slug (in .mono) and then the title.
const option = (page: Page, slug: string): Locator => options(page).filter({ has: page.locator(".mono").getByText(slug, { exact: true }) });
const shown = (page: Page) => options(page).locator(".mono").allTextContents();
const card = (page: Page, id: string): Locator => page.getByTestId(`rf__node-${id}`);

async function visit(page: Page, slug: string, query = ""): Promise<void> {
  await page.goto(`${state.baseURL}/projects/${slug}${query}`);
  await expect(card(page, ids[slug][0])).toBeVisible();
}

test("Switch project from the header", async ({ page }) => {
  await visit(page, alpha);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(alpha);

  // When the project name is clicked, a list of the projects opens, with alpha dimmed.
  await name(page).click();
  await expect(box(page)).toBeFocused();
  await expect(options(page)).toHaveCount(allSlugs().length);
  for (const slug of allSlugs()) await expect(option(page, slug)).toHaveCount(1);
  const here = option(page, alpha);
  await expect(here).toHaveAttribute("aria-current", "page");
  await expect(here).toHaveAttribute("aria-disabled", "true");
  await expect(here).toHaveCSS("opacity", "0.5");
  // Clicking the current project does nothing.
  await here.click({ force: true });
  await expect(page).toHaveURL(new RegExp(`/projects/${alpha}$`));
  await expect(box(page)).toBeVisible();

  // While open, the heading still reads as the project, not the typed text.
  await box(page).fill("typed");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(alpha);
  await box(page).fill("");

  // Typing narrows the list after each character.
  const typed = `${prefix}-b`;
  let before = await options(page).count();
  for (const ch of typed) {
    await box(page).pressSequentially(ch);
    const q = (await box(page).inputValue()).toLowerCase();
    const want = allSlugs().filter((s) => s.toLowerCase().includes(q));
    await expect(options(page)).toHaveCount(want.length);
    expect(want.length).toBeLessThanOrEqual(before);
    before = want.length;
  }
  expect((await shown(page)).sort()).toEqual([beta, bravo].sort());
  // Title text matches too.
  await box(page).fill("bravo, the THIRD");
  expect(await shown(page)).toEqual([bravo]);
  await box(page).fill("no project is called this");
  await expect(page.getByRole("listbox", { name: "Switch project" })).toHaveText("No project matches");

  // Selecting a result navigates straight to that project's graph.
  await box(page).fill(`${prefix}-be`);
  await option(page, beta).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
  await expect(card(page, ids[beta][0])).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(beta);
  await expect(box(page)).toHaveCount(0);
});

for (const [what, slug, viewport] of [
  ["on a desktop", alpha, undefined],
  ["on a narrow phone", alpha, { width: 320, height: 640 }],
  ["on a phone, with a long slug", long, { width: 393, height: 852 }],
] as const) test(`opening and closing the switcher moves nothing on the page, ${what}`, async ({ page }) => {
  if (viewport) await page.setViewportSize(viewport);
  await visit(page, slug);
  const scrolled = () => page.evaluate(() => [...document.querySelectorAll("*")].filter((el) => el.scrollLeft !== 0).length);
  expect(await scrolled()).toBe(0);
  const header = page.getByRole("heading", { level: 1 }).locator("xpath=ancestor::div[contains(@class,'border-b')][1]");
  const projects = page.getByRole("link", { name: "Projects", exact: true }).last();
  const before = { header: (await header.boundingBox())!, crumb: (await projects.boundingBox())!, canvas: (await page.locator(".react-flow").boundingBox())! };
  // Clicked where it shows, as a finger would: Playwright's own click
  // first scrolls the whole element into view, and a long name runs past
  // the screen's edge.
  const at = (await name(page).boundingBox())!;
  await page.mouse.click(at.x + 20, at.y + 10);
  await expect(box(page)).toBeFocused();
  const after = { header: (await header.boundingBox())!, crumb: (await projects.boundingBox())!, canvas: (await page.locator(".react-flow").boundingBox())! };
  expect(after.header.height, "the header changed height").toBeCloseTo(before.header.height, 1);
  expect(after.crumb.y, "the breadcrumb moved").toBeCloseTo(before.crumb.y, 1);
  expect(after.canvas.y, "the canvas moved").toBeCloseTo(before.canvas.y, 1);
  expect(after.crumb.x, "the breadcrumb moved sideways").toBeCloseTo(before.crumb.x, 1);
  // The input is one line tall and ends on the screen.
  const input = (await box(page).boundingBox())!;
  expect(input.height, "the input is more than one line tall").toBeLessThanOrEqual(28.5);
  expect(input.x + input.width, "the input runs off the screen").toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await scrolled(), "something scrolled sideways").toBe(0);
  await page.keyboard.press("Escape");
  await expect(name(page)).toBeFocused();
  expect(await scrolled(), "something stayed scrolled sideways").toBe(0);
  expect((await projects.boundingBox())!.x, "the breadcrumb stayed moved").toBeCloseTo(before.crumb.x, 1);
});

test("a long slug is cut short in its row, not spilling out of the list", async ({ page }) => {
  await visit(page, alpha);
  await name(page).click();
  await box(page).fill(long);
  await expect(options(page)).toHaveCount(1);
  await expectNoHorizontalOverflow(page.getByRole("listbox", { name: "Switch project" }), "the switcher's list");
  await expectNoHorizontalOverflow(options(page), "the long slug's row");
});

test("each keystroke highlights the first match again", async ({ page }) => {
  await visit(page, alpha);
  await name(page).click();
  await box(page).fill(`${prefix}-b`);
  const second = (await shown(page))[1];
  // Widening the query (Backspace) keeps the chosen option listed, so only
  // forgetting the choice brings the highlight back to the top.
  const topAfterWidening = async () => {
    await box(page).press("Backspace");
    await expect(option(page, second)).toHaveCount(1);
    const top = (await shown(page)).find((s) => s !== alpha)!;
    expect(top).not.toBe(second);
    await expect(option(page, top)).toHaveAttribute("aria-selected", "true");
    await expect(option(page, second)).toHaveAttribute("aria-selected", "false");
  };
  // Chosen with the arrows.
  await page.keyboard.press("ArrowDown");
  await expect(option(page, second)).toHaveAttribute("aria-selected", "true");
  await topAfterWidening();
  // Chosen by the pointer passing over the list.
  await box(page).fill(`${prefix}-b`);
  await option(page, second).hover();
  await expect(option(page, second)).toHaveAttribute("aria-selected", "true");
  await topAfterWidening();
});

test("the window losing focus leaves the switcher open with its text", async ({ page }) => {
  await visit(page, alpha);
  await name(page).click();
  await box(page).fill("bet");
  // What a switch to another app looks like from the page: the input
  // blurs while the document no longer has focus.
  await page.evaluate(() => {
    document.hasFocus = () => false;
    (document.activeElement as HTMLElement).blur();
  });
  await expect(box(page)).toHaveValue("bet");
  // Coming back, without the browser restoring focus to the input: the
  // switcher takes it back, so a click elsewhere still closes it.
  await page.evaluate(() => {
    delete (document as { hasFocus?: unknown }).hasFocus;
    window.dispatchEvent(new FocusEvent("focus"));
  });
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("bet");
  await page.getByText("blocking graph, from skift").click();
  await expect(box(page)).toHaveCount(0);
});

test("while open, the heading holds the name but the hidden button is out of reach", async ({ page }) => {
  await visit(page, alpha);
  await name(page).click();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveAccessibleName(alpha);
  await expect(heading.getByRole("button")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(name(page)).toBeFocused();
});

test("the project list is read once, then again only while the switcher is open", async ({ page }) => {
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("ListProjects")) reads++;
  });
  await visit(page, alpha);
  await expect.poll(() => reads).toBe(1);
  // A change on the project: the stream reports it and the graph refreshes.
  const added = create(`${alpha} added while closed`, alpha);
  skift(["link", added.reference, create(`${alpha} after added`, alpha).reference, "-p", alpha]);
  await expect(card(page, added.id)).toBeAttached({ timeout: 20000 });
  await page.waitForTimeout(500);
  expect(reads, "the closed switcher read the project list again").toBe(1);
  // Opening shows the list at once and refreshes it, the stream having
  // marked it stale.
  await name(page).click();
  await expect(option(page, beta)).toHaveCount(1);
  await expect.poll(() => reads).toBe(2);
});

test("on a short screen the list fits it, and only the list scrolls", async ({ page }) => {
  // More projects than the list shows at once.
  for (let i = 0; i < 20; i++) skift(["project", "create", `Many ${i}`, "--slug", `${prefix}-many-${String(i).padStart(2, "0")}`]);
  await page.setViewportSize({ width: 900, height: 260 });
  await visit(page, alpha);
  await name(page).click();
  await box(page).fill(`${prefix}-many`);
  await expect(options(page)).toHaveCount(20);
  const list = page.getByRole("listbox", { name: "Switch project" });
  expect((await list.boundingBox())!.y + (await list.boundingBox())!.height, "the list runs off the screen").toBeLessThanOrEqual(260);
  // ArrowUp wraps to the last option, at the bottom of the list.
  await page.keyboard.press("ArrowUp");
  const last = options(page).last();
  await expect(last).toHaveAttribute("aria-selected", "true");
  const lr = (await last.boundingBox())!;
  const ur = (await list.boundingBox())!;
  expect(lr.y + lr.height, "the last option is below the list's view").toBeLessThanOrEqual(ur.y + ur.height + 1);
  expect(lr.y + lr.height, "the last option is below the screen").toBeLessThanOrEqual(260);
  const scrolled = await page.evaluate(() =>
    [...document.querySelectorAll("*")].filter((el) => (el.scrollTop !== 0 || el.scrollLeft !== 0) && el.getAttribute("role") !== "listbox").map((el) => el.tagName),
  );
  expect(scrolled, "something besides the list scrolled").toEqual([]);
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // Shorter than the list's least height: it runs past the screen's
  // bottom, and still nothing but the list scrolls to show the last option.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 900, height: 110 });
  await name(page).click();
  await box(page).fill(`${prefix}-many`);
  await page.keyboard.press("ArrowUp");
  await expect(options(page).last()).toHaveAttribute("aria-selected", "true");
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll("*")].filter((el) => (el.scrollTop !== 0 || el.scrollLeft !== 0) && el.getAttribute("role") !== "listbox").map((el) => el.tagName),
    ),
    "something besides the list scrolled on a very short screen",
  ).toEqual([]);
});

test("keyboard only: Enter opens, type, ArrowDown, Enter navigates", async ({ page }) => {
  await visit(page, alpha);
  await name(page).focus();
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeFocused();
  // Escape closes it and returns focus to the name; Enter opens it again.
  await page.keyboard.type("x");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(name(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("");
  await page.keyboard.type(`${prefix}-b`);
  // The first match is highlighted; ArrowDown moves to the next.
  const order = await shown(page);
  expect(order.sort()).toEqual([beta, bravo].sort());
  const first = (await shown(page))[0];
  const second = (await shown(page))[1];
  await expect(option(page, first)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(option(page, second)).toHaveAttribute("aria-selected", "true");
  await expect(box(page)).toHaveAttribute("aria-activedescendant", (await option(page, second).getAttribute("id"))!);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${second}$`));
  await expect(card(page, ids[second][0])).toBeVisible();
  // Focus lands on the new project's name, not back at the top of the page.
  await expect(name(page)).toHaveText(second);
  await expect(name(page)).toBeFocused();
});

test("the current project is skipped by the arrow keys", async ({ page }) => {
  await visit(page, alpha);
  await name(page).click();
  await box(page).fill(`${prefix}-`);
  for (let i = 0; i < 4; i++) {
    await expect(option(page, alpha)).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("ArrowDown");
  }
});

test("Escape leaves the page as it was", async ({ page }) => {
  await visit(page, alpha, "?filter=1");
  await name(page).click();
  await box(page).fill("bet");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(name(page)).toHaveText(alpha);
  await expect(name(page)).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/projects/${alpha}\\?filter=`));
  // Escape was the switcher's: filter mode is still open.
  await expect(page.getByTestId("filter-panel")).toBeVisible();
  // A click outside closes it too, and leaves focus where the click put it.
  await name(page).click();
  await page.getByText("blocking graph, from skift").click();
  await expect(box(page)).toHaveCount(0);
  await expect(name(page)).not.toBeFocused();
});

test("switching drops the search params of the project left behind", async ({ page }) => {
  await visit(page, alpha, `?focus=1&up=1&closed=1&flat=1&filter=1&q=${prefix}`);
  await name(page).click();
  await box(page).fill(beta);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${beta}$`));
  await expect(card(page, ids[beta][1])).toBeVisible();
});

// From console#61's comment: switching projects without leaving the page
// keeps the canvas mounted, and a glide in flight on the old project is
// canceled, so the new project's first layout cuts in (console#73).
// The canvas stays mounted only when the new project's graph is already at
// hand (a project not yet loaded shows "Loading" in its place), so beta is
// visited first and alpha reached from it through the switcher.
test("switching mid-glide keeps the canvas and draws the new project at rest", async ({ page }) => {
  await visit(page, beta);
  await name(page).click();
  await box(page).fill(alpha);
  await box(page).press("Enter");
  await expect(card(page, ids[alpha][0])).toBeVisible();
  await page.waitForTimeout(500);
  await page.locator(".react-flow").evaluate((el) => ((el as unknown as { __kept: boolean }).__kept = true));

  // Every frame from here on: is any of beta's cards drawn, and if so, is
  // the canvas animating or any card away from its target?
  await page.evaluate((betaIds) => {
    const w = window as unknown as { __frames: { beta: boolean; animating: boolean; offTarget: number }[] };
    w.__frames = [];
    const t0 = performance.now();
    requestAnimationFrame(function tick() {
      const beta = betaIds.some((id) => document.querySelector(`[data-testid="rf__node-${id}"]`));
      const animating = !!document.querySelector(".graph-animating");
      const offTarget = [...document.querySelectorAll<HTMLElement>(".react-flow__node")].filter((el) => {
        const now = new DOMMatrix(getComputedStyle(el).transform);
        const target = new DOMMatrix(el.style.transform || "none");
        return Math.abs(now.m41 - target.m41) >= 0.5 || Math.abs(now.m42 - target.m42) >= 0.5;
      }).length;
      w.__frames.push({ beta, animating, offTarget });
      if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
    });
  }, ids[beta]);

  // The switcher is open on beta. Show done relayouts alpha with a glide
  // (clicked from script, so focus stays in the switcher); Enter jumps to
  // beta while the glide runs.
  await name(page).click();
  await box(page).fill(beta);
  await page.getByLabel("show done").evaluate((el) => (el as HTMLInputElement).click());
  await page.waitForFunction(() => !!document.querySelector(".graph-animating"), undefined, { polling: "raf", timeout: 20000 });
  await box(page).press("Enter");
  await expect(card(page, ids[beta][0])).toBeVisible();
  await page.waitForTimeout(2600);

  expect(await page.locator(".react-flow").evaluate((el) => (el as unknown as { __kept?: boolean }).__kept), "the canvas was remounted").toBe(true);
  const frames = await page.evaluate(() => (window as unknown as { __frames: { beta: boolean; animating: boolean; offTarget: number }[] }).__frames);
  const onBeta = frames.filter((f) => f.beta);
  expect(onBeta.length, "beta was never drawn while recording").toBeGreaterThan(0);
  expect(onBeta.filter((f) => f.animating || f.offTarget > 0), "beta's cards glided in").toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true });

  test("tap the name, tap a project, it navigates", async ({ page }) => {
    await visit(page, alpha);
    await name(page).tap();
    await expect(box(page)).toBeVisible();
    const list = page.getByRole("listbox", { name: "Switch project" });
    const r = (await list.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(393);
    await box(page).fill(`${prefix}-br`);
    await option(page, bravo).tap();
    await expect(page).toHaveURL(new RegExp(`/projects/${bravo}$`));
    await expect(card(page, ids[bravo][0])).toBeVisible();
  });
});

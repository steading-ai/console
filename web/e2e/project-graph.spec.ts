// The project graph's acceptance scenarios, against a real `skift serve`
// (docs/adrs/006-real-services-under-every-test.md): a project of its own
// is filed through skift's CLI, and every assertion reads what the page
// drew from it. No mill is involved.
//
//   epic ⊃ { b, c }
//   a ─► b ─► c          e stands alone
//   a ─► d ◄─ f(dropped)
// e is a gate (assignee_kind user), c is explicitly an agent's, the rest
// are unset (agent-eligible). Kinds: e is a bug, c a spike, d a chore, b
// explicitly a task, the rest filed with skift's default.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fromBinary } from "@bufbuild/protobuf";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { GetNodeRequestSchema, View, WatchEventsRequestSchema } from "../src/gen/skift/v1/service_pb";
import type { State } from "./global-setup";
import { stopProcess, waitForListenAddr } from "./services";
import { expectFullLineHeight, expectNoHorizontalOverflow, expectNoOverlap, expectNotClipped, expectWithin } from "./lib/layout";

const state = JSON.parse(process.env.STEADING_E2E_STATE ?? "{}") as State;
// Each Playwright worker loads this file and files its own projects
// (playwright.config.ts runs it on several), so the slug carries a random
// part: two workers loading it in the same millisecond must not collide.
const slug = `graph-e2e-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
// A second project for the routing scenarios, with edges that must leave
// and enter an epic box: epic E holds x, z and w; x blocks y, outside E,
// and y blocks z, so E comes after y and x's edge runs back across the
// box. h1 -> m1..m3 -> h3 with a skip edge h1 -> h3 adds an edge spanning
// a column of cards. Small shapes like these lay out clean even with naive
// edges (the crossings this guards against appeared at the scale of a real
// project, measured on musaic: 9 with epics, 0 after routing), so the
// scenarios assert the rule rather than reproduce the old failure.
const skipSlug = `${slug}-skip`;
// A third project for the layout sweep: text that is hard to lay out.
// A parent whose title has descenders holds a child with a title far too
// long for a card; another such title stands without a parent; one body
// carries long unbreakable code paths and a URL. A fan of ten makes the
// graph taller than wide, so the first fit is limited by height and the
// top row sits as close to the canvas's top edge as the fit allows.
//   parent ⊃ { inEpic }
//   inEpic ─► loose ─► code
//   fan ─► leaf 1..10
const layoutSlug = `${slug}-layout`;
const longTitle = (who: string) =>
  `${who}: a title long enough to need more than two lines on a card, so whatever the card does with the rest has to show that it cut something rather than slicing a line in half`;
const codeBody = [
  "The graph lives in `web/src/components/graph/GraphCanvas.tsx` and `web/src/routes/projects.$slug.index.tsx`.",
  "A longer one: `web/src/components/graph/some/deeply/nested/directory/LongComponentName.tsx`.",
  "A link: https://github.com/steading-ai/console/blob/prototype/project-graph/web/src/components/graph/layout.ts",
  "```",
  "TMPDIR=/tmp/sd PATH=\"$PWD/.e2e-bin:$PATH\" pnpm --dir web exec playwright test project-graph --reporter=list",
  "```",
].join("\n\n");

interface Filed {
  id: string;
  reference: string;
  number: number;
}

function skift(args: string[]): unknown {
  return JSON.parse(execFileSync("skift", [...args, "--socket", state.skiftSocket, "-o", "json"]).toString());
}

// The ids of every node filed with a child: the epics, drawn as boxes.
const parents = new Set<string>();

function create(title: string, parent?: Filed, project = slug): Filed {
  const args = ["create", title, "--body", `${title}, for project-graph.spec.ts`, "-p", project, "--view", "summary"];
  if (parent) {
    args.push("--parent", parent.reference);
    parents.add(parent.id);
  }
  const n = (skift(args) as { nodes: { id: string; reference: string; number: string }[] }).nodes[0];
  return { id: n.id, reference: n.reference, number: Number(n.number) };
}

const g = {} as Record<"epic" | "a" | "b" | "c" | "d" | "e" | "f", Filed>;
const lay = {} as Record<"parent" | "inEpic" | "loose" | "code", Filed>;

test.beforeAll(() => {
  skift(["project", "create", slug, "--slug", slug]);
  g.epic = create("the epic");
  g.a = create("node a");
  g.b = create("node b", g.epic);
  g.c = create("node c", g.epic);
  g.d = create("node d");
  g.e = create("node e, unconnected");
  g.f = create("node f, dropped");
  skift(["link", g.a.reference, g.b.reference, "-p", slug]);
  skift(["link", g.b.reference, g.c.reference, "-p", slug]);
  skift(["link", g.a.reference, g.d.reference, "-p", slug]);
  skift(["link", g.f.reference, g.d.reference, "-p", slug]);
  skift(["drop", g.f.reference, "--reason", "no_longer_relevant", "-p", slug]);
  skift(["comment", g.b.reference, "a note on b, for project-graph.spec.ts", "-p", slug]);
  skift(["update", g.b.reference, "--priority", "p1", "--label", "graph-ui", "-p", slug]);
  skift(["hold", g.d.reference, "--reason", "parked until the design settles", "-p", slug]);
  // A description too long for the hover popover's excerpt.
  const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of node e's long description.`).join("\n\n");
  skift(["update", g.e.reference, "--body", long, "-p", slug]);
  skift(["update", g.e.reference, "--assignee-kind", "user", "-p", slug]);
  skift(["update", g.c.reference, "--assignee-kind", "agent", "-p", slug]);
  skift(["update", g.e.reference, "--kind", "bug", "-p", slug]);
  skift(["update", g.c.reference, "--kind", "spike", "-p", slug]);
  skift(["update", g.d.reference, "--kind", "chore", "-p", slug]);
  skift(["update", g.b.reference, "--kind", "task", "-p", slug]);

  skift(["project", "create", skipSlug, "--slug", skipSlug]);
  const epicE = create("E", undefined, skipSlug);
  const [x, z, w] = ["x", "z", "w"].map((t) => create(t, epicE, skipSlug));
  const y = create("y", undefined, skipSlug);
  skift(["link", x.reference, y.reference, "-p", skipSlug]);
  skift(["link", y.reference, z.reference, "-p", skipSlug]);
  skift(["link", w.reference, z.reference, "-p", skipSlug]);
  const [h1, h3] = ["h1", "h3"].map((t) => create(t, undefined, skipSlug));
  for (const m of ["m1", "m2", "m3"].map((t) => create(t, undefined, skipSlug))) {
    skift(["link", h1.reference, m.reference, "-p", skipSlug]);
    skift(["link", m.reference, h3.reference, "-p", skipSlug]);
  }
  skift(["link", h1.reference, h3.reference, "-p", skipSlug]);

  skift(["project", "create", layoutSlug, "--slug", layoutSlug]);
  lay.parent = create("Gypsy jugs, quirky typography: a parent whose title has descenders", undefined, layoutSlug);
  // An epic that is itself a gate, for its box header's mark.
  skift(["update", lay.parent.reference, "--assignee-kind", "user", "-p", layoutSlug]);
  lay.inEpic = create(longTitle("Inside an epic"), lay.parent, layoutSlug);
  lay.loose = create(longTitle("No parent"), undefined, layoutSlug);
  // Kind icons on the hard text's cards, so the sweep checks them too: one
  // conventional kind and one skift doesn't name.
  skift(["update", lay.inEpic.reference, "--kind", "bug", "-p", layoutSlug]);
  skift(["update", lay.loose.reference, "--kind", "research", "-p", layoutSlug]);
  lay.code = create("a body with long unbreakable code", undefined, layoutSlug);
  skift(["update", lay.code.reference, "--body", codeBody, "-p", layoutSlug]);
  skift(["link", lay.inEpic.reference, lay.loose.reference, "-p", layoutSlug]);
  skift(["link", lay.loose.reference, lay.code.reference, "-p", layoutSlug]);
  const fan = create("fan", undefined, layoutSlug);
  for (let i = 1; i <= 10; i++) skift(["link", fan.reference, create(`leaf ${i}`, undefined, layoutSlug).reference, "-p", layoutSlug]);
});

// Labels are picked from a dropdown (console#127): opens its list, picks
// the label (or its exclude control), and closes the list with Escape.
async function pickLabel(page: Page, label: string, mode: "include" | "exclude" = "include"): Promise<void> {
  const input = page.getByTestId("filter-labels-input");
  await input.click();
  const option = page.getByTestId("filter-labels-list").locator(`[data-value="${label}"]`);
  await (mode === "include" ? option : option.getByTestId("filter-labels-exclude")).click();
  await input.press("Escape");
}

const card = (page: Page, n: Filed): Locator => page.getByTestId(`rf__node-${n.id}`);
const edge = (page: Page, from: Filed, to: Filed): Locator => page.getByTestId(`rf__edge-${from.id}>${to.id}`);
const edges = (page: Page): Locator => page.locator(".react-flow__edge");
const panel = (page: Page): Locator => page.getByTestId("graph-panel");
// Selects one of the focused node's panel tabs (console#108).
const openTab = (page: Page, tab: "body" | "result" | "children" | "dependency" | "comments") =>
  page.locator(`[role="tab"][data-tab="${tab}"]`).click();

async function within(inner: Locator, outer: Locator): Promise<boolean> {
  const [i, o] = await Promise.all([inner.boundingBox(), outer.boundingBox()]);
  if (!i || !o) return false;
  return i.x >= o.x && i.y >= o.y && i.x + i.width <= o.x + o.width && i.y + i.height <= o.y + o.height;
}

test("the projects page lists the project and leads to its graph", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects`);
  await page.getByRole("link").filter({ has: page.getByText(slug, { exact: true }) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}`));
  await expect(card(page, g.a)).toBeVisible();
});

test("the whole project draws connected open nodes and their edges, and nothing else", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  for (const n of [g.a, g.b, g.c, g.d]) await expect(card(page, n)).toBeVisible();
  await expect(edge(page, g.a, g.b)).toBeAttached();
  await expect(edge(page, g.b, g.c)).toBeAttached();
  await expect(edge(page, g.a, g.d)).toBeAttached();
  await expect(edges(page)).toHaveCount(3);
  // Unconnected and dropped nodes are hidden by default.
  await expect(card(page, g.e)).toHaveCount(0);
  await expect(card(page, g.f)).toHaveCount(0);
});

test("each card shows skift's own state, decoded from its enum", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.a)).toContainText("ready");
  await expect(card(page, g.c)).toContainText("blocked");
});

test("each card carries its state as an icon and an edge bar, not color alone", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?closed=1`);
  for (const [n, s] of [
    [g.a, "ready"],
    [g.c, "blocked"],
    [g.f, "dropped"],
  ] as const) {
    await expect(card(page, n).locator(`svg[data-state="${s}"]`)).toBeVisible();
    await expect(card(page, n).getByTestId("state-bar")).toHaveAttribute("data-state", s);
  }
});

test("the panel ranks what holds up the most open work", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  const first = panel(page).getByRole("button").filter({ hasText: "behind" }).first();
  await expect(first).toContainText(g.a.reference);
  await expect(first).toContainText("3 behind");
});

// Tailwind v4 dropped the pointer its preflight gave buttons (console#81).
test("clickable buttons show the pointing hand, and a disabled one doesn't", async ({ page }) => {
  const cursor = (l: Locator) => l.evaluate((el) => getComputedStyle(el).cursor);
  await page.goto(`${state.baseURL}/projects/${slug}`);
  const link = panel(page).getByRole("button").filter({ hasText: "behind" }).first();
  await expect(link).toBeVisible();
  expect(await cursor(link), "a side-panel node link").toBe("pointer");
  expect(await cursor(panel(page).getByTestId("section-toggle").first()), "a section toggle").toBe("pointer");
  expect(await cursor(page.getByTestId("filter-toggle")), "the filter toolbar button").toBe("pointer");

  await page.getByTestId("filter-toggle").click();
  const chip = page.getByTestId(/^filter-state-/).first();
  await expect(chip).toBeVisible();
  expect(await cursor(chip), "a filter chip").toBe("pointer");

  // The project page has no disabled button of its own (React Flow styles
  // its controls itself, and a disabled one passes the pointer through), so
  // put one on the page: the console's base styles leave it the arrow.
  await page.evaluate(() => {
    const b = document.createElement("button");
    b.disabled = true;
    b.dataset.testid = "disabled-probe";
    b.textContent = "disabled";
    document.querySelector("[data-testid=graph-panel]")!.append(b);
  });
  const disabled = page.getByTestId("disabled-probe");
  await expect(disabled).toBeDisabled();
  expect(await cursor(disabled), "a disabled button").toBe("default");
});

test("the filters bring back unconnected and closed nodes", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await page.getByLabel("show unconnected").check();
  await expect(page).toHaveURL(/isolated=/);
  await expect(card(page, g.e)).toBeVisible();

  await page.getByLabel("show done").check();
  await expect(card(page, g.f)).toContainText("dropped");
  await expect(edge(page, g.f, g.d)).toBeAttached();
});

test("an epic is drawn as a box around its children, until flattened", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  const box = card(page, g.epic);
  await expect(box).toBeVisible();
  await expect(box).toContainText("the epic");
  expect(await within(card(page, g.b), box)).toBe(true);
  expect(await within(card(page, g.c), box)).toBe(true);
  expect(await within(card(page, g.a), box)).toBe(false);

  await page.getByLabel("group by epic").uncheck();
  await expect(page).toHaveURL(/flat=/);
  // Flattened, the epic is a card of its own, no longer around its
  // children; it's drawn though it has no edges (console#93).
  await expect(page.locator(`.react-flow__node-card[data-id="${g.epic.id}"]`)).toBeVisible();
  await expect(page.locator(`.react-flow__node-box[data-id="${g.epic.id}"]`)).toHaveCount(0);
  await expect(card(page, g.b)).toBeVisible();
  expect(await within(card(page, g.b), card(page, g.epic))).toBe(false);
});

test("focusing a node shows its neighborhood and what finishing it unblocks", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await card(page, g.b).click();
  await expect(page).toHaveURL(new RegExp(`focus=${g.b.number}`));

  await openTab(page, "dependency");
  const waitsOn = panel(page).locator("section", { hasText: "Waits on" });
  await expect(waitsOn).toContainText(g.a.reference);
  const unblocks = panel(page).locator("section", { hasText: "Finishing it unblocks" });
  await expect(unblocks).toContainText(g.c.reference);
  // The epic as the graph shows a node of its own project (console#99).
  await expect(panel(page).getByRole("button", { name: `part of ${g.epic.reference} the epic` })).toBeVisible();
  // d is two hops from b only through a, upstream then down; it is not
  // b's neighborhood.
  await expect(card(page, g.d)).toHaveCount(0);

  await panel(page).getByRole("button", { name: /clear focus/ }).click();
  await expect(page).not.toHaveURL(/focus=/);
  await expect(card(page, g.d)).toBeVisible();
});

test("focusing a node reads that node in full, and no other", async ({ page }) => {
  // The skift transport is binary protobuf, so each GetNode's request is
  // decoded to read which view it asked for.
  const readInFull: string[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/skift.v1.GraphService/GetNode")) return;
    const body = request.postDataBuffer();
    if (!body) return;
    const req = fromBinary(GetNodeRequestSchema, new Uint8Array(body));
    if (req.view === View.FULL) readInFull.push(req.node);
  });

  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.a)).toBeVisible();
  expect(readInFull).toEqual([]);

  await card(page, g.b).click();
  await expect(panel(page).getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  await openTab(page, "comments");
  await expect(panel(page).getByTestId("node-comments")).toContainText("a note on b");
  expect(new Set(readInFull)).toEqual(new Set([g.b.reference]));
});

test("the panel shows a focused node's kind, priority, labels, body and comments", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}`);
  const tags = panel(page).getByTestId("node-tags");
  await expect(tags).toContainText("task");
  await expect(tags).toContainText("P1");
  // Priority leads the row, ahead of kind and labels.
  await expect(tags.locator(":scope > *").first()).toHaveText("P1");
  await expect(tags).toContainText("graph-ui");
  await expect(panel(page)).toContainText("created just now");
  await expect(panel(page).getByTestId("node-body")).toContainText("node b, for project-graph.spec.ts");
  await openTab(page, "comments");
  await expect(panel(page).getByTestId("node-comments")).toContainText("a note on b");
  // b is neither held nor done, so neither box is drawn, not even empty.
  await expect(panel(page).getByTestId("node-hold")).toHaveCount(0);
  await expect(panel(page).getByTestId("node-result")).toHaveCount(0);
});

test("the panel shows a held node's hold, with its reason", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.d.number}`);
  const hold = panel(page).getByTestId("node-hold");
  await expect(hold).toContainText("Held");
  await expect(hold).toContainText("parked until the design settles");
  await expect(card(page, g.d).locator('svg[data-state="held"]')).toBeVisible();
  // d has no comments, so its Comments tab says so (console#108).
  await openTab(page, "comments");
  await expect(panel(page).getByTestId("node-comments")).toHaveCount(0);
  await expect(panel(page).getByTestId("node-comments-empty")).toHaveText("No comments yet.");
});

test("hovering a card shows its summary after a pause, not on a quick pass", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  const popover = page.getByTestId("node-popover");
  const box = await card(page, g.b).boundingBox();
  if (!box) throw new Error("card b has no box");

  // A quick pass: in and out well inside the 300ms delay.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 200);
  await page.waitForTimeout(600);
  await expect(popover).toHaveCount(0);

  // Resting on it opens the summary.
  await card(page, g.b).hover();
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("node b");
  await expect(popover.getByTestId("node-tags")).toContainText("P1");
  await expect(popover.getByTestId("node-tags")).toContainText("graph-ui");
  await expect(popover).toContainText("node b, for project-graph.spec.ts");
});

test("the popover's Open focuses the node", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await card(page, g.b).hover();
  await page.getByTestId("node-popover-open").click();
  await expect(page).toHaveURL(new RegExp(`focus=${g.b.number}`));
  await expect(panel(page).getByTestId("node-detail")).toContainText("node b");
});

// The canvas's camera, read from React Flow's viewport transform.
async function camera(page: Page): Promise<{ x: number; y: number; zoom: number }> {
  return page.locator(".react-flow__viewport").evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return { x: m.e, y: m.f, zoom: m.a };
  });
}

// console#119: design-tool controls. A wheel without Ctrl is what a
// two-finger drag on a trackpad sends, and pans: the canvas moves against
// the wheel's delta, scaled by the canvas's panOnScrollSpeed (0.8, the
// user's pick over React Flow's default 0.5, which felt heavy, and 1), so
// moving it by (dx, dy) takes a wheel of (-dx, -dy) / 0.8.
const PAN_ON_SCROLL_SPEED = 0.8;
async function scrollPan(page: Page, at: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(-dx / PAN_ON_SCROLL_SPEED, -dy / PAN_ON_SCROLL_SPEED);
}

// A pinch arrives as a wheel with ctrlKey set; so does Ctrl+wheel. React
// Flow zooms by 2^(-deltaY × 0.002 × 10) for one on a Mac and by
// 2^(-deltaY × 0.002) elsewhere (the ×10 is Mac-only, from its user
// agent). `deltaY` here is in Mac terms and scaled up elsewhere, so a
// pinch zooms the same on CI's Linux as on a Mac: -20 is about ×1.32.
const PINCH_SCALE = (page: Page) => page.evaluate(() => (navigator.userAgent.includes("Mac") ? 1 : 10));
async function pinch(page: Page, at: { x: number; y: number }, deltaY: number): Promise<void> {
  const scale = await PINCH_SCALE(page);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, deltaY * scale);
  await page.keyboard.up("Control");
}

// Empty canvas below the drawn graph, clear of the zoom controls (bottom
// left) and the minimap (bottom right).
async function emptyCanvas(page: Page): Promise<{ x: number; y: number }> {
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  return { x: pane.x + pane.width / 2, y: pane.y + pane.height - 40 };
}

// React Flow ends a scroll pan or a pinch 150ms after its last wheel.
const gestureEnded = (page: Page) => page.waitForTimeout(400);

test.describe("design-tool canvas controls (console#119)", () => {
  test("a two-finger drag (a wheel without Ctrl) pans the canvas by its deltas and leaves the zoom alone", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    await scrollPan(page, await emptyCanvas(page), 120, -60);
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(before.x + 120, 0);
    const after = await camera(page);
    expect(after.y).toBeCloseTo(before.y - 60, 0);
    expect(after.zoom).toBe(before.zoom);
    // The page itself never scrolls under the canvas.
    expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
  });

  test("a wheel over a card pans too", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const box = (await card(page, g.a).boundingBox())!;
    await scrollPan(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0, 80);
    await expect.poll(async () => (await camera(page)).y).toBeCloseTo(before.y + 80, 0);
    expect((await camera(page)).zoom).toBe(before.zoom);
  });

  test("a pinch (a wheel with Ctrl) zooms about the pointer", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const box = (await card(page, g.a).boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await pinch(page, at, -20);
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom * 1.2);
    // About the pointer: the card under it stays under it.
    const after = (await card(page, g.a).boundingBox())!;
    expect(after.x + after.width / 2).toBeCloseTo(at.x, 0);
    expect(after.y + after.height / 2).toBeCloseTo(at.y, 0);
    // And a pinch the other way zooms out.
    const zoomed = (await camera(page)).zoom;
    await pinch(page, at, 20);
    await expect.poll(async () => (await camera(page)).zoom).toBeLessThan(zoomed);
  });

  test("dragging empty canvas with the left button doesn't move it, and the pane doesn't offer a grab", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const { x, y } = await emptyCanvas(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 120, y - 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await camera(page)).toEqual(before);
    expect(await page.locator(".react-flow__pane").evaluate((el) => getComputedStyle(el).cursor)).not.toBe("grab");
  });

  test("dragging with the middle button pans", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const { x, y } = await emptyCanvas(page);
    await page.mouse.move(x, y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(x + 120, y - 60, { steps: 8 });
    await page.mouse.up({ button: "middle" });
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(before.x + 120, 0);
    expect((await camera(page)).y).toBeCloseTo(before.y - 60, 0);
  });

  test("a scroll pan closes an open popover, and it stays closed", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await card(page, g.b).hover();
    const popover = page.getByTestId("node-popover");
    await expect(popover).toBeVisible();
    const before = await camera(page);
    // With the pointer still on the card: only the pan can close it, since
    // the pointer never leaves the card (a leave would close it anyway).
    await page.mouse.wheel(-3 / PAN_ON_SCROLL_SPEED, 0);
    await expect(popover).toHaveCount(0);
    expect(await camera(page)).not.toEqual(before);
    // The card moved 3px under a resting pointer: it doesn't reopen.
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
  });

  test("clicking a card still focuses it", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await card(page, g.a).click();
    await expect(page).toHaveURL(new RegExp(`focus=${g.a.number}`));
  });

  test("clicking an epic box still focuses the epic, and a wheel over the box pans", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const spot = await boxEmptySpot(page, g.epic);
    const before = await camera(page);
    await scrollPan(page, spot, 0, 40);
    await expect.poll(async () => (await camera(page)).y).toBeCloseTo(before.y + 40, 0);
    expect((await camera(page)).zoom).toBe(before.zoom);
    await gestureEnded(page);
    const moved = await boxEmptySpot(page, g.epic);
    await page.mouse.click(moved.x, moved.y);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${g.epic.number}(&|$)`));
  });

  test("a wheel over the minimap zooms (the user's choice)", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const map = (await page.locator(".react-flow__minimap svg").boundingBox())!;
    await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await camera(page)).zoom).not.toBe(before.zoom);
  });

  test("a pinch over the zoom buttons doesn't zoom the page", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    // Unprevented, a pinch zooms the whole page; the canvas keeps it.
    const prevented = await page.locator(".react-flow__controls-zoomin").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const e = new WheelEvent("wheel", { deltaY: -10, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(prevented).toBe(true);
  });

  test("the zoom buttons zoom and the minimap pans", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    await page.locator(".react-flow__controls-zoomin").click();
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom);
    await gestureEnded(page);
    const zoomed = await camera(page);
    const map = (await page.locator(".react-flow__minimap svg").boundingBox())!;
    await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width / 2 + 20, map.y + map.height / 2 + 10, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await camera(page)).x).not.toBe(zoomed.x);
  });

  test("a wheel over the side panel scrolls the panel and leaves the canvas alone", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.e.number}`);
    const aside = panel(page);
    await expect(aside).toContainText("Paragraph 12");
    await settled(page);
    const before = await camera(page);
    const box = (await aside.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => aside.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await gestureEnded(page);
    expect(await camera(page)).toEqual(before);
  });

  test("a wheel over a popover leaves the canvas alone", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await card(page, g.b).hover();
    const popover = page.getByTestId("node-popover");
    await expect(popover).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const box = (await popover.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
    await page.mouse.wheel(0, 120);
    await gestureEnded(page);
    expect(await camera(page)).toEqual(before);
  });

  test("a pinch over a card's or an epic box's popover doesn't zoom the page", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    const popover = page.getByTestId("node-popover");
    const pinchPrevented = () =>
      popover.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const e = new WheelEvent("wheel", { deltaY: -10, ctrlKey: true, clientX: r.x + 10, clientY: r.y + 10, bubbles: true, cancelable: true });
        el.dispatchEvent(e);
        return e.defaultPrevented;
      });
    await card(page, g.b).hover();
    await expect(popover).toBeVisible();
    expect(await pinchPrevented(), "over a card's popover").toBe(true);
    await page.mouse.move(0, 0);
    await expect(popover).toHaveCount(0);
    await card(page, g.epic).getByTestId("box-title").hover();
    await expect(popover).toBeVisible();
    expect(await pinchPrevented(), "over an epic box's popover").toBe(true);
  });

  // Audit H3 and M2: React Flow delays every move end by 150ms and lets a
  // later end replace an earlier one, so a camera move of the canvas's own
  // in a gesture's tail, or wheels over its panels, once left the camera
  // "moving" for good, and no popover opened again until the next gesture.
  // After each, pointing at a card opens its popover.
  async function popoverStillOpens(page: Page): Promise<void> {
    await page.waitForTimeout(500);
    await card(page, g.a).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
  }
  // The click 40ms after the gesture's last event, timed inside the page so
  // a slow runner can't stretch the gap past the gesture's 150ms tail.
  const ZOOM_IN = ".react-flow__controls-zoomin";

  test("a zoom-button click in a pinch's tail doesn't leave the canvas moving", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const scale = await PINCH_SCALE(page);
    const at = await emptyCanvas(page);
    await page.evaluate(
      ({ at, scale, ZOOM_IN }) =>
        new Promise<void>((done) => {
          document.elementFromPoint(at.x, at.y)!.dispatchEvent(new WheelEvent("wheel", { deltaY: -5 * scale, ctrlKey: true, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
          setTimeout(() => (document.querySelector<HTMLElement>(ZOOM_IN)!.click(), done()), 40);
        }),
      { at, scale, ZOOM_IN },
    );
    await popoverStillOpens(page);
  });

  test("a zoom-button click in a middle-button drag's tail doesn't leave the canvas moving", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const { x, y } = await emptyCanvas(page);
    await page.mouse.move(x, y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(x + 60, y - 30, { steps: 5 });
    await page.evaluate((ZOOM_IN) => {
      (window as unknown as { __clicked: Promise<void> }).__clicked = new Promise<void>((done) =>
        addEventListener("pointerup", () => setTimeout(() => (document.querySelector<HTMLElement>(ZOOM_IN)!.click(), done()), 40), { capture: true, once: true }),
      );
    }, ZOOM_IN);
    await page.mouse.up({ button: "middle" });
    await page.evaluate(() => (window as unknown as { __clicked: Promise<void> }).__clicked);
    await popoverStillOpens(page);
  });

  // Audit M4: a middle-button drag's end comes 150ms after release, so in
  // back-to-back drags it lands mid-drag; a popover the pointer asked for
  // between them must wait for the drag to end, not open and be left
  // behind as the card moves with the pointer.
  test("back-to-back middle-button drags open no popover mid-drag", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const popover = page.getByTestId("node-popover");
    const { x, y } = await emptyCanvas(page);
    await page.mouse.move(x, y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(x + 20, y, { steps: 3 });
    await page.mouse.up({ button: "middle" });
    // Onto a card, and press again well within the first drag's 150ms tail.
    const box = (await card(page, g.a).boundingBox())!;
    const on = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(on.x, on.y);
    await page.mouse.down({ button: "middle" });
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(on.x + i * 5, on.y);
      await page.waitForTimeout(50);
    }
    await expect(popover, "a popover opened mid-drag").toHaveCount(0);
    await page.mouse.up({ button: "middle" });
    // After the drag, if it opens, it's at its card.
    await page.waitForTimeout(600);
    if (await popover.count()) await expectPlacedAt(page, g.a);
  });

  // Audit M3: a press whose release the page never hears (a context menu
  // on macOS can swallow it) must not keep the next pan "moving".
  test("a press with no release doesn't leave the next pan moving", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const at = await emptyCanvas(page);
    await page.evaluate((at) => {
      document.elementFromPoint(at.x, at.y)!.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", button: 2, buttons: 2, clientX: at.x, clientY: at.y, bubbles: true }));
    }, at);
    await scrollPan(page, at, 0, 40);
    await popoverStillOpens(page);
  });

  test("a pan whose tail runs over the minimap doesn't leave the canvas moving", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const at = await emptyCanvas(page);
    const map = (await page.locator(".react-flow__minimap svg").boundingBox())!;
    const onMap = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
    // 300ms of pan on the canvas, then 300ms of wheel over the minimap.
    await page.evaluate(
      ({ at, onMap }) =>
        new Promise<void>((done) => {
          const t0 = performance.now();
          const tick = () => {
            const t = performance.now() - t0;
            const p = t < 300 ? at : onMap;
            document.elementFromPoint(p.x, p.y)!.dispatchEvent(new WheelEvent("wheel", { deltaY: 0.5, clientX: p.x, clientY: p.y, bubbles: true, cancelable: true }));
            if (t < 600) setTimeout(tick, 16);
            else done();
          };
          tick();
        }),
      { at, onMap },
    );
    await popoverStillOpens(page);
  });
});

// Touch on glass keeps React Flow's own one-finger pan and two-finger
// pinch: panOnDrag={false} would refuse every touchstart (console#119).
test.describe("touch on the canvas (console#119)", () => {
  test.use({ hasTouch: true });

  type Point = { x: number; y: number };
  async function touch(page: Page, frames: Point[][]): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    const points = (ps: Point[]) => ps.map((p, id) => ({ x: p.x, y: p.y, id }));
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(frames[0]) });
    for (const f of frames.slice(1)) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(f) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  }
  const steps = (n: number, f: (t: number) => Point[]) => Array.from({ length: n + 1 }, (_, i) => f(i / n));

  test("a one-finger drag pans", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const { x, y } = await emptyCanvas(page);
    await touch(page, steps(8, (t) => [{ x: x + 120 * t, y: y - 60 * t }]));
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(before.x + 120, 0);
    expect((await camera(page)).zoom).toBe(before.zoom);
  });

  test("a two-finger pinch zooms", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await settled(page);
    const before = await camera(page);
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    const cx = pane.x + pane.width / 2;
    const cy = pane.y + pane.height / 2;
    await touch(page, steps(8, (t) => [{ x: cx - 40 - 60 * t, y: cy }, { x: cx + 40 + 60 * t, y: cy }]));
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom * 1.2);
  });
});

test("the popover marks a cut-off description, and only a cut-off one", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  const popover = page.getByTestId("node-popover");

  await card(page, g.e).hover();
  await expect(popover).toContainText("Paragraph 1");
  await expect(popover.getByTestId("node-popover-excerpt")).toHaveAttribute("data-cut", "true");
  await expect(popover).toContainText("… more");

  // b's short body fits: no mark, so a whole description reads as whole.
  await page.mouse.move(0, 0);
  await expect(popover).toHaveCount(0);
  await card(page, g.b).hover();
  await expect(popover).toContainText("node b, for project-graph.spec.ts");
  await expect(popover.getByTestId("node-popover-excerpt")).toHaveAttribute("data-cut", "false");
  await expect(popover).not.toContainText("… more");
});

// For every drawn edge: whether its path passes through a card other than
// its own two ends, and how far its ends are from the handles (the middle
// of the source card's right side and the target card's left side). Read
// from the rendered SVG in screen coordinates.
async function edgeGeometry(page: Page) {
  return page.evaluate(() => {
    const cards = new Map(
      [...document.querySelectorAll<HTMLElement>(".react-flow__node-card")].map((n) => [n.dataset.id!, n.getBoundingClientRect()]),
    );
    return [...document.querySelectorAll('[data-testid^="rf__edge-"]')].map((e) => {
      const [src, dst] = e.getAttribute("data-testid")!.replace("rf__edge-", "").split(">");
      const p = e.querySelector("path")!;
      const ctm = p.getScreenCTM()!;
      const at = (t: number) => {
        const pt = p.getPointAtLength(t);
        return { x: pt.x * ctm.a + ctm.e, y: pt.y * ctm.d + ctm.f };
      };
      const len = p.getTotalLength();
      const through: string[] = [];
      for (let t = 0; t <= len; t += 2) {
        const { x, y } = at(t);
        for (const [id, r] of cards) {
          if (id === src || id === dst || through.includes(id)) continue;
          if (x > r.left + 0.5 && x < r.right - 0.5 && y > r.top + 0.5 && y < r.bottom - 0.5) through.push(id);
        }
      }
      const start = at(0);
      const end = at(len);
      const s = cards.get(src);
      const d = cards.get(dst);
      return {
        edge: `${src}>${dst}`,
        through,
        startOff: s ? Math.hypot(start.x - s.right, start.y - (s.top + s.height / 2)) : 0,
        endOff: d ? Math.hypot(end.x - d.left, end.y - (d.top + d.height / 2)) : 0,
      };
    });
  });
}

for (const [project, view] of [
  [skipSlug, ""],
  [slug, ""],
  [slug, "?closed=1"],
  [slug, "?flat=1&closed=1&isolated=1"],
] as const) {
  test(`edges route around cards, from handle to handle (${project === skipSlug ? "skip edge" : `fixture${view}`})`, async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}${view}`);
    await expect(page.locator('[data-testid^="rf__edge-"]').first()).toBeAttached();
    await page.waitForTimeout(500);
    const geometry = await edgeGeometry(page);
    expect(geometry.length).toBeGreaterThan(0);
    for (const e of geometry) {
      expect(e.through, `${e.edge} passes through a card`).toEqual([]);
      expect(e.startOff, `${e.edge} starts off its source handle`).toBeLessThan(3);
      expect(e.endOff, `${e.edge} ends off its target handle`).toBeLessThan(3);
    }
  });
}

test("each card shows its priority", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.b).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p1");
  await expect(card(page, g.b).getByTestId("priority-tag")).toHaveText("P1");
  // a was filed with skift's default priority.
  await expect(card(page, g.a).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p2");
});

test("a body with a long inline path fits the panel, and its code block scrolls on its own", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${layoutSlug}?focus=${lay.code.number}`);
  await expect(panel(page).getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  const body = panel(page).getByTestId("node-body");
  // The fixture's longest inline path is 75 characters, with no space to break at.
  const path = body.locator(":not(pre) > code", { hasText: "LongComponentName.tsx" });
  await expect(path).toBeVisible();

  // The side panel does not scroll horizontally.
  await expectNoHorizontalOverflow(panel(page), "side panel focused on the long-code node");
  // The path wraps inside the panel: it spans more than one line box, and
  // stays within the panel's left and right edges.
  expect(await path.evaluate((el) => el.getClientRects().length), "line boxes of the long inline path").toBeGreaterThan(1);
  const [p, b] = await Promise.all([path.boundingBox(), panel(page).boundingBox()]);
  expect(p!.x).toBeGreaterThanOrEqual(b!.x);
  expect(p!.x + p!.width).toBeLessThanOrEqual(b!.x + b!.width);

  // The long command in the code block keeps its line whole and scrolls
  // inside its own pre, which stays inside the panel.
  const pre = body.locator("pre");
  const { scrollWidth, clientWidth } = await pre.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  // A pre whose line wrapped would have nothing to scroll.
  expect(scrollWidth, "the code block scrolls inside its pre").toBeGreaterThan(clientWidth + 1);
  const r = (await pre.boundingBox())!;
  expect(r.x + r.width).toBeLessThanOrEqual(b!.x + b!.width);
});

// The layout sweep (console#32): every card, epic header, panel and
// popover in the fixtures, checked with the helpers in e2e/lib/layout.ts
// for text cut off silently, content wider than its box, line boxes too
// short for their glyphs, and the legend drawn over the graph. A known bug
// is marked with test.fail() and the node that fixes it; that node removes
// the marker, so a fix that stops short fails the suite. Every check is
// soft, so a test reports all its problems, not just the first.
const views = [
  { project: () => slug, view: "?closed=1&isolated=1", label: "fixture, grouped" },
  { project: () => slug, view: "?flat=1&closed=1&isolated=1", label: "fixture, flat" },
  { project: () => layoutSlug, view: "", label: "hard text, grouped" },
  { project: () => layoutSlug, view: "?flat=1", label: "hard text, flat" },
];

async function openGraph(page: Page, project: string, view: string): Promise<void> {
  await page.goto(`${state.baseURL}/projects/${project}${view}`);
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  // The first fit runs once the cards are measured.
  await page.waitForTimeout(500);
}

// Each known bug by check and view, and the node that fixes it. Found by
// this sweep's first run; a fix deletes its lines here, and the checks it
// covers must then pass.
const knownBugs: Record<string, string | undefined> = {};

for (const { project, view, label } of views) {
  const flat = view.includes("flat=1");

  test(`layout: card and epic text is never cut off silently (${label})`, async ({ page }) => {
    test.fail(!!knownBugs[`text ${label}`], `known bug, fixed by ${knownBugs[`text ${label}`]}`);
    await openGraph(page, project(), view);
    await expectNotClipped(page.getByTestId("card-title"), "card title", { soft: true });
    if (flat) {
      await expectNotClipped(page.getByTestId("card-epic"), "card's epic line", { soft: true });
      await expectNoOverlap(page.getByTestId("card-title"), page.getByTestId("card-epic"), "card title and epic line", { soft: true });
    } else {
      await expectNotClipped(page.getByTestId("box-title"), "epic box title", { soft: true });
    }
  });

  test(`layout: card text has room for its descenders (${label})`, async ({ page }) => {
    test.fail(!!knownBugs[`descenders ${label}`], `known bug, fixed by ${knownBugs[`descenders ${label}`]}`);
    await openGraph(page, project(), view);
    await expectFullLineHeight(page.getByTestId("card-title"), "card title", { soft: true });
    await expectWithin(page.getByTestId("card-title"), "[data-card]", "card title", { soft: true });
    if (flat) {
      await expectFullLineHeight(page.getByTestId("card-epic"), "card's epic line", { soft: true });
      await expectWithin(page.getByTestId("card-epic"), "[data-card]", "card's epic line", { soft: true });
    } else {
      await expectFullLineHeight(page.getByTestId("box-title"), "epic box title", { soft: true });
    }
  });

  test(`layout: the canvas's overlays cover no card after the first fit (${label})`, async ({ page }) => {
    test.fail(!!knownBugs[`overlays ${label}`], `known bug, fixed by ${knownBugs[`overlays ${label}`]}`);
    await openGraph(page, project(), view);
    await expectOverlaysClear(page);
  });
}

// The legend, minimap and zoom controls are drawn over the canvas; the fit
// keeps every card and epic box out from under them (console#35).
async function expectOverlaysClear(page: Page, when = ""): Promise<void> {
  const graph = page.locator(".react-flow__node");
  await expectNoOverlap(page.getByTestId("graph-legend"), graph, `legend and graph${when}`, { soft: true });
  await expectNoOverlap(page.locator(".react-flow__minimap"), graph, `minimap and graph${when}`, { soft: true });
  await expectNoOverlap(page.locator(".react-flow__controls"), graph, `zoom controls and graph${when}`, { soft: true });
}

for (const size of [
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]) {
  for (const { project, label } of [
    { project: () => slug, label: "fixture" },
    { project: () => layoutSlug, label: "hard text" },
  ]) {
    test(`layout: no card is under the legend or minimap at ${size.width}×${size.height}, after load and after regrouping (${label})`, async ({ page }) => {
      await page.setViewportSize(size);
      await openGraph(page, project(), "?closed=1&isolated=1");
      await expectOverlaysClear(page, ", after load");

      // Each toggle lays the graph out again, and the new layout is fit afresh.
      await page.getByLabel("group by epic").uncheck();
      await expect(page).toHaveURL(/[?&]flat=/);
      await page.waitForTimeout(500);
      await expectOverlaysClear(page, ", flat");

      await page.getByLabel("group by epic").check();
      await expect(page).not.toHaveURL(/[?&]flat=/);
      await page.waitForTimeout(500);
      await expectOverlaysClear(page, ", grouped again");
    });
  }
}

for (const { project, nodes, label } of [
  { project: () => slug, nodes: () => Object.values(g), label: "fixture" },
  { project: () => layoutSlug, nodes: () => Object.values(lay), label: "hard text" },
]) {
  test(`layout: the side panel never scrolls sideways, for any focused node (${label})`, async ({ page }) => {
    test.fail(!!knownBugs[`panel ${label}`], `known bug, fixed by ${knownBugs[`panel ${label}`]}`);
    for (const n of nodes()) {
      await page.goto(`${state.baseURL}/projects/${project()}?focus=${n.number}&closed=1&isolated=1`);
      await expect(panel(page).getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
      await expectNoHorizontalOverflow(panel(page), `side panel focused on ${n.reference}`, { soft: true });
    }
  });

  test(`layout: the hover popover's content fits (${label})`, async ({ page }) => {
    test.fail(!!knownBugs[`popover ${label}`], `known bug, fixed by ${knownBugs[`popover ${label}`]}`);
    for (const n of nodes()) {
      // Each node as a card in the unfocused flat view: a focused card
      // opens no popover (console#75), and a focused epic is drawn as a
      // box (console#60), which has no popover yet (console#59).
      await openGraph(page, project(), "?flat=1&closed=1&isolated=1");
      await card(page, n).hover();
      const popover = page.getByTestId("node-popover");
      await expect(popover).toBeVisible();
      await expectNoHorizontalOverflow(popover, `popover for ${n.reference}`, { soft: true });
      await expectNoHorizontalOverflow(popover.getByTestId("node-popover-excerpt"), `popover excerpt for ${n.reference}`, { soft: true });
    }
  });
}

// console#34: a card's rows never shrink, and the title takes the lines the
// card has room for: one beside an "in {epic}" line, two without.
async function titleLines(title: Locator) {
  return title.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      clamp: cs.getPropertyValue("-webkit-line-clamp"),
      lines: el.clientHeight / parseFloat(cs.lineHeight),
      cut: el.scrollHeight > el.clientHeight + 1,
    };
  });
}

test("a long title beside an epic line is one line ending in an ellipsis, and the epic line shows whole", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${layoutSlug}?flat=1`);
  const c = card(page, lay.inEpic);
  await expect(c.getByTestId("card-epic")).toBeVisible();
  const t = await titleLines(c.getByTestId("card-title"));
  expect(t.clamp).toBe("1");
  expect(t.cut).toBe(true);
  expect(t.lines).toBeCloseTo(1, 1);
  await expectFullLineHeight(c.getByTestId("card-epic"), "epic line");
  await expectWithin(c.getByTestId("card-epic"), "[data-card]", "epic line");
  await expectNoOverlap(c.getByTestId("card-title"), c.getByTestId("card-epic"), "title and epic line");
});

test("a long title with no epic takes two lines ending in an ellipsis, and stays inside the card", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${layoutSlug}`);
  const c = card(page, lay.loose);
  await expect(c).toBeVisible();
  await expect(c.getByTestId("card-epic")).toHaveCount(0);
  const t = await titleLines(c.getByTestId("card-title"));
  expect(t.clamp).toBe("2");
  expect(t.cut).toBe(true);
  expect(t.lines).toBeCloseTo(2, 1);
  await expectWithin(c.getByTestId("card-title"), "[data-card]", "title");
});

// console#30: who may complete a node. A gate (assignee_kind user) is marked
// on the canvas; agent work, the default, is not. The panel and popover
// say it for every node.
const assignee = (scope: Locator): Locator => scope.getByTestId("assignee-icon");

test("a gate's card shows the person icon; agent and unset cards show none", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  const gate = assignee(card(page, g.e));
  await expect(gate).toBeVisible();
  await expect(gate).toHaveAttribute("data-assignee-kind", "user");
  await expect(gate).toHaveAccessibleName("Gate: only a person can complete this");
  // No tooltip: the explanation is the accessible name alone.
  await expect(gate).not.toHaveAttribute("title");
  // Not a state glyph: lucide names its icons in the class.
  await expect(gate.locator("svg")).toHaveClass(/lucide-user-round/);
  await expect(assignee(card(page, g.c))).toHaveCount(0); // agent
  await expect(assignee(card(page, g.a))).toHaveCount(0); // unset
});

test("an epic that is itself a gate is marked on its box header", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${layoutSlug}`);
  await expect(assignee(card(page, lay.parent))).toHaveAttribute("data-assignee-kind", "user");
});

test("the panel says who may complete the focused node", async ({ page }) => {
  for (const [n, kind, name] of [
    [g.e, "user", "Gate: only a person can complete this"],
    [g.c, "agent", "Agent: any agent may take this"],
    [g.a, "agent", "Agent: any agent may take this"],
  ] as const) {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${n.number}`);
    const icon = assignee(panel(page).getByTestId("node-detail"));
    await expect(icon).toHaveAttribute("data-assignee-kind", kind);
    await expect(icon).toHaveAccessibleName(name);
  }
});

test("the popover says who may complete the hovered node, and still opens on a gate", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  const popover = page.getByTestId("node-popover");
  await card(page, g.e).hover();
  await expect(assignee(popover)).toHaveAttribute("data-assignee-kind", "user");
  await expect(assignee(popover).locator("svg")).toHaveClass(/lucide-user-round/);

  await page.mouse.move(0, 0);
  await expect(popover).toHaveCount(0);
  await card(page, g.b).hover();
  await expect(assignee(popover)).toHaveAttribute("data-assignee-kind", "agent");
  await expect(assignee(popover).locator("svg")).toHaveClass(/lucide-bot/);
});

// console#80: a node's kind as an icon. A card marks every kind but task,
// skift's default; the panel and popover mark every node's.
const kindIcon = (scope: Locator): Locator => scope.getByTestId("kind-icon");

test("a card shows its kind when it isn't a task, right after the state word", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  for (const [n, kind, glyph] of [
    [g.e, "bug", /lucide-bug/],
    [g.d, "chore", /lucide-wrench/],
    [g.c, "spike", /lucide-flask-conical/],
  ] as const) {
    const icon = kindIcon(card(page, n));
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("data-kind", kind);
    await expect(icon).toHaveAccessibleName(`Kind: ${kind}`);
    // No tooltip: the kind is the accessible name alone.
    await expect(icon).not.toHaveAttribute("title");
    await expect(icon.locator("svg")).toHaveClass(glyph);
    // In the top row, immediately after the state word.
    const state = await card(page, n).getByTestId("state-bar").getAttribute("data-state");
    expect(await icon.evaluate((el) => el.previousElementSibling?.textContent)).toBe(state);
  }
});

test("task cards carry no kind icon", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  await expect(card(page, g.b)).toBeVisible();
  await expect(kindIcon(card(page, g.b))).toHaveCount(0); // task, set explicitly
  await expect(kindIcon(card(page, g.a))).toHaveCount(0); // skift's default
});

test("a kind skift doesn't name gets the generic icon, named by its own string", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${layoutSlug}`);
  const icon = kindIcon(card(page, lay.loose));
  await expect(icon).toHaveAttribute("data-kind", "other");
  await expect(icon).toHaveAccessibleName("Kind: research");
  await expect(icon.locator("svg")).toHaveClass(/lucide-shapes/);
});

test("a kind icon keeps the card's size and its top row on one line", async ({ page }) => {
  // Layout heights, unaffected by the canvas's zoom.
  const height = (l: Locator) => l.evaluate((el: HTMLElement) => el.offsetHeight);
  const rowHeight = (c: Locator) => height(c.getByTestId("card-reference").locator("xpath=.."));
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  // e carries the most in its top row: state, kind, gate and priority. b
  // is a task, with no kind icon.
  const e = card(page, g.e);
  const b = card(page, g.b);
  await expect(kindIcon(e)).toBeVisible();
  expect(await height(e.locator("[data-card]"))).toBe(await height(b.locator("[data-card]")));
  expect(await rowHeight(e)).toBe(18);
  await expectWithin(kindIcon(e), "[data-card]", "kind icon");
  await expectWithin(assignee(e), "[data-card]", "gate icon");
  await expectWithin(e.getByTestId("priority-tag"), "[data-card]", "priority tag");

  // The fixture's long references would wrap the row; the reference gives
  // way instead, and the kind icon stays whole.
  await page.goto(`${state.baseURL}/projects/${layoutSlug}`);
  const loose = card(page, lay.loose);
  await expect(kindIcon(loose)).toBeVisible();
  expect(await rowHeight(loose)).toBe(18);
  expect(await kindIcon(loose).evaluate((el) => el.getBoundingClientRect().width > 0)).toBe(true);
});

test("the panel shows the focused node's kind, task included", async ({ page }) => {
  for (const [n, kind] of [
    [g.b, "task"],
    [g.e, "bug"],
  ] as const) {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${n.number}`);
    const icon = kindIcon(panel(page).getByTestId("node-detail"));
    await expect(icon).toHaveAttribute("data-kind", kind);
    await expect(icon).toHaveAccessibleName(`Kind: ${kind}`);
  }
});

test("the popover shows the hovered node's kind, task included", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}?isolated=1`);
  const popover = page.getByTestId("node-popover");
  await card(page, g.e).hover();
  await expect(kindIcon(popover)).toHaveAttribute("data-kind", "bug");
  await expect(kindIcon(popover).locator("svg")).toHaveClass(/lucide-bug/);

  await page.mouse.move(0, 0);
  await expect(popover).toHaveCount(0);
  await card(page, g.b).hover();
  await expect(kindIcon(popover)).toHaveAttribute("data-kind", "task");
  await expect(kindIcon(popover).locator("svg")).toHaveClass(/lucide-list-todo/);
});

// console#63: a refresh that changes the drawn shape must not throw away
// the user's place. If they haven't moved the camera since the last
// automatic fit, the canvas fits again; if they have, the card nearest the
// middle of the view stays where it is on screen. Changing the view refits.
// Each scenario files its own small project, so the change it makes
// mid-test disturbs no other scenario's fixture.
let cameraProjects = 0;
async function cameraProject(tag: string, titles: string[], links: [number, number][]): Promise<{ project: string; n: Filed[] }> {
  // Unique per call: scenarios that share a tag (or run repeated) each get
  // a fresh project, never one already holding another run's cards.
  const project = `${slug}-cam-${tag}-${(cameraProjects++).toString(36)}`;
  skift(["project", "create", project, "--slug", project]);
  const n = titles.map((t) => create(t, undefined, project));
  for (const [a, b] of links) skift(["link", n[a].reference, n[b].reference, "-p", project]);
  return { project, n };
}

function unlink(project: string, from: Filed, to: Filed): void {
  execFileSync("skift", ["patch", "apply", "-", "--socket", state.skiftSocket, "-o", "json"], {
    input: JSON.stringify({ project, ops: [{ remove_edge: { from: from.reference, to: to.reference } }] }),
  });
}

// Pan with a two-finger drag (a scroll), then zoom with a pinch.
async function panAndZoom(page: Page): Promise<void> {
  const viewport = page.locator(".react-flow__viewport");
  const before = await viewport.getAttribute("style");
  const at = await emptyCanvas(page);
  await scrollPan(page, at, 140, -70);
  await pinch(page, at, -30);
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(before);
  await page.waitForTimeout(400);
}

// Scroll-pan the canvas so `target`'s card sits in the middle of it,
// then pinch in around that point: the user settling on one card.
async function bringToMiddle(page: Page, target: Filed, zoom = true): Promise<void> {
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  const box = (await card(page, target).boundingBox())!;
  const cx = pane.x + pane.width / 2;
  const cy = pane.y + pane.height / 2;
  // Bottom center: below the graph (the fit leaves a margin there) and
  // clear of the zoom controls (bottom left) and minimap (bottom right).
  await scrollPan(page, { x: cx, y: pane.y + pane.height - 12 }, cx - (box.x + box.width / 2), cy - (box.y + box.height / 2));
  if (zoom) {
    // The pan ends 150ms after its wheel; a pinch inside that would
    // be part of it.
    await page.waitForTimeout(300);
    await pinch(page, { x: cx, y: cy }, -20);
  }
  await page.waitForTimeout(400);
}

// Where a card is on the canvas (its own transform), as opposed to on
// screen: what the layout decided, before the camera.
const canvasPosition = (page: Page, n: Filed) => card(page, n).evaluate((el) => (el as HTMLElement).style.transform);

// The card nearest the middle of the canvas, and where it is on screen.
async function middleCard(page: Page): Promise<{ id: string; x: number; y: number }> {
  return page.evaluate(() => {
    const pane = document.querySelector(".react-flow__pane")!.getBoundingClientRect();
    const cx = pane.left + pane.width / 2;
    const cy = pane.top + pane.height / 2;
    let best = { id: "", x: 0, y: 0, d: Infinity };
    for (const el of document.querySelectorAll<HTMLElement>(".react-flow__node-card")) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
      if (d < best.d) best = { id: el.dataset.id!, x: r.left, y: r.top, d };
    }
    return { id: best.id, x: best.x, y: best.y };
  });
}

// Ask TanStack Query to refetch now rather than wait out the poll: its
// focus manager listens for visibilitychange on window and refetches
// stale queries.
const refetch = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

// Wait until nothing on the canvas is mid-transition: every card and the
// viewport rendered at their targets (console#68 and #73 animate both).
async function settled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".react-flow__node, .react-flow__viewport")].every((el) => {
          const now = new DOMMatrix(getComputedStyle(el).transform);
          const target = new DOMMatrix(el.style.transform || "none");
          return Math.abs(now.m41 - target.m41) < 0.5 && Math.abs(now.m42 - target.m42) < 0.5 && Math.abs(now.a - target.a) < 1e-3;
        }),
      ),
    )
    .toBe(true);
}

async function openCamera(page: Page, project: string, first: Filed): Promise<void> {
  await page.goto(`${state.baseURL}/projects/${project}`);
  await expect(card(page, first)).toBeVisible();
  await page.waitForTimeout(500);
}

test("after the user moves the camera, a refresh that adds a node keeps the middle card in place", async ({ page }) => {
  const { project, n } = await cameraProject("add", ["cam a", "cam b", "cam c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  await panAndZoom(page);
  const anchor = await middleCard(page);
  const laidBefore = await page.locator(`[data-id="${anchor.id}"]`).evaluate((el) => (el as HTMLElement).style.transform);

  const added = create("cam added, arriving on a refresh", undefined, project);
  skift(["link", added.reference, n[0].reference, "-p", project]);
  await refetch(page);
  await expect(card(page, added)).toBeAttached({ timeout: 20000 });
  await page.waitForTimeout(800);
  // A node ahead of the chain shifts every card in it a column right.
  expect(
    await page.locator(`[data-id="${anchor.id}"]`).evaluate((el) => (el as HTMLElement).style.transform),
    "the new node did not move the middle card on the canvas",
  ).not.toBe(laidBefore);
  const box = await page.locator(`[data-id="${anchor.id}"]`).boundingBox();
  expect(Math.abs(box!.x - anchor.x), "the middle card moved sideways").toBeLessThan(1);
  expect(Math.abs(box!.y - anchor.y), "the middle card moved up or down").toBeLessThan(1);
});

test("after the user moves the camera, removing an edge keeps the middle card in place", async ({ page }) => {
  // A chain of four and a separate pair. Cutting the chain's middle edge
  // splits one connected component into two, which repacks every
  // component on the canvas: the case that moved everything.
  // The user settles on "cut 4", at the end of the chain; cutting the
  // chain moves it a row down and two columns left.
  const { project, n } = await cameraProject("cut", ["cut 1", "cut 2", "cut 3", "cut 4", "pair 1", "pair 2"], [[0, 1], [1, 2], [2, 3], [4, 5]]);
  await openCamera(page, project, n[0]);
  await bringToMiddle(page, n[3]);
  const anchor = await middleCard(page);
  expect(anchor.id, "cut 4 is not the card nearest the middle").toBe(n[3].id);
  const laidBefore = await canvasPosition(page, n[3]);

  unlink(project, n[1], n[2]);
  await refetch(page);
  await expect(edge(page, n[1], n[2])).toHaveCount(0, { timeout: 20000 });
  await page.waitForTimeout(800);
  // The layout did move it, so keeping it in place on screen is the fix's
  // doing and not the fixture's.
  expect(await canvasPosition(page, n[3]), "the cut did not move cut 4 on the canvas").not.toBe(laidBefore);
  const box = await page.locator(`[data-id="${anchor.id}"]`).boundingBox();
  expect(Math.abs(box!.x - anchor.x), "the middle card moved sideways").toBeLessThan(1);
  expect(Math.abs(box!.y - anchor.y), "the middle card moved up or down").toBeLessThan(1);
});

test("an untouched camera fits again after a refresh changes the graph", async ({ page }) => {
  const { project, n } = await cameraProject("untouched", ["still a", "still b"], [[0, 1]]);
  await openCamera(page, project, n[0]);
  const added = [1, 2, 3, 4].map((i) => create(`still added ${i}`, undefined, project));
  for (const a of added) skift(["link", n[1].reference, a.reference, "-p", project]);
  await refetch(page);
  await expect(card(page, added[3])).toBeAttached({ timeout: 20000 });
  await page.waitForTimeout(800);
  // Refit: every card, old and new, inside the canvas.
  const pane = page.locator(".react-flow__pane");
  for (const c of [...n, ...added]) expect(await within(card(page, c), pane), `${c.reference} is outside the canvas`).toBe(true);
});

test("changing the view refits the canvas", async ({ page }) => {
  const { project, n } = await cameraProject("view", ["view x", "view y"], [[0, 1]]);
  await openCamera(page, project, n[0]);
  await panAndZoom(page);
  const left = await page.locator(".react-flow__viewport").getAttribute("style");

  await page.getByLabel("group by epic").uncheck();
  await expect(page).toHaveURL(/flat=/);
  await expect.poll(() => page.locator(".react-flow__viewport").getAttribute("style")).not.toBe(left);
  // The refit eases there (console#73); check where it lands.
  await settled(page);
  const pane = page.locator(".react-flow__pane");
  for (const c of n) expect(await within(card(page, c), pane)).toBe(true);
});

// console#57: a data refresh must never close, remount or blank an open
// popover; its content updates in place. The flash came from React Flow
// hiding every card (visibility: hidden) for a frame on each refetch until
// it re-measured it: if the browser hit-tested in that frame, the resting
// pointer "left" the card and its popover closed and reopened. Whether the
// hit-test lands in that frame is a race, so each scenario watches both
// the cause and the effect from the moment the popover opens: any frame in
// which the hovered card is hidden, any removal of the popover's element
// (a remount removes it even if a new one appears in the same frame), and,
// on a 100ms poll, any moment it is not visible.
interface Watched {
  cardHidden: number;
  removed: number;
  hidden: number;
  el: boolean;
}

async function watchPopover(page: Page, n: Filed): Promise<() => Promise<Watched>> {
  await card(page, n).evaluate((wrapper) => {
    const w = window as unknown as { __popover: Omit<Watched, "el"> & { el: Element | null } };
    const el = document.querySelector('[data-testid="node-popover"]');
    w.__popover = { cardHidden: 0, removed: 0, hidden: 0, el };
    new MutationObserver(() => {
      if ((wrapper as HTMLElement).style.visibility === "hidden") w.__popover.cardHidden++;
    }).observe(wrapper, { attributes: true, attributeFilter: ["style"] });
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.removedNodes)
          if (n instanceof Element && (n.matches('[data-testid="node-popover"]') || n.querySelector('[data-testid="node-popover"]'))) w.__popover.removed++;
    }).observe(document.body, { childList: true, subtree: true });
    window.setInterval(() => {
      const p = document.querySelector<HTMLElement>('[data-testid="node-popover"]');
      if (!p || p.getBoundingClientRect().height === 0) w.__popover.hidden++;
    }, 100);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __popover: Omit<Watched, "el"> & { el: Element | null } };
      const { cardHidden, removed, hidden } = w.__popover;
      // The same element throughout: not replaced by an identical one.
      return { cardHidden, removed, hidden, el: w.__popover.el === document.querySelector('[data-testid="node-popover"]') };
    });
}

const untouched: Watched = { cardHidden: 0, removed: 0, hidden: 0, el: true };

async function openPopover(page: Page, n: Filed): Promise<Locator> {
  await card(page, n).hover();
  const popover = page.getByTestId("node-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText(n.reference);
  return popover;
}

// Wait for a refetch to land: the graph's ListNodes answered and rendered.
async function refreshed(page: Page): Promise<void> {
  const answered = page.waitForResponse((r) => r.url().includes("ListNodes"));
  await refetch(page);
  await answered;
  await page.waitForTimeout(500);
}

test("a refresh with nothing changed leaves the open popover alone", async ({ page }) => {
  const { project, n } = await cameraProject("pop-same", ["pop s", "pop t"], [[0, 1]]);
  await openCamera(page, project, n[0]);
  await openPopover(page, n[0]);
  const watched = await watchPopover(page, n[0]);

  for (let i = 0; i < 3; i++) await refreshed(page);
  expect(await watched()).toEqual(untouched);
});

test("a refresh keeps every edge drawn, and a popover open inside an epic box", async ({ page }) => {
  // An epic box holding a linked pair, and a node outside it that blocks
  // the epic itself: edges between cards, and one into the box's own
  // handle. The popover is opened on a card inside the box.
  const project = `${slug}-pop-box`;
  skift(["project", "create", project, "--slug", project]);
  const epic = create("arrow epic", undefined, project);
  const k1 = create("arrow k1", epic, project);
  const k2 = create("arrow k2", epic, project);
  const x = create("arrow x", undefined, project);
  skift(["link", k1.reference, k2.reference, "-p", project]);
  skift(["link", x.reference, epic.reference, "-p", project]);
  await openCamera(page, project, k1);
  await expect(edges(page)).toHaveCount(2);
  await openPopover(page, k1);
  const watched = await watchPopover(page, k1);

  // Every frame: how many edge paths are drawn, and every removal of one.
  const paths = () => page.evaluate(() => [...document.querySelectorAll(".react-flow__edge path.react-flow__edge-path")].map((p) => p.getAttribute("d")).sort());
  const before = await paths();
  await page.evaluate(() => {
    const w = window as unknown as { __edges: { fewest: number; removed: number } };
    w.__edges = { fewest: Infinity, removed: 0 };
    requestAnimationFrame(function count() {
      w.__edges.fewest = Math.min(w.__edges.fewest, document.querySelectorAll(".react-flow__edge path.react-flow__edge-path").length);
      requestAnimationFrame(count);
    });
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.removedNodes) if (n instanceof Element && (n.matches(".react-flow__edge") || n.querySelector(".react-flow__edge"))) w.__edges.removed++;
    }).observe(document.querySelector(".react-flow__edges")!, { childList: true, subtree: true });
  });

  for (let i = 0; i < 3; i++) await refreshed(page);
  expect(await page.evaluate(() => (window as unknown as { __edges: { fewest: number; removed: number } }).__edges)).toEqual({ fewest: 2, removed: 0 });
  // The same paths as before: no edge moved on a refresh. (Routed edges
  // are drawn from the layout's route, so this does not check the handles
  // each node is given; the check below does.)
  expect(await paths()).toEqual(before);
  expect(await watched()).toEqual(untouched);

  // The handles React Flow is given (nodeHandles in GraphCanvas.tsx) are
  // where the drawn ones are: what an edge without a route yet, such as
  // one a refresh adds, is drawn between. A card's sit inside its 1px
  // border, a box's on its edges; each is 6×6, halfway down a side.
  const offsets = await page.evaluate(() => {
    const zoom = new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a;
    return [...document.querySelectorAll<HTMLElement>(".react-flow__node-card, .react-flow__node-box")].map((node) => {
      const r = node.getBoundingClientRect();
      return {
        box: node.classList.contains("react-flow__node-box"),
        width: r.width / zoom,
        height: r.height / zoom,
        handles: [...node.querySelectorAll<HTMLElement>(".react-flow__handle")].map((h) => {
          const b = h.getBoundingClientRect();
          return { side: h.classList.contains("react-flow__handle-left") ? "left" : "right", x: (b.left - r.left) / zoom, y: (b.top - r.top) / zoom, w: b.width / zoom, h: b.height / zoom };
        }),
      };
    });
  });
  expect(offsets.filter((o) => o.box)).toHaveLength(1);
  expect(offsets.filter((o) => !o.box)).toHaveLength(3);
  for (const o of offsets) {
    const inset = o.box ? 0 : 1;
    const want = { left: inset - 3, right: o.width - inset - 3 };
    expect(o.handles).toHaveLength(2);
    for (const h of o.handles) {
      const what = `${o.box ? "box" : "card"} ${h.side} handle`;
      expect(Math.abs(h.x - want[h.side as "left" | "right"]), `${what} x`).toBeLessThan(0.5);
      expect(Math.abs(h.y - (o.height / 2 - 3)), `${what} y`).toBeLessThan(0.5);
      expect(Math.abs(h.w - 6), `${what} width`).toBeLessThan(0.5);
      expect(Math.abs(h.h - 6), `${what} height`).toBeLessThan(0.5);
    }
  }
});

test("a refresh that changes the hovered node updates its open popover in place", async ({ page }) => {
  const { project, n } = await cameraProject("pop-self", ["pop a", "pop b"], [[0, 1]]);
  await openCamera(page, project, n[0]);
  const popover = await openPopover(page, n[0]);
  await expect(popover.getByTestId("node-tags")).not.toContainText("P0");
  const watched = await watchPopover(page, n[0]);

  // Priority, a label and the description at once, then the state.
  // No refetch is asked for: skift's stream brings the change (console#42).
  skift(["update", n[0].reference, "--priority", "p0", "--label", "popover-live", "--body", "a description rewritten while hovered", "-p", project]);
  await expect(popover.getByTestId("node-tags")).toContainText("P0", { timeout: 5000 });
  await expect(popover.getByTestId("node-tags")).toContainText("popover-live");
  await expect(popover).toContainText("a description rewritten while hovered");
  // The card shows it too, so the graph data really did refresh.
  await expect(card(page, n[0])).toContainText("P0");

  skift(["hold", n[0].reference, "--reason", "parked while hovered", "-p", project]);
  await expect(popover).toContainText("held", { timeout: 5000 });
  await page.waitForTimeout(500);
  expect(await watched()).toEqual(untouched);
});

test("a refresh that changes another node leaves the open popover alone", async ({ page }) => {
  const { project, n } = await cameraProject("pop-other", ["pop c", "pop d"], [[0, 1]]);
  await openCamera(page, project, n[0]);
  await openPopover(page, n[0]);
  const watched = await watchPopover(page, n[0]);

  skift(["update", n[1].reference, "--priority", "p0", "-p", project]);
  await expect(card(page, n[1])).toContainText("P0", { timeout: 5000 });
  await page.waitForTimeout(500);
  expect(await watched()).toEqual(untouched);
});

test("a refresh that takes the hovered node off the canvas closes its popover", async ({ page }) => {
  const { project, n } = await cameraProject("pop-gone", ["pop g", "pop h", "pop i"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[2]);
  await openPopover(page, n[2]);

  skift(["drop", n[2].reference, "--reason", "no_longer_relevant", "-p", project]);
  await expect(card(page, n[2])).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByTestId("node-popover")).toHaveCount(0);
});

// console#68: a relayout in the same view glides instead of jumping. A
// recorder in the page waits for React Flow to give a card its new target
// position, then samples every frame for 600ms: the card's rendered canvas
// position (its computed, mid-transition transform), its screen position,
// and the edge layer's opacity.
interface Sample {
  t: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  edges: number;
  // The viewport's rendered transform: translate and zoom.
  vx: number;
  vy: number;
  vz: number;
}

async function recordMove(page: Page, n: Filed): Promise<void> {
  await card(page, n).evaluate((el) => {
    const w = window as unknown as { __move?: unknown };
    w.__move = undefined;
    const start = (el as HTMLElement).style.transform;
    const edges = document.querySelector(".react-flow__edges");
    const viewport = document.querySelector(".react-flow__viewport")!;
    const obs = new MutationObserver(() => {
      const target = (el as HTMLElement).style.transform;
      if (target === start) return;
      obs.disconnect();
      const samples: Sample[] = [];
      const t0 = performance.now();
      const tick = () => {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        const r = el.getBoundingClientRect();
        const v = new DOMMatrix(getComputedStyle(viewport).transform);
        samples.push({ t: performance.now() - t0, x: m.m41, y: m.m42, sx: r.x, sy: r.y, edges: edges ? Number(getComputedStyle(edges).opacity) : 1, vx: v.m41, vy: v.m42, vz: v.a });
        if (performance.now() - t0 < 600) requestAnimationFrame(tick);
        else w.__move = { from: start, to: target, samples };
      };
      tick();
    });
    obs.observe(el, { attributes: true, attributeFilter: ["style"] });
  });
}

const translate = (t: string) => {
  const m = /translate\((-?[\d.]+)px, *(-?[\d.]+)px\)/.exec(t);
  if (!m) throw new Error(`no translate in ${t}`);
  return { x: Number(m[1]), y: Number(m[2]) };
};

async function recordedMove(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __move?: unknown }).__move), { timeout: 20000 }).toBe(true);
  const move = await page.evaluate(() => (window as unknown as { __move: { from: string; to: string; samples: Sample[] } }).__move);
  return { from: translate(move.from), to: translate(move.to), samples: move.samples };
}

// The "cut" fixture from console#63: cutting the chain's middle edge moves
// "cut 4" a row down and two columns left on the canvas.
async function cutAndRecord(page: Page, tag: string) {
  const { project, n } = await cameraProject(tag, ["cut 1", "cut 2", "cut 3", "cut 4", "pair 1", "pair 2"], [[0, 1], [1, 2], [2, 3], [4, 5]]);
  await openCamera(page, project, n[0]);
  await bringToMiddle(page, n[3]);
  await recordMove(page, n[3]);
  unlink(project, n[1], n[2]);
  await refetch(page);
  return recordedMove(page);
}

test("a relayout glides a card from its old position to its new one, edges hidden on the way", async ({ page }) => {
  const { from, to, samples } = await cutAndRecord(page, "glide");
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  expect(span, "the cut did not move the card").toBeGreaterThan(50);
  // Somewhere on the way: well clear of both ends.
  const between = samples.filter((s) => {
    const fromOld = Math.hypot(s.x - from.x, s.y - from.y);
    const fromNew = Math.hypot(s.x - to.x, s.y - to.y);
    return fromOld > span * 0.1 && fromNew > span * 0.1;
  });
  expect(between.length, "no frame between the old and new positions").toBeGreaterThan(0);
  const last = samples[samples.length - 1];
  expect(Math.hypot(last.x - to.x, last.y - to.y), "the card did not end at its new position").toBeLessThan(0.5);
  // Edges hidden while cards move, back once they have arrived.
  expect(between.every((s) => s.edges === 0), "edges were drawn mid-move").toBe(true);
  expect(last.edges, "edges did not come back").toBe(1);
});

test("the anchor card holds still on screen through the whole glide", async ({ page }) => {
  const { samples } = await cutAndRecord(page, "still");
  const first = samples[0];
  for (const s of samples) {
    expect(Math.abs(s.sx - first.sx), `drifted sideways at ${Math.round(s.t)}ms`).toBeLessThan(1);
    expect(Math.abs(s.sy - first.sy), `drifted up or down at ${Math.round(s.t)}ms`).toBeLessThan(1);
  }
});

test("with reduced motion, a relayout cuts straight to the new positions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { to, samples } = await cutAndRecord(page, "reduced");
  expect(Math.hypot(samples[0].x - to.x, samples[0].y - to.y), "the first frame was not at the new position").toBeLessThan(0.5);
  expect(samples[0].edges).toBe(1);
});

// console#73: view changes glide too: a toggle or a focus change moves the
// cards that stay, the refit's camera with them, and fades in the cards
// that arrive.

// A frame strictly between a card's old and new canvas positions, and the
// card ending at the new one.
function expectGlide(from: { x: number; y: number }, to: { x: number; y: number }, samples: Sample[]): void {
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  expect(span, "the view change did not move the card").toBeGreaterThan(20);
  const between = samples.filter(
    (s) => Math.hypot(s.x - from.x, s.y - from.y) > span * 0.1 && Math.hypot(s.x - to.x, s.y - to.y) > span * 0.1,
  );
  expect(between.length, "no frame between the old and new positions").toBeGreaterThan(0);
  const last = samples[samples.length - 1];
  expect(Math.hypot(last.x - to.x, last.y - to.y), "the card did not end at its new position").toBeLessThan(0.5);
}

test("ungrouping epics glides a card out of its epic box", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.b)).toBeVisible();
  await page.waitForTimeout(500);
  await recordMove(page, g.b);
  await page.getByLabel("group by epic").uncheck();
  const { from, to, samples } = await recordedMove(page);
  expectGlide(from, to, samples);
  // Edges are hidden while cards move, and back once they've arrived.
  expect(samples.some((s) => s.edges === 0), "edges were drawn throughout the move").toBe(true);
  expect(samples[samples.length - 1].edges, "edges did not come back").toBe(1);
});

test("focusing a node glides its neighborhood and the camera to the new fit", async ({ page }) => {
  // d: its place in the whole project (below the epic) isn't its place in
  // its own neighborhood, so focusing it moves it. (b no longer moves: since
  // console#93 the edgeless epic is in the drawn set in node order, first,
  // rather than added last as a box, and the layout, which follows input
  // order, now puts b where its focus view does.)
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.d)).toBeVisible();
  await page.waitForTimeout(500);
  await recordMove(page, g.d);
  await card(page, g.d).click();
  await expect(page).toHaveURL(new RegExp(`focus=${g.d.number}`));
  const { from, to, samples } = await recordedMove(page);
  expectGlide(from, to, samples);
  // The camera eases to the fit rather than jumping: some frame's zoom or
  // offset lies strictly between where it started and where it ends.
  const first = samples[0];
  const last = samples[samples.length - 1];
  const strictlyBetween = (v: number, a: number, b: number) => Math.min(a, b) + 0.5 < v && v < Math.max(a, b) - 0.5;
  const easing = samples.some((s) => strictlyBetween(s.vx, first.vx, last.vx) || strictlyBetween(s.vy, first.vy, last.vy));
  expect(easing, "the camera jumped to the fit").toBe(true);
});

// Wait for `arriving`'s card to be added, then sample every frame for
// 500ms: its opacity, the opacity of `staying` (drawn before and after),
// and how many cards are mid-transition (rendered transform not yet the
// target).
async function recordArrival(page: Page, arriving: Filed, staying: Filed): Promise<void> {
  await page.evaluate(
    ([arrivingId, stayingId]) => {
      const w = window as unknown as { __arrival?: unknown };
      w.__arrival = undefined;
      const nodes = document.querySelector(".react-flow__nodes")!;
      const sample = (el: Element) => {
        const samples: { t: number; arriving: number; staying: number; moving: number }[] = [];
        const t0 = performance.now();
        const tick = () => {
          const stay = document.querySelector(`.react-flow__node[data-id="${stayingId}"]`);
          let moving = 0;
          for (const n of document.querySelectorAll<HTMLElement>(".react-flow__node")) {
            const now = new DOMMatrix(getComputedStyle(n).transform);
            const target = new DOMMatrix(n.style.transform || "none");
            if (Math.abs(now.m41 - target.m41) > 0.5 || Math.abs(now.m42 - target.m42) > 0.5) moving++;
          }
          samples.push({
            t: performance.now() - t0,
            arriving: Number(getComputedStyle(el).opacity),
            staying: stay ? Number(getComputedStyle(stay).opacity) : -1,
            moving,
          });
          // Long enough for a fade a slow machine starts late to finish.
          if (performance.now() - t0 < 800) requestAnimationFrame(tick);
          else w.__arrival = samples;
        };
        tick();
      };
      const obs = new MutationObserver(() => {
        const el = nodes.querySelector(`.react-flow__node[data-id="${arrivingId}"]`);
        if (!el) return;
        obs.disconnect();
        sample(el);
      });
      obs.observe(nodes, { childList: true });
    },
    [arriving.id, staying.id],
  );
}

async function recordedArrival(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __arrival?: unknown }).__arrival), { timeout: 20000 }).toBe(true);
  return page.evaluate(() => (window as unknown as { __arrival: { t: number; arriving: number; staying: number; moving: number }[] }).__arrival);
}

test("showing done nodes fades the arriving cards in, and only those", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.a)).toBeVisible();
  await page.waitForTimeout(500);
  await recordArrival(page, g.f, g.a);
  await page.getByLabel("show done").check();
  const samples = await recordedArrival(page);
  expect(samples[0].arriving, "the arriving card was not transparent at first").toBeLessThan(0.5);
  expect(samples[samples.length - 1].arriving, "the arriving card did not reach full opacity").toBe(1);
  expect(samples.every((s) => s.staying === 1), "a card already drawn faded").toBe(true);
});

test("with reduced motion, a toggle cuts straight to the new view", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.a)).toBeVisible();
  await page.waitForTimeout(500);
  await recordArrival(page, g.f, g.a);
  await page.getByLabel("show done").check();
  const samples = await recordedArrival(page);
  expect(samples[0].arriving, "the arriving card faded in").toBe(1);
  expect(samples[0].moving, "cards were mid-transition on the first frame").toBe(0);
});

// Any movement of a card clears its popover. A card gliding under a resting
// pointer fires no mouseleave, and a real browser updates hover as cards
// slide under the pointer, firing mouseenter on whatever arrives there (a
// headless one does so only when the mouse moves). So each scenario nudges
// the mouse a pixel back and forth through the glide, as those hover
// updates would, and the popover must stay closed: the canvas closes
// popovers when a node is clicked or a layout lands, and HoverCard won't
// reopen one on an enter at the pointer's resting spot.
// Whether the point (x, y) on screen is inside n's card.
async function isUnder(page: Page, n: Filed, x: number, y: number): Promise<boolean> {
  const b = await card(page, n).boundingBox();
  return !!b && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
}

async function nudgeThroughGlide(page: Page, x: number, y: number): Promise<void> {
  const until = Date.now() + 300;
  for (let i = 0; Date.now() < until; i++) {
    await page.mouse.move(x + (i % 2), y);
    await page.waitForTimeout(16);
  }
}

for (const reduced of [false, true]) {
  test(`clicking the focused node opens no popover on what lands under the pointer, until the pointer leaves and comes back${reduced ? " (reduced motion)" : ""}`, async ({ page }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}`);
    await card(page, g.b).hover();
    const popover = page.getByTestId("node-popover");
    // The focused card opens none (console#75); once the click unfocuses
    // it, the resting latch is what keeps it shut.
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
    const box = (await card(page, g.b).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Click where the pointer already rests: no move first.
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).not.toHaveURL(/focus=/);
    await nudgeThroughGlide(page, x, y);
    await settled(page);
    // A twitch after everything has settled: still closed.
    await page.mouse.move(x + 1, y);
    await page.mouse.move(x, y);
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
    // Moving within whatever card is now under the pointer: still closed.
    await page.mouse.move(x + 10, y, { steps: 3 });
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
    // Leaving the card and pointing at one again opens a popover: the latch
    // lasts only until the pointer really leaves.
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 12, { steps: 5 });
    await card(page, g.b).hover();
    await expect(popover).toBeVisible();
  });
}

// The focused node's panel shows everything its popover would, so its card
// opens none; every other card still does (console#75).
test.describe("no popover on the focused card", () => {
  // Leave the canvas, then come back onto the card: a deliberate hover, not
  // one the resting latch would swallow.
  async function pointAt(page: Page, n: Filed): Promise<void> {
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 12, { steps: 5 });
    await card(page, n).hover();
  }

  test("resting on the focused card opens no popover; resting on a neighbor's opens one", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}`);
    await settled(page);
    const popover = page.getByTestId("node-popover");
    await pointAt(page, g.b);
    // Twice the 300ms open delay.
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
    // Moving within it opens none either.
    const box = (await card(page, g.b).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 3 });
    await page.waitForTimeout(600);
    await expect(popover).toHaveCount(0);
    // a blocks b: a neighbor, drawn in b's view, and it opens.
    await pointAt(page, g.a);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId("node-popover-title")).toContainText("node a");
  });

  for (const via of ["the panel", "the focus box"] as const) {
    test(`focusing a node from ${via} while its card's popover is open closes it, and it stays closed`, async ({ page }) => {
      // On the Dependency tab, where b's row is (console#108).
      await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.a.number}&nodeTab=dependency`);
      await settled(page);
      const popover = page.getByTestId("node-popover");
      await pointAt(page, g.b);
      await expect(popover).toBeVisible();
      await expect(page.getByTestId("node-popover-title")).toContainText("node b");
      // Focus b by keyboard, so the pointer stays on its card.
      if (via === "the panel") {
        const link = panel(page).locator("button").filter({ hasText: "node b" }).first();
        await link.focus();
        await page.keyboard.press("Enter");
      } else {
        await page.getByPlaceholder("focus #…").fill(String(g.b.number));
        await page.getByPlaceholder("focus #…").press("Enter");
      }
      await expect(page).toHaveURL(new RegExp(`focus=${g.b.number}(&|$)`));
      await expect(popover).toHaveCount(0);
      await settled(page);
      // b is focused now: a deliberate hover on it opens nothing.
      await pointAt(page, g.b);
      await page.waitForTimeout(600);
      await expect(popover).toHaveCount(0);
    });
  }
});

// A relayout closes the open popover whether or not cards animate, and the
// moved card doesn't reopen one under the resting pointer.
for (const reduced of [false, true]) {
  test(`a relayout closes the popover of a card it moves, even when the camera stays put${reduced ? " (reduced motion)" : ""}`, async ({ page }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
    // The user has moved the camera, so a refresh anchors rather than refits;
    // the anchor (the card nearest the middle) is one the cut doesn't move,
    // so the camera stays exactly where it is. Only the hovered card moves:
    // cutting "cut 2 > cut 3" moves "cut 3" and "cut 4".
    const { project, n } = await cameraProject("pop-still", ["cut 1", "cut 2", "cut 3", "cut 4", "pair 1", "pair 2"], [[0, 1], [1, 2], [2, 3], [4, 5]]);
    await openCamera(page, project, n[0]);
    // "cut 2" in the middle, no zoom: the anchor is a card the cut doesn't
    // move, and "cut 4", two columns right, stays on screen to hover.
    await bringToMiddle(page, n[1], false);
    const anchor = await middleCard(page);
    expect(anchor.id, "cut 2 is not the card nearest the middle").toBe(n[1].id);
    const viewport = page.locator(".react-flow__viewport");
    const camera = await viewport.getAttribute("style");

    await card(page, n[3]).hover();
    const popover = page.getByTestId("node-popover");
    await expect(popover).toBeVisible();
    unlink(project, n[1], n[2]);
    await refetch(page);
    await expect(edge(page, n[1], n[2])).toHaveCount(0, { timeout: 20000 });
    await settled(page);
    expect(await viewport.getAttribute("style"), "the camera moved, so this isn't the case under test").toBe(camera);
    await expect(popover).toHaveCount(0);
  });
}

// The resting spot lasts only while the pointer rests: a card that moved
// under it, then away, opens on a later, deliberate hover (audit of #73).
test("a card that glided under a resting pointer and away again opens on a later hover", async ({ page }) => {
  // The fixture's shape (an epic holding b and c; a > b > c, a > d), in a
  // project of its own. Clicking b focuses it and leaves the pointer resting
  // where b sat in the whole view; Back refits that same view, so b glides
  // away and back exactly under the pointer and gets an enter at the resting
  // spot. (Unfocusing instead lands b wherever the whole view's fit happens
  // to put it, which differed in CI.)
  const project = `${slug}-pop-away`;
  skift(["project", "create", project, "--slug", project]);
  const epic = create("away epic", undefined, project);
  const a = create("away a", undefined, project);
  const b = create("away b", epic, project);
  const c = create("away c", epic, project);
  const d = create("away d", undefined, project);
  for (const [f, t] of [[a, b], [b, c], [a, d]] as const) skift(["link", f.reference, t.reference, "-p", project]);

  await page.goto(`${state.baseURL}/projects/${project}`);
  await expect(card(page, b)).toBeVisible();
  await settled(page);
  const box = (await card(page, b).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.click(x, y);
  await expect(page).toHaveURL(/focus=/);
  await settled(page);
  await page.goBack();
  await expect(page).not.toHaveURL(/focus=/);
  await nudgeThroughGlide(page, x, y);
  await settled(page);
  const popover = page.getByTestId("node-popover");
  await expect.poll(() => isUnder(page, b, x, y), { message: "b did not glide back under the pointer, so it was never entered at the resting spot" }).toBe(true);
  await page.waitForTimeout(600);
  await expect(popover).toHaveCount(0);
  // A refresh moves b out from under the resting pointer: three nodes
  // after c make the graph taller, and the refit zooms out.
  for (const t of ["away w1", "away w2", "away w3"]) skift(["link", c.reference, create(t, undefined, project).reference, "-p", project]);
  await refetch(page);
  await expect(page.locator(".react-flow__node-card")).toHaveCount(7, { timeout: 20000 });
  await nudgeThroughGlide(page, x, y);
  await settled(page);
  expect(await isUnder(page, b, x, y), "the refresh did not move b out from under the pointer").toBe(false);
  // Now point at b for real: away to the canvas's edge, then onto it.
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 12, { steps: 5 });
  await card(page, b).hover();
  await expect(popover).toBeVisible();
});

// The resting spot is noted however many cards a change replaces: Back to a
// focused view puts its one card under the resting pointer, and no popover
// opens (audit of #73).
for (const reduced of [false, true]) {
  test(`Back to a focused view opens no popover on the card that lands under a resting pointer${reduced ? " (reduced motion)" : ""}`, async ({ page }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
    const { project, n } = await cameraProject("pop-back", ["lone", "pair p", "pair q"], [[1, 2]]);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    await expect(card(page, n[0])).toBeVisible();
    await page.waitForTimeout(500);
    const box = (await card(page, n[0]).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Unfocus from the panel: "lone" is unconnected, so it leaves the view.
    await panel(page).getByRole("button", { name: /clear focus/ }).click();
    await expect(page).not.toHaveURL(/focus=/);
    await expect(card(page, n[0])).toHaveCount(0);
    // Rest where "lone" was, then go Back: it lands under the pointer.
    await page.mouse.move(x, y, { steps: 5 });
    await page.waitForTimeout(200);
    await page.goBack();
    await expect(card(page, n[0])).toBeVisible();
    await nudgeThroughGlide(page, x, y);
    await settled(page);
    await expect.poll(() => isUnder(page, n[0], x, y), { message: "lone did not land under the pointer" }).toBe(true);
    await page.waitForTimeout(600);
    await expect(page.getByTestId("node-popover")).toHaveCount(0);
  });
}

// Two view changes in quick succession: the first one's arriving card keeps
// fading in rather than snapping to full opacity when the second lands.
test("a second view change mid-fade keeps the first one's arriving cards fading", async ({ page }) => {
  await page.goto(`${state.baseURL}/projects/${slug}`);
  await expect(card(page, g.a)).toBeVisible();
  await page.waitForTimeout(500);
  await recordArrival(page, g.f, g.a);
  await page.getByLabel("show done").check();
  await page.waitForTimeout(100);
  await page.getByLabel("show unconnected").check();
  await expect(card(page, g.e)).toBeVisible();
  const samples = await recordedArrival(page);
  const early = samples.filter((s) => s.t < 200);
  expect(early.length).toBeGreaterThan(0);
  expect(Math.max(...early.map((s) => s.arriving)), "the first change's arriving card snapped to full opacity").toBeLessThan(0.99);
  expect(samples[samples.length - 1].arriving).toBe(1);
});

// While cards or the camera move, popovers wait: a deliberate hover during
// the motion opens once everything stops, at the card's resting place, and
// never mid-move (audits of #73).

// The popover sits just below its card, or just above it near the bottom.
async function expectPlacedAt(page: Page, n: Filed): Promise<void> {
  const c = (await card(page, n).boundingBox())!;
  const p = (await page.getByTestId("node-popover").locator("xpath=ancestor::*[@role='tooltip']").boundingBox())!;
  const below = Math.abs(p.y - (c.y + c.height + 6)) < 2;
  const above = Math.abs(p.y + p.height - (c.y - 6)) < 2;
  expect(below || above, "the popover isn't placed at its card's resting place").toBe(true);
}

// Both tests below watch from inside the page rather than polling from the
// test, since a slow runner can stretch a poll until the motion has ended
// between two reads (console#102). One MutationObserver sees the canvas's
// .graph-animating class and the popover alike, and reads its records in
// the order they happened, logging each popover's arrival with the time
// and whether a glide was running at that moment.
type PopoverLog = { opened: { t: number; gliding: boolean }[] };
type Recorded = { __popovers: PopoverLog; __zoom: { stopIn: (ms: number) => void; stopped: Promise<number> } };

async function recordPopovers(page: Page): Promise<void> {
  await page.evaluate(() => {
    const flow = document.querySelector(".react-flow")!;
    const log: PopoverLog = { opened: [] };
    (window as unknown as Recorded).__popovers = log;
    const animating = (cls: string | null) => (cls ?? "").split(/\s+/).includes("graph-animating");
    const isPopover = (n: Node) =>
      n instanceof Element && (n.matches('[data-testid="node-popover"]') || !!n.querySelector('[data-testid="node-popover"]'));
    new MutationObserver((records) => {
      const t = performance.now();
      // A class record carries the value from before it; the value after
      // it is the next one's before, or the class as it is now.
      const classes = records.filter((r) => r.type === "attributes" && r.target === flow);
      let gliding = classes.length ? animating(classes[0].oldValue) : flow.classList.contains("graph-animating");
      for (const r of records) {
        if (r.type === "attributes") {
          if (r.target !== flow) continue;
          const next = classes[classes.indexOf(r) + 1];
          gliding = next ? animating(next.oldValue) : flow.classList.contains("graph-animating");
        } else if ([...r.addedNodes].some(isPopover)) log.opened.push({ t, gliding });
      }
    }).observe(document.body, { childList: true, subtree: true, attributeFilter: ["class"], attributeOldValue: true });
  });
}

const popoverLog = (page: Page) => page.evaluate(() => (window as unknown as Recorded).__popovers);

// A long wheel gesture from inside the page: a wheel event at the pointer
// every 16ms until told to stop, taken from `phases` in order: each
// phase's wheel `count` times, the last one until the end (pinches in Mac
// terms, scaled as `pinch` does), at the phase's `at` if it has one. React Flow ends a wheel
// gesture on a 150ms timer that each event resets; the timer for our next
// event is set after it and falls due long before, so however the runner
// stalls, ours runs first and the gesture stays one. It starts beside the
// card on empty canvas; mid-gesture the pointer moves onto the card for
// real, and the gesture keeps going well past the popover's open delay.
// Returns when the last wheel was sent.
type Wheel = { deltaX?: number; deltaY: number; ctrlKey?: boolean };
type WheelPhase = { wheel: Wheel; count?: number; at?: { x: number; y: number } };
async function longWheelOverCard(page: Page, n: Filed, phases: WheelPhase[], before?: () => Promise<void>): Promise<number> {
  await before?.();
  const box = (await card(page, n).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const start = { x, y: box.y - 30 };
  await page.mouse.move(start.x, start.y, { steps: 3 });
  await recordPopovers(page);
  await page.evaluate(
    ({ start, phases, scale }) => {
      const phaseOf = (i: number): WheelPhase => {
        for (const p of phases) {
          if (p.count === undefined || i < p.count) return p;
          i -= p.count;
        }
        return phases[phases.length - 1];
      };
      let at = start;
      addEventListener("pointermove", (e) => (at = { x: e.clientX, y: e.clientY }), { capture: true, passive: true });
      let stopAt = Infinity;
      let wheels = 0;
      let done!: (lastWheel: number) => void;
      const stopped = new Promise<number>((r) => (done = r));
      const tick = () => {
        // Taken before the dispatch: React Flow arms its gesture-end timer
        // inside it, so the gesture ends no sooner than 150ms after this.
        const t = performance.now();
        const phase = phaseOf(wheels++);
        const w = phase.wheel;
        const p = phase.at ?? at;
        const deltaY = w.ctrlKey ? w.deltaY * scale : w.deltaY;
        document
          .elementFromPoint(p.x, p.y)!
          .dispatchEvent(new WheelEvent("wheel", { deltaX: w.deltaX ?? 0, deltaY, ctrlKey: !!w.ctrlKey, clientX: p.x, clientY: p.y, bubbles: true, cancelable: true }));
        if (t >= stopAt) done(t);
        else setTimeout(tick, 16);
      };
      (window as unknown as Recorded).__zoom = { stopIn: (ms) => (stopAt = performance.now() + ms), stopped };
      tick();
    },
    { start, phases, scale: await PINCH_SCALE(page) },
  );
  await page.waitForTimeout(50);
  await page.mouse.move(x, y, { steps: 3 });
  await page.evaluate(() => (window as unknown as Recorded).__zoom.stopIn(700));
  return page.evaluate(() => (window as unknown as Recorded).__zoom.stopped);
}

// The popover opened once the gesture ended, 150ms after its last wheel at
// the earliest, and never before.
async function expectOpenedAfter(page: Page, n: Filed, lastWheel: number, what: string): Promise<void> {
  await expect(page.getByTestId("node-popover")).toBeVisible();
  const { opened } = await popoverLog(page);
  expect(opened[0].t, `a popover opened mid-${what}`).toBeGreaterThanOrEqual(lastWheel + 150);
  await expectPlacedAt(page, n);
}

test("pointing at a card during a long zoom opens its popover only when the zoom ends", async ({ page }) => {
  const { project, n } = await cameraProject("pop-zoom", ["zoom a", "zoom b", "zoom c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  // A pinch (a plain wheel pans, console#119). Three full steps before the
  // pointer moves, then slight ones: the zoom is around the pointer, so
  // the card stays under it however many land.
  const last = await longWheelOverCard(page, n[1], [
    { wheel: { deltaY: -1.5, ctrlKey: true }, count: 3 },
    { wheel: { deltaY: -0.2, ctrlKey: true } },
  ]);
  await expectOpenedAfter(page, n[1], last, "zoom");
});

// console#119, audit M1: with panOnScroll, React Flow delays every move end
// by 150ms, so the end of a camera move the canvas made itself, or of the
// other wheel gesture kind, could land mid-gesture and let a popover open
// while the canvas still moved. The pans are slight (well under a card's
// height over the whole gesture), so the card stays under the pointer.
test("pointing at a card during a long pan started right after a zoom-button click opens its popover only when the pan ends", async ({ page }) => {
  const { project, n } = await cameraProject("pop-pan", ["pan a", "pan b", "pan c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  // The click from inside the page, then the card measured where the zoom
  // left it; the click's own move end is delayed 150ms, so the pan starts
  // inside it.
  const last = await longWheelOverCard(page, n[1], [{ wheel: { deltaY: 0.3 } }], () =>
    page.locator(".react-flow__controls-zoomin").evaluate((el) => (el as HTMLElement).click()),
  );
  await expectOpenedAfter(page, n[1], last, "pan");
});

test("pointing at a card during a pinch that turns into a pan opens its popover only when the pan ends", async ({ page }) => {
  const { project, n } = await cameraProject("pop-pinch-pan", ["pp a", "pp b", "pp c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  const last = await longWheelOverCard(page, n[1], [
    { wheel: { deltaY: -0.2, ctrlKey: true }, count: 20 },
    { wheel: { deltaY: 0.3 } },
  ]);
  await expectOpenedAfter(page, n[1], last, "gesture");
});

test("pointing at a card during a pan that turns into a pinch opens its popover only when the pinch ends", async ({ page }) => {
  const { project, n } = await cameraProject("pop-pan-pinch", ["pq a", "pq b", "pq c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  const last = await longWheelOverCard(page, n[1], [
    { wheel: { deltaY: 0.3 }, count: 20 },
    { wheel: { deltaY: -0.2, ctrlKey: true } },
  ]);
  await expectOpenedAfter(page, n[1], last, "gesture");
});

// Audit L8: only wheels on the canvas itself keep a gesture going; wheels
// over its panels (here the zoom-in button, which does nothing with one)
// don't, so a popover opens while they still come.
test("wheels over the zoom buttons don't keep a pan going", async ({ page }) => {
  const { project, n } = await cameraProject("pop-panel", ["pl a", "pl b", "pl c"], [[0, 1], [1, 2]]);
  await openCamera(page, project, n[0]);
  const button = (await page.locator(".react-flow__controls-zoomin").boundingBox())!;
  const onButton = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
  const last = await longWheelOverCard(page, n[1], [
    { wheel: { deltaY: 0.3 }, count: 3 },
    { wheel: { deltaY: 0.3 }, at: onButton },
  ]);
  await expect(page.getByTestId("node-popover")).toBeVisible();
  const { opened } = await popoverLog(page);
  expect(opened[0].t, "the popover waited for the wheels over the button").toBeLessThan(last);
});

test("pointing at a card as a glide starts opens its popover only when the glide ends", async ({ page }) => {
  // console#63's cut fixture: with "cut 2" brought to the middle, cutting
  // "cut 2 > cut 3" glides the chain's tail while "cut 2" stays put.
  const { project, n } = await cameraProject("pop-glide", ["cut 1", "cut 2", "cut 3", "cut 4", "pair 1", "pair 2"], [[0, 1], [1, 2], [2, 3], [4, 5]]);
  // The page's timers run on a clock the test holds (console#102). A glide
  // lasts 340ms and a card's popover opens 300ms after the pointer enters,
  // so a pointer that took more than 40ms to arrive would see a popover
  // free to open mid-glide open only after it, and prove nothing. Paused,
  // the clock moves only when the test steps it: the pointer arrives within
  // one step of the glide's start, however slow the runner.
  await page.clock.install();
  await openCamera(page, project, n[0]);
  await bringToMiddle(page, n[1], false);
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 12, { steps: 3 });
  const box = (await card(page, n[1]).boundingBox())!;
  await recordPopovers(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  unlink(project, n[1], n[2]);
  await refetch(page);
  // Step the clock until the glide starts: the refetch and the layout wait
  // on the page's timers.
  const gliding = () => page.evaluate(() => !!document.querySelector(".graph-animating"));
  await expect
    .poll(async () => {
      if (await gliding()) return true;
      await page.clock.runFor(16);
      return gliding();
    }, { timeout: 20000, intervals: [0] })
    .toBe(true);
  // The glide has run at most one step; point at "cut 2" now.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
  // Past the card's open delay (delay={300} in GraphCanvas.tsx), the glide
  // still runs: the class appeared within one 16ms step of the glide's
  // start, and it lasts GRAPH_ANIMATION_MS (340), so it ends no sooner than
  // 324ms from now. None opens.
  await page.clock.runFor(310);
  expect(await gliding(), "the glide ended before the popover's open delay").toBe(true);
  // Then past the glide's end: it opens, at the card's resting place. The
  // class leaves in a React commit after the end timer, so wait for it.
  await page.clock.runFor(100);
  await expect.poll(gliding).toBe(false);
  await page.clock.resume();
  await expect(page.getByTestId("node-popover")).toBeVisible();
  expect((await popoverLog(page)).opened.filter((o) => o.gliding), "a popover opened mid-glide").toEqual([]);
  await expectPlacedAt(page, n[1]);
});

// The end of a glide notes where the pointer rests, and a deferred open
// checks the pointer is still on its card (fourth audit of #73). On the
// cut fixture with "cut 2" held in the middle, cutting "cut 2 > cut 3"
// glides "cut 3" a row down and two columns left: (-320, +88) on the
// canvas.
async function cutGlide(page: Page, tag: string) {
  const { project, n } = await cameraProject(tag, ["cut 1", "cut 2", "cut 3", "cut 4", "pair 1", "pair 2"], [[0, 1], [1, 2], [2, 3], [4, 5]]);
  await openCamera(page, project, n[0]);
  await bringToMiddle(page, n[1], false);
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 12, { steps: 3 });
  const zoom = await page.locator(".react-flow__viewport").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const c2 = (await card(page, n[1]).boundingBox())!;
  const c3 = (await card(page, n[2]).boundingBox())!;
  const start = async () => {
    unlink(project, n[1], n[2]);
    await refetch(page);
    await page.waitForFunction(() => !!document.querySelector(".graph-animating"), undefined, { polling: "raf", timeout: 20000 });
  };
  return {
    n,
    start,
    // "cut 3"'s center now, and where it will come to rest ("cut 2" doesn't move).
    c3Now: { x: c3.x + c3.width / 2, y: c3.y + c3.height / 2 },
    c3Later: { x: c2.x + c2.width / 2 - 320 * zoom, y: c2.y + c2.height / 2 + 88 * zoom },
  };
}

test("a card that glides under a pointer resting since mid-glide opens no popover", async ({ page }) => {
  const { n, start, c3Later } = await cutGlide(page, "pop-landing");
  await start();
  // Move to where "cut 3" will land, and rest there.
  await page.mouse.move(c3Later.x, c3Later.y, { steps: 2 });
  await settled(page);
  expect(await isUnder(page, n[2], c3Later.x, c3Later.y), "cut 3 did not land under the pointer").toBe(true);
  // A twitch within the tolerance: the browser's late hover update, made
  // deterministic.
  await page.mouse.move(c3Later.x + 1, c3Later.y);
  await page.mouse.move(c3Later.x, c3Later.y);
  await page.waitForTimeout(800);
  await expect(page.getByTestId("node-popover")).toHaveCount(0);
});

test("a deferred popover doesn't open on a card that glided away from the pointer", async ({ page }) => {
  const { start, c3Now } = await cutGlide(page, "pop-glided-away");
  await start();
  // Point at "cut 3" as it starts to glide away, and stay.
  await page.mouse.move(c3Now.x, c3Now.y, { steps: 2 });
  const popover = page.getByTestId("node-popover");
  const until = Date.now() + 900;
  while (Date.now() < until) {
    expect(await popover.count(), "a popover appeared for a card no longer under the pointer").toBe(0);
    await page.waitForTimeout(16);
  }
});

// Filter mode (console#12), in a project of its own:
//   epic ⊃ { b, c }
//   a ─► b ─► c      a ─► d      a ─► z (dropped)
// a: ui; b: ui, backend, a bug; c: a chore; d: backend, a bug.
test.describe("filter mode", () => {
  const fp = `${slug}-filter`;
  const f = {} as Record<"epic" | "a" | "b" | "c" | "d" | "z", Filed>;
  test.beforeAll(() => {
    skift(["project", "create", fp, "--slug", fp]);
    f.epic = create("filter epic", undefined, fp);
    f.a = create("alpha", undefined, fp);
    f.b = create("beta", f.epic, fp);
    f.c = create("gamma", f.epic, fp);
    f.d = create("delta", undefined, fp);
    f.z = create("zeta, dropped", undefined, fp);
    for (const [from, to] of [[f.a, f.b], [f.b, f.c], [f.a, f.d], [f.a, f.z]] as const) skift(["link", from.reference, to.reference, "-p", fp]);
    skift(["update", f.a.reference, "--label", "ui", "-p", fp]);
    skift(["update", f.b.reference, "--label", "ui", "--label", "backend", "--kind", "bug", "-p", fp]);
    skift(["update", f.c.reference, "--kind", "chore", "-p", fp]);
    skift(["update", f.d.reference, "--label", "backend", "--kind", "bug", "-p", fp]);
    skift(["drop", f.z.reference, "--reason", "no_longer_relevant", "-p", fp]);
    // A word found nowhere but this comment, for the text search (console#13).
    skift(["comment", f.c.reference, "seen near the marmalade, for project-graph.spec.ts", "-p", fp]);
    // A word found nowhere but this body, for body search (console#122).
    skift(["update", f.d.reference, "--body", "delta, near the quince, for project-graph.spec.ts", "-p", fp]);
  });

  const visit = async (page: Page, query = "") => {
    await page.goto(`${state.baseURL}/projects/${fp}${query}`);
    await expect(card(page, f.a).or(card(page, f.z)).first()).toBeVisible();
  };
  const filterPanel = (page: Page) => page.getByTestId("filter-panel");
  // A card's or box's dimmed flag, from its drawn element.
  const dimFlag = (page: Page, n: Filed) => card(page, n).locator("[data-dimmed]");
  async function expectDims(page: Page, lit: Filed[], dim: Filed[]) {
    for (const n of lit) await expect(dimFlag(page, n), `${n.reference} lit`).toHaveAttribute("data-dimmed", "false");
    for (const n of dim) await expect(dimFlag(page, n), `${n.reference} dimmed`).toHaveAttribute("data-dimmed", "true");
  }
  const all = () => [f.epic, f.a, f.b, f.c, f.d];

  test("Filter by label and close: non-hits dim in place, closing clears, reopening starts empty, Back restores", async ({ page }) => {
    await visit(page);
    await settled(page);
    // Where c sits in the layout (the camera may move: console#65 fits hits).
    const laidAt = () => card(page, f.c).evaluate((el) => (el as HTMLElement).style.transform);
    const before = await laidAt();
    await page.getByTestId("filter-toggle").click();
    await expect(filterPanel(page)).toBeVisible();
    // The button is an icon, named for what it opens; the match count sits
    // just under the panel's heading, above the controls.
    await expect(page.getByTestId("filter-toggle")).toHaveText("");
    await expect(page.getByTestId("filter-toggle")).toHaveAccessibleName("Find");
    const count = (await page.getByTestId("filter-count").boundingBox())!;
    expect(count.y).toBeLessThan((await page.getByTestId("filter-text").boundingBox())!.y);
    await pickLabel(page, "ui");
    // Cards without "ui" dim; b's epic box stays lit around its hit.
    await expectDims(page, [f.a, f.b, f.epic], [f.c, f.d]);
    await expect(page).toHaveURL(/[?&]filter=true/);
    await expect(page).toHaveURL(/[?&]labels=ui(&|$)/);
    // An edge with a dimmed end dims with it; one between hits doesn't.
    await expect(edge(page, f.b, f.c)).toHaveClass(/graph-dimmed/);
    await expect(edge(page, f.a, f.b)).not.toHaveClass(/graph-dimmed/);
    // Dimming lays nothing out again.
    expect(await laidAt()).toBe(before);

    await page.getByTestId("filter-close").click();
    await expect(filterPanel(page)).toHaveCount(0);
    await expectDims(page, all(), []);
    await expect(page).not.toHaveURL(/labels=|filter=/);

    // Reopening doesn't bring the filter back (console#126).
    await page.getByTestId("filter-toggle").click();
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("find-chip-labels-ui")).toHaveCount(0);
    await expectDims(page, all(), []);

    // Back past the reopening returns to the filter as it was before closing.
    await page.goBack();
    await expect(filterPanel(page)).toHaveCount(0);
    await page.goBack();
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("find-chip-labels-ui")).toHaveAttribute("data-mode", "include");
    await expectDims(page, [f.a, f.b, f.epic], [f.c, f.d]);
  });

  test("excluding a kind dims exactly the nodes of that kind", async ({ page }) => {
    await visit(page, "?filter=1");
    const bug = page.getByTestId("filter-kind-bug");
    await bug.click();
    await expect(bug).toHaveAttribute("data-mode", "include");
    await bug.click();
    await expect(bug).toHaveAttribute("data-mode", "exclude");
    await expect(page).toHaveURL(/[?&]kind=-bug(&|$)/);
    await expectDims(page, [f.epic, f.a, f.c], [f.b, f.d]);
    await bug.click();
    await expect(bug).toHaveAttribute("data-mode", "off");
    await expectDims(page, all(), []);
  });

  test("opening filter mode keeps the focus and searches what is shown (console#132)", async ({ page }) => {
    await visit(page, `?focus=${f.b.number}`);
    await expect(card(page, f.d)).toHaveCount(0);
    await page.getByTestId("filter-toggle").click();
    await expect(filterPanel(page)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.b.number}(&|$)`));
    await expect(card(page, f.d)).toHaveCount(0);
  });

  test("Focusing a hit keeps filter mode and its filter, applied inside the focus's neighborhood", async ({ page }) => {
    await visit(page, "?filter=1&labels=ui");
    await expectDims(page, [f.a, f.b], [f.c, f.d]);
    await card(page, f.b).click();
    await expect(page).toHaveURL(new RegExp(`focus=${f.b.number}`));
    await expect(page).toHaveURL(/[?&]filter=true/);
    await expect(page).toHaveURL(/[?&]labels=ui(&|$)/);
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("node-detail")).toBeVisible();
    // d is outside b's neighborhood; c, inside it, is no hit.
    await expect(card(page, f.d)).toHaveCount(0);
    await expectDims(page, [f.a, f.b, f.epic], [f.c]);
  });

  test("reset clears every control and un-dims everything", async ({ page }) => {
    await visit(page, "?filter=1&labels=ui&labelsMode=all&kind=-chore&state=ready&priority=p2&gate=none&epic=-1&q=al&qBody=false&qComments=1");
    await expect(page.locator('[data-dimmed="true"]').first()).toBeVisible();
    await page.getByTestId("filter-reset").click();
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    // Reset puts the search's sources back to their defaults: body on, comments off.
    await expect(page.getByTestId("filter-text-body")).toBeChecked();
    await expect(page.getByTestId("filter-text-comments")).not.toBeChecked();
    await expect(filterPanel(page).locator('[data-mode="include"], [data-mode="exclude"]')).toHaveCount(0);
    await expect(page.getByTestId("filter-gate-any")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("filter-labelsMode-any")).toHaveAttribute("aria-pressed", "true");
    await expectDims(page, all(), []);
    const params = [...new URL(page.url()).searchParams.keys()];
    expect(params).toEqual(["filter"]);
  });

  // console#128: Epic picks from the Labels dropdown, by number or title.
  const epicInput = (page: Page) => page.getByTestId("filter-epic-input");
  const epicOption = (page: Page) => page.getByTestId("filter-epic-list").locator(`[data-value="${f.epic.number}"]`);
  const epicOptions = (page: Page) => page.getByTestId("filter-epic-list").getByRole("option").evaluateAll((els) => els.map((e) => e.getAttribute("data-value")));

  test("Epic: typing its title or number lists it; picking it writes epic=N and shows its chip, whose X clears it", async ({ page }) => {
    await visit(page, "?filter=1");
    const name = `#${f.epic.number} filter epic`;
    await epicInput(page).click();
    await epicInput(page).fill("filter");
    await expect.poll(() => epicOptions(page)).toEqual([String(f.epic.number)]);
    await expect(epicOption(page)).toHaveAttribute("aria-label", `${name}, 2 nodes, not filtered`);
    await expect(epicOption(page)).toContainText(name);
    await epicInput(page).fill(`#${f.epic.number}`);
    await expect.poll(() => epicOptions(page)).toEqual([String(f.epic.number)]);
    await epicOption(page).click();
    await expect(page).toHaveURL(new RegExp(`[?&]epic=${f.epic.number}(&|$)`));
    await epicInput(page).press("Escape");
    const chip = page.getByTestId(`find-chip-epic-${f.epic.number}`);
    await expect(chip).toContainText(name);
    await expect(chip).toHaveAttribute("data-mode", "include");
    await expectDims(page, [f.epic, f.b, f.c], [f.a, f.d]);
    await page.getByRole("button", { name: `Remove epic ${name}` }).click();
    await expect(page).not.toHaveURL(/[?&]epic=/);
    await expect(chip).toHaveCount(0);
    await expectDims(page, all(), []);
  });

  test("Epic: an option's exclude control writes epic=-N, and the epic and everything under it dim", async ({ page }) => {
    await visit(page, "?filter=1");
    await epicInput(page).click();
    await epicOption(page).getByTestId("filter-epic-exclude").click();
    await expect(page).toHaveURL(new RegExp(`[?&]epic=-${f.epic.number}(&|$)`));
    await expect(epicOption(page)).toHaveAttribute("data-mode", "exclude");
    await epicInput(page).press("Escape");
    await expect(page.getByTestId(`find-chip-epic-${f.epic.number}`)).toHaveAttribute("data-mode", "exclude");
    await expectDims(page, [f.a, f.d], [f.epic, f.b, f.c]);
  });

  test("typing searches titles, reaching the URL without adding history", async ({ page }) => {
    await visit(page, "?filter=1");
    const length = await page.evaluate(() => history.length);
    await page.getByTestId("filter-text").pressSequentially("gamma", { delay: 40 });
    await expect(page).toHaveURL(/[?&]q=gamma(&|$)/);
    await expectDims(page, [f.c, f.epic], [f.a, f.b, f.d]);
    expect(await page.evaluate(() => history.length)).toBe(length);
    // Spaces survive the round trip through the address.
    await page.getByTestId("filter-text").fill("gam ma");
    await expect(page).toHaveURL(/[?&]q=gam(\+|%20)ma(&|$)/);
    await expect(page.getByTestId("filter-text")).toHaveValue("gam ma");
  });

  test("text search includes bodies by default: Include: Body on, Comments off, and no qBody in the URL (console#122)", async ({ page }) => {
    await visit(page, "?filter=1");
    const row = filterPanel(page).getByRole("group", { name: "Include" });
    await expect(row).toContainText("Include:");
    // Each checkbox reads as just its source, and is named for what it includes.
    await expect(row.getByRole("checkbox", { name: "Include body" })).toBeChecked();
    await expect(row.getByRole("checkbox", { name: "Include comments" })).not.toBeChecked();
    await expect(page.getByTestId("filter-text-body")).toBeChecked();
    await expect(page.getByTestId("filter-text-comments")).not.toBeChecked();
    await expect(page.getByTestId("filter-text")).toHaveAttribute("placeholder", "search titles and bodies…");
    await expect(page.getByTestId("filter-count")).toHaveText("Nothing is filtered: choose a value, or type to search titles and bodies.");
    // "quince" is only in delta's body: it matches with no other change.
    await page.getByTestId("filter-text").fill("quince");
    await expect(page).toHaveURL(/[?&]q=quince(&|$)/);
    await expectDims(page, [f.d], [f.epic, f.a, f.b, f.c]);
    expect(new URL(page.url()).searchParams.has("qBody")).toBe(false);
  });

  test("unchecking Body writes qBody=false, a body-only word stops matching, and a reload keeps it off (console#122)", async ({ page }) => {
    await visit(page, "?filter=1&q=quince");
    await expectDims(page, [f.d], [f.epic, f.a, f.b, f.c]);
    await page.getByTestId("filter-text-body").uncheck();
    await expect(page).toHaveURL(/[?&]qBody=false(&|$)/);
    await expectDims(page, [], all());
    // The placeholder says what is searched now: titles alone.
    await expect(page.getByTestId("filter-text")).toHaveAttribute("placeholder", "search titles…");
    await page.getByTestId("filter-text").fill("");
    await expect(page.getByTestId("filter-count")).toHaveText("Nothing is filtered: choose a value, or type to search titles.");
    await page.getByTestId("filter-text").fill("quince");
    await expect(page).toHaveURL(/[?&]q=quince(&|$)/);
    await page.reload();
    await expect(card(page, f.a)).toBeVisible();
    await expect(page.getByTestId("filter-text-body")).not.toBeChecked();
    await expect(page).toHaveURL(/[?&]qBody=false(&|$)/);
    await expectDims(page, [], all());
    // An older link's qBody=true opens with body search on.
    await visit(page, "?filter=1&q=quince&qBody=true");
    await expect(page.getByTestId("filter-text-body")).toBeChecked();
    await expectDims(page, [f.d], [f.epic, f.a, f.b, f.c]);
    // The address keeps the old param until the next edit rewrites it.
    await expect(page).toHaveURL(/[?&]qBody=true(&|$)/);
    await page.getByTestId("filter-text-comments").check();
    await expect(page).toHaveURL(/[?&]qComments=true/);
    await expect(page).not.toHaveURL(/qBody/);
  });

  test('"/" opens filter mode with the cursor in the text box, Escape closes it, and "/" typed in a field is just text', async ({ page }) => {
    await visit(page);
    const find = page.getByPlaceholder("focus #…");
    await find.click();
    await page.keyboard.press("/");
    await expect(find).toHaveValue("/");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/filter=/);
  });

  test("a filter that includes dropped draws dropped nodes, with show done off", async ({ page }) => {
    await visit(page, "?filter=1&state=dropped");
    await expect(card(page, f.z)).toBeVisible();
    await expectDims(page, [f.z], [f.a, f.b, f.c, f.d, f.epic]);
    await expect(page.getByTestId("filter-count")).toHaveText("1 of 6 drawn match");
  });

  test("on a phone the button is absent, a filter link still applies, and its chip clears it", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await visit(page, "?labels=ui");
    // Rendered, but hidden below md along with the side panel.
    await expect(page.getByTestId("filter-toggle")).toHaveCount(1);
    await expect(page.getByTestId("filter-toggle")).toBeHidden();
    await expectDims(page, [f.a, f.b, f.epic], [f.c, f.d]);
    const chip = page.getByTestId("filter-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Filtered · 2 matches");
    await chip.getByRole("button", { name: "clear" }).click();
    await expect(chip).toHaveCount(0);
    await expect(page).not.toHaveURL(/labels=/);
    await expectDims(page, all(), []);
  });
  test("opening filter mode keeps a filter the link already applies", async ({ page }) => {
    await visit(page, "?labels=ui");
    await expectDims(page, [f.a, f.b], [f.c, f.d]);
    await page.getByTestId("filter-toggle").click();
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("find-chip-labels-ui")).toHaveAttribute("data-mode", "include");
    await expect(page).toHaveURL(/[?&]labels=ui(&|$)/);
    await expectDims(page, [f.a, f.b], [f.c, f.d]);
  });

  test("Back mid-typing drops the pending text rather than writing it into the entry Back lands on", async ({ page }) => {
    await visit(page, "?filter=1");
    await pickLabel(page, "ui");
    await expect(page).toHaveURL(/labels=ui/);
    await page.getByTestId("filter-text").fill("alpha");
    await page.goBack();
    await expect(page).not.toHaveURL(/labels=ui/);
    await page.waitForTimeout(600);
    await expect(page).not.toHaveURL(/q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
  });

  for (const how of ["close", "Escape"] as const) {
    test(`leaving filter mode by ${how} mid-typing keeps the text for Back, and reopening starts empty`, async ({ page }) => {
      await visit(page, "?filter=1");
      await page.getByTestId("filter-text").fill("gamma");
      if (how === "close") await page.getByTestId("filter-close").click();
      else await page.keyboard.press("Escape");
      await expect(filterPanel(page)).toHaveCount(0);
      await page.waitForTimeout(600);
      // The pending write never comes back to reopen filter mode.
      await expect(page).not.toHaveURL(/filter=|q=/);
      await page.goBack();
      await expect(page).toHaveURL(/[?&]q=gamma(&|$)/);
      await expect(page.getByTestId("filter-text")).toHaveValue("gamma");
      // Typing again, then leaving and reopening: the text box is empty,
      // the text that waited in its debounce dropped (console#126).
      await page.getByTestId("filter-text").fill("delta");
      if (how === "close") await page.getByTestId("filter-close").click();
      else await page.keyboard.press("Escape");
      await expect(filterPanel(page)).toHaveCount(0);
      await page.getByTestId("filter-toggle").click();
      await expect(page.getByTestId("filter-text")).toHaveValue("");
      await page.waitForTimeout(600);
      await expect(page).not.toHaveURL(/[?&]q=/);
      await expect(page.getByTestId("filter-text")).toHaveValue("");
    });
  }

  // The user's report (console#126): a facet from an earlier search hid
  // every hit of a new one.
  for (const how of ["close", "Escape"] as const) {
    test(`closing by ${how} clears the whole filter: reopening starts empty and a new word matches across every kind; Back restores the earlier search`, async ({ page }) => {
      await visit(page, "?filter=1");
      await page.getByTestId("filter-text").fill("x");
      await page.getByTestId("filter-kind-bug").click();
      await expect(page).toHaveURL(/[?&]kind=bug(&|$)/);
      await expect(page).toHaveURL(/[?&]q=x(&|$)/);
      if (how === "close") await page.getByTestId("filter-close").click();
      else await page.keyboard.press("Escape");
      await expect(filterPanel(page)).toHaveCount(0);
      await expect(page).not.toHaveURL(/filter=|q=|kind=/);

      // Back is the earlier search as it was before closing.
      await page.goBack();
      await expect(filterPanel(page)).toBeVisible();
      await expect(page).toHaveURL(/[?&]kind=bug(&|$)/);
      await expect(page.getByTestId("filter-text")).toHaveValue("x");
      await expect(page.getByTestId("filter-kind-bug")).toHaveAttribute("data-mode", "include");

      // Forward to the closed project, and reopen: it starts empty.
      await page.goForward();
      await expect(filterPanel(page)).toHaveCount(0);
      await page.getByTestId("filter-toggle").click();
      await expect(filterPanel(page)).toBeVisible();
      await expect(page.getByTestId("filter-text")).toHaveValue("");
      await expect(filterPanel(page).locator("[data-mode]:not([data-mode='off'])")).toHaveCount(0);
      expect([...new URL(page.url()).searchParams.keys()]).toEqual(["filter"]);

      // gamma is a chore: the earlier bug facet would have hidden it.
      await page.getByTestId("filter-text").fill("gamma");
      await expect(page).toHaveURL(/[?&]q=gamma(&|$)/);
      await expect(page).not.toHaveURL(/[?&]kind=/);
      await expectDims(page, [f.c], [f.a, f.b, f.d]);
    });
  }

  test("Escape during text composition, or already used, leaves filter mode open", async ({ page }) => {
    await visit(page, "?filter=1");
    const text = page.getByTestId("filter-text");
    await text.click();
    await text.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
    await page.evaluate(() => {
      const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      e.preventDefault();
      document.body.dispatchEvent(e);
    });
    await page.waitForTimeout(200);
    await expect(filterPanel(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
  });

  test("focusing a card mid-typing writes the text first: the focus keeps it, and Back is the search with it", async ({ page }) => {
    await visit(page, "?filter=1");
    await page.getByTestId("filter-text").fill("gamma");
    await card(page, f.a).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.a.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=gamma(&|$)/);
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=gamma(&|$)/);
    await expect(page.getByTestId("filter-text")).toHaveValue("gamma");
  });

  test("a link carrying both filter mode and a focus draws the focus's neighborhood, filtered", async ({ page }) => {
    await visit(page, `?filter=1&focus=${f.c.number}&labels=ui`);
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("node-detail")).toContainText("gamma");
    await expect(card(page, f.d)).toHaveCount(0);
    await expect(page.getByText("waits on", { exact: true })).toBeVisible();
  });

  test("coming back to filter mode by Back doesn't take the cursor; an explicit open does", async ({ page }) => {
    await visit(page);
    await page.getByTestId("filter-toggle").click();
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.getByTestId("filter-close").click();
    await expect(filterPanel(page)).toHaveCount(0);
    await page.goBack();
    await expect(filterPanel(page)).toBeVisible();
    await page.waitForTimeout(200);
    await expect(page.getByTestId("filter-text")).not.toBeFocused();
  });

  test('"/" opens filter mode with a checkbox focused; Cmd/Ctrl+F does not', async ({ page }) => {
    await visit(page);
    // A guard for later: no handler here looks at "f" today, and the
    // browser's find must stay the browser's.
    await page.keyboard.press("ControlOrMeta+f");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.getByLabel("show done").focus();
    await page.keyboard.press("/");
    await expect(filterPanel(page)).toBeVisible();
  });

  test("a filter that brings closed nodes in refits the camera, as show done does", async ({ page }) => {
    await visit(page, "?filter=1");
    await settled(page);
    // Pan everything off screen, so only a refit brings it back.
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await scrollPan(page, { x: pane.x + 40, y: pane.y + pane.height - 40 }, pane.width - 50, -(pane.height - 50));
    await settled(page);
    expect(await within(card(page, f.a), page.locator(".react-flow__pane"))).toBe(false);
    await page.getByTestId("filter-state-dropped").click();
    await expect(card(page, f.z)).toBeVisible();
    await settled(page);
    expect(await within(card(page, f.z), page.locator(".react-flow__pane"))).toBe(true);
  });

  test("Kind and State chips show an icon and a count, with the name in the tooltip and the accessible name", async ({ page }) => {
    await visit(page, "?filter=1");
    for (const group of ["kind", "state"]) {
      const chips = page.getByTestId(new RegExp(`^filter-${group}-`));
      await expect(chips.first()).toBeVisible();
      for (const chip of await chips.all()) {
        const value = (await chip.getAttribute("data-testid"))!.slice(`filter-${group}-`.length);
        // An icon and the count: no name on view.
        await expect(chip.locator("svg")).toHaveCount(1);
        await expect(chip).toHaveText(/^\d+$/);
        await expect(chip, `${value}'s tooltip`).toHaveAttribute("title", new RegExp(`^${value} \\(`));
        await expect(chip).toHaveAccessibleName(new RegExp(`^${value}, \\d+ nodes?, `));
      }
    }
    // A state's icon is the canvas's, in its color.
    await expect(page.getByTestId("filter-state-blocked").locator('svg[data-state="blocked"]')).toHaveClass(/text-state-blocked/);
    // Other groups still name their values.
    await expect(page.getByTestId("filter-priority-p2")).toHaveText(/^P2\d+$/);
    // Excluded, an icon chip still reads so: the minus, and its tooltip.
    const bug = page.getByTestId("filter-kind-bug");
    await bug.click();
    await bug.click();
    await expect(bug).toHaveAttribute("data-mode", "exclude");
    await expect(bug).toHaveText(/^−\d+$/);
    await expect(bug).toHaveAttribute("title", "bug (excluded: click to clear)");
  });

  // console#121: no node here is claimed or p0, and none is a spike.
  test("State and Priority offer every value, a 0 count dimmed yet clickable", async ({ page }) => {
    await visit(page, "?filter=1");
    const claimed = page.getByTestId("filter-state-claimed");
    const p0 = page.getByTestId("filter-priority-p0");
    for (const chip of [claimed, p0]) {
      await expect(chip).toBeVisible();
      await expect(chip).toHaveText(/0$/);
      await expect(chip).toHaveAttribute("data-empty", "true");
    }
    await expect(page.getByTestId(/^filter-state-/)).toHaveCount(7);
    await expect(page.getByTestId(/^filter-priority-/)).toHaveCount(5);
    // A carried value reads as it did.
    await expect(page.getByTestId("filter-state-ready")).not.toHaveAttribute("data-empty");

    await claimed.click();
    await expect(page).toHaveURL(/[?&]state=claimed(&|$)/);
    await expect(claimed).toHaveAttribute("data-mode", "include");
    await expect(page.getByTestId("filter-count")).toHaveText(/^0 of \d+ drawn match/);
    await expectDims(page, [], all());
  });

  test("Kind offers task, bug, spike and chore even with no node of that kind", async ({ page }) => {
    await visit(page, "?filter=1");
    for (const k of ["task", "bug", "spike", "chore"]) await expect(page.getByTestId(`filter-kind-${k}`)).toBeVisible();
    await expect(page.getByTestId("filter-kind-spike")).toHaveAccessibleName(/^spike, 0 nodes, /);
    await expect(page.getByTestId("filter-kind-spike")).toHaveAttribute("data-empty", "true");
    await expect(page.getByTestId("filter-kind-bug")).toHaveAccessibleName(/^bug, 2 nodes, /);
  });

  test("each chip names its state to assistive technology", async ({ page }) => {
    await visit(page, "?filter=1");
    const bug = page.getByTestId("filter-kind-bug");
    await expect(bug).toHaveAccessibleName("bug, 2 nodes, not filtered");
    await expect(bug).toHaveAttribute("aria-pressed", "false");
    await bug.click();
    await expect(bug).toHaveAccessibleName("bug, 2 nodes, included");
    await expect(bug).toHaveAttribute("aria-pressed", "true");
    await bug.click();
    await expect(bug).toHaveAccessibleName("bug, 2 nodes, excluded");
    await expect(bug).toHaveAttribute("aria-pressed", "mixed");
  });
  test("reset mid-typing clears the text that hadn't reached the URL yet", async ({ page }) => {
    await visit(page, "?filter=1");
    await page.getByTestId("filter-text").fill("gam");
    await page.getByTestId("filter-reset").click();
    await page.waitForTimeout(600);
    await expect(page).not.toHaveURL(/q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
  });

  test("closing a link that carried filter mode and a focus keeps the focus", async ({ page }) => {
    await visit(page, `?filter=1&focus=${f.c.number}&labels=ui`);
    await expect(card(page, f.d)).toHaveCount(0);
    await page.getByTestId("filter-close").click();
    await expect(filterPanel(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/filter=|labels=/);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.c.number}(&|$)`));
    await expect(page.getByTestId("node-detail")).toContainText("gamma");
  });

  test('"/" does nothing on a phone, where filter mode has no panel', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await visit(page);
    await page.keyboard.press("/");
    await page.waitForTimeout(200);
    await expect(page).not.toHaveURL(/filter=/);
  });

  // Every GetNode the page sends, by the view it asks for (comments come
  // only with VIEW_FULL), and how many are still in flight. The transport is
  // binary protobuf, so each request is decoded.
  function watchReads(page: Page) {
    const reads = { views: [] as View[], inFlight: 0, full: () => reads.views.filter((v) => v === View.FULL).length };
    const isGetNode = (r: { url(): string }) => r.url().endsWith("/skift.v1.GraphService/GetNode");
    page.on("request", (request) => {
      if (!isGetNode(request)) return;
      reads.inFlight++;
      const body = request.postDataBuffer();
      if (body) reads.views.push(fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view);
    });
    page.on("requestfinished", (r) => void (isGetNode(r) && reads.inFlight--));
    page.on("requestfailed", (r) => void (isGetNode(r) && reads.inFlight--));
    return reads;
  }
  test("a word only in a comment finds its node while comments are included, and the full reads stop once they're not", async ({ page }) => {
    const reads = watchReads(page);
    await visit(page, "?filter=1&q=marmalade");
    // Comments aren't searched yet, so nothing matches, and none was read.
    await expectDims(page, [], all());
    expect(reads.full()).toBe(0);

    await page.getByTestId("filter-text-comments").check();
    await expect(page).toHaveURL(/[?&]qComments=true/);
    // gamma's comment holds the word; its epic box stays lit around it.
    await expectDims(page, [f.c, f.epic], [f.a, f.b, f.d]);
    expect(reads.full()).toBeGreaterThan(0);

    await page.getByTestId("filter-text-comments").uncheck();
    await expect(page).not.toHaveURL(/qComments/);
    await expectDims(page, [], all());
    // The full read lost its watcher: when skift's stream brings a change
    // to the project (console#42), only edges are read again. (Changed and
    // changed back, so the fixture ends as it began.)
    await expect.poll(() => reads.inFlight).toBe(0);
    reads.views.length = 0;
    skift(["update", f.d.reference, "--priority", "p3", "-p", fp]);
    await expect(card(page, f.d).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p3");
    skift(["update", f.d.reference, "--priority", "p2", "-p", fp]);
    await expect(card(page, f.d).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p2");
    await expect.poll(() => reads.inFlight).toBe(0);
    expect(reads.views.length).toBeGreaterThan(0);
    expect(reads.full()).toBe(0);
  });

  test("with nothing to search, including comments reads nothing in full", async ({ page }) => {
    const reads = watchReads(page);
    await visit(page, "?filter=1&qComments=1");
    await expect(page.getByTestId("filter-text-comments")).toBeChecked();
    await expect.poll(() => reads.views.length).toBeGreaterThan(0);
    await expect.poll(() => reads.inFlight).toBe(0);
    expect(reads.full()).toBe(0);

    await page.getByTestId("filter-text").fill("marmalade");
    await expect.poll(reads.full).toBeGreaterThan(0);
    await expectDims(page, [f.c, f.epic], [f.a, f.b, f.d]);
  });

  test("a node filed with a comment in one write is found by a comment search on its own", async ({ page }) => {
    // Its own project, so the fixture's counts don't change. One patch files
    // the node, links it, and comments on it: the comment read runs with
    // the graph's nodes from before the node arrived.
    const { project, n } = await cameraProject("live-comment", ["comment a", "comment b"], [[0, 1]]);
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=zanzibar&qComments=1`);
    await expect(card(page, n[0])).toBeVisible();
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveText("0 of 2 drawn match");

    const out = execFileSync("skift", ["patch", "apply", "-", "--view", "summary", "--socket", state.skiftSocket, "-o", "json"], {
      input: JSON.stringify({
        project,
        ops: [
          { create_node: { alias: "late", title: "filed with a comment", body: "for project-graph.spec.ts" } },
          { add_edge: { from: n[1].reference, to: "late" } },
          { add_comment: { node: "late", body: "spotted in zanzibar, for project-graph.spec.ts" } },
        ],
      }),
    }).toString();
    const applied = JSON.parse(out) as { nodes: { id: string; reference: string }[]; aliases: Record<string, string> };
    const late = applied.nodes.find((x) => x.reference === applied.aliases.late)!;
    await expect(count).toHaveText("1 of 3 drawn match", { timeout: 5000 });
    await expect(page.getByTestId(`rf__node-${late.id}`).locator("[data-dimmed]")).toHaveAttribute("data-dimmed", "false");
  });

  test("a new node whose comments can't be read is not read again and again", async ({ page }) => {
    const { project, n } = await cameraProject("live-comment-fail", ["fail a", "fail b"], [[0, 1]]);
    let added: Filed | undefined;
    const reads = { forAdded: 0 };
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (added && req?.view === View.FULL && req.node === added.reference) {
        reads.forAdded++;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=zanzibar&qComments=1`);
    await expect(card(page, n[0])).toBeVisible();
    await expect(page.getByTestId("filter-count")).toHaveText("0 of 2 drawn match");

    added = create("filed, its comments unreadable", undefined, project);
    skift(["link", n[1].reference, added.reference, "-p", project]);
    await expect(card(page, added)).toBeAttached({ timeout: 5000 });
    await expect.poll(() => reads.forAdded, { timeout: 5000 }).toBeGreaterThan(0);
    // The reads the node's events ask for, each with its one retry, settle
    // within a few seconds; then they stop. A loop would read it about
    // twice a second for as long as the search is on.
    await page.waitForTimeout(4000);
    const settled = reads.forAdded;
    await page.waitForTimeout(4000);
    expect(reads.forAdded).toBe(settled);
  });

  test("changes in another project don't read a node whose comments can't be read again", async ({ page }) => {
    // console#138: the comment and result texts were refetched on every
    // event in the org, and a node they never covered was read at each.
    const { project, n } = await cameraProject("elsewhere-fail", ["away a", "away b"], [[0, 1]]);
    const elsewhere = await cameraProject("elsewhere-busy", ["busy"], []);
    let added: Filed | undefined;
    const reads = { forAdded: 0 };
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (added && req?.view === View.FULL && req.node === added.reference) {
        reads.forAdded++;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=zanzibar&qComments=1`);
    await expect(page.getByTestId("filter-count")).toHaveText("0 of 2 drawn match");

    added = create("filed, its comments unreadable", undefined, project);
    skift(["link", n[1].reference, added.reference, "-p", project]);
    await expect(card(page, added)).toBeAttached({ timeout: 5000 });
    await expect.poll(() => reads.forAdded, { timeout: 5000 }).toBeGreaterThan(0);
    await page.waitForTimeout(4000);
    const settled = reads.forAdded;
    // Another project changes, several times over the next few seconds.
    for (const p of ["p0", "p1", "p2", "p3", "p1", "p2"]) {
      skift(["update", elsewhere.n[0].reference, "--priority", p, "-p", elsewhere.project]);
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(1500);
    expect(reads.forAdded).toBe(settled);
  });

  test("a comment added to a node whose comment reads had failed is found without a reload, once it can be read", async ({ page }) => {
    // The other half of console#138: an event in the texts' own project
    // still reads them again. The node it names is one the texts never
    // covered (each of its reads failed), so only the project, not the
    // node, can tell that the texts are owed a read.
    const { project, n } = await cameraProject("live-comment", ["quiet a", "quiet b"], [[0, 1]]);
    let added: Filed | undefined;
    let failing = true;
    const reads = { forAdded: 0 };
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (failing && added && req?.view === View.FULL && req.node === added.reference) {
        reads.forAdded++;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=wombat&qComments=1`);
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveText("0 of 2 drawn match");

    added = create("its comments unreadable, for now", undefined, project);
    skift(["link", n[1].reference, added.reference, "-p", project]);
    await expect(card(page, added)).toBeAttached({ timeout: 5000 });
    await expect.poll(() => reads.forAdded, { timeout: 5000 }).toBeGreaterThan(0);
    // Its reads and their retry settle, failed.
    await page.waitForTimeout(4000);

    failing = false;
    skift(["comment", added.reference, "a wombat in a comment, for project-graph.spec.ts", "-p", project]);
    await expect(count).toHaveText("1 of 3 drawn match", { timeout: 5000 });
    await expect(dimFlagOf(page, added)).toHaveAttribute("data-dimmed", "false");
  });

  test("while the comments load, the count says it isn't final, and the graph's footer and canvas stay as they were", async ({ page }) => {
    // Hold each full read until the test lets it go, so the wait can be
    // checked as long as it lasts. The service is real; only its answers
    // are held back.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      if (body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL) await held;
      await route.continue();
    });
    await visit(page, "?filter=1&q=marmalade");
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveText("0 of 5 drawn match");
    await page.getByTestId("filter-text-comments").check();
    await expect(count).toHaveAttribute("data-texts", "loading");
    // Read once each, not retried: these hold while the comments are held.
    expect(await count.textContent()).toBe("Loading comments… 0 of 5 drawn match so far");
    expect(await panel(page).textContent()).toMatch(/read \d/);
    // Nor does the text's chip give a count it can't know.
    expect(await page.getByTestId("find-chip-text").textContent()).toBe("marmalade");
    await expect(card(page, f.a)).toBeVisible();
    await expect(count).toHaveAttribute("data-texts", "loading");

    release();
    await expect(count).toHaveText("1 of 5 drawn match");
    await expect(count).not.toHaveAttribute("data-texts");
    await expect(page.getByTestId("find-chip-text")).toHaveText("marmalade1");
  });

  test("turning comments on again reads them afresh, never reusing the read it stopped watching", async ({ page }) => {
    let hold = false;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      if (hold && body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL) await held;
      await route.continue();
    });
    await visit(page, "?filter=1&q=marmalade");
    const comments = page.getByTestId("filter-text-comments");
    const count = page.getByTestId("filter-count");
    await comments.check();
    await expect(count).toHaveText("1 of 5 drawn match");
    await comments.uncheck();
    await expect(count).toHaveText("0 of 5 drawn match");

    // The earlier read stopped polling when it lost its watcher; ticking
    // again waits for a new one instead of searching the old.
    hold = true;
    await comments.check();
    await expect(count).toHaveAttribute("data-texts", "loading");
    expect(await count.textContent()).toBe("Loading comments… 0 of 5 drawn match so far");
    release();
    await expect(count).toHaveText("1 of 5 drawn match");
  });

  test("a comment read that fails says so, and leaves the canvas and the panel alone", async ({ page }) => {
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      if (body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL) await route.abort();
      else await route.continue();
    });
    await visit(page, "?filter=1&q=marmalade");
    await page.getByTestId("filter-text-comments").check();
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveAttribute("data-texts", "failed", { timeout: 15_000 });
    await expect(count).toHaveText("Comments couldn't be read: 0 of 5 drawn match without them");
    // The graph's own read is untouched: the canvas, the panel and the
    // toggle that backs out are all still there.
    await expect(card(page, f.a)).toBeVisible();
    await expect(page.getByText("skift could not be read")).toHaveCount(0);
    await page.getByTestId("filter-text-comments").uncheck();
    await expect(count).toHaveText("0 of 5 drawn match");
    await expect(count).not.toHaveAttribute("data-texts");
  });

  test("a comment read that fails after one succeeded stops searching the old comments, and recovers", async ({ page }) => {
    let failing = false;
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      if (failing && body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL) await route.abort();
      else await route.continue();
    });
    await visit(page, "?filter=1&q=marmalade&qComments=1");
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveText("1 of 5 drawn match");
    await expectDims(page, [f.c, f.epic], [f.a, f.b, f.d]);

    // The next read fails. The comments it would have replaced stopped
    // being current, so they aren't searched: no hit, and the count says why.
    // A read goes out when skift's stream names a node (console#42): gamma
    // changes, and is changed back to recover.
    failing = true;
    skift(["update", f.c.reference, "--priority", "p3", "-p", fp]);
    await expect(count).toHaveText("Comments couldn't be read: 0 of 5 drawn match without them", { timeout: 15_000 });
    await expectDims(page, [], all());

    failing = false;
    skift(["update", f.c.reference, "--priority", "p2", "-p", fp]);
    await expect(count).toHaveText("1 of 5 drawn match", { timeout: 15_000 });
    await expectDims(page, [f.c, f.epic], [f.a, f.b, f.d]);
  });

  test("one failed read in full stops the attempt's other reads", async ({ page }) => {
    // The first full read fails; the rest of that attempt's reads are held
    // a moment, so they are still in flight when it does. The retry's reads
    // all go through.
    let first = true;
    const done = { finished: 0, failed: 0 };
    const isFull = (body: Buffer | null) => !!body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL;
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      if (!isFull(route.request().postDataBuffer())) return route.continue();
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 200));
        return route.abort();
      }
      await new Promise((r) => setTimeout(r, 1000));
      // The page may have given the request up meanwhile.
      await route.continue().catch(() => {});
    });
    page.on("requestfinished", (r) => void (r.url().endsWith("/GetNode") && isFull(r.postDataBuffer()) && done.finished++));
    page.on("requestfailed", (r) => void (r.url().endsWith("/GetNode") && isFull(r.postDataBuffer()) && done.failed++));

    await visit(page, "?filter=1&q=marmalade&qComments=1");
    await expect(page.getByTestId("filter-count")).toHaveText("1 of 5 drawn match", { timeout: 15_000 });
    // The project has six nodes (one dropped, not drawn). Only the retry's
    // six reads finished; the first attempt's other five were stopped.
    await expect.poll(() => done.failed).toBe(6);
    expect(done.finished).toBe(6);
  });

  // The comments read never feeds the canvas: the cards come from the
  // graph's own read, whatever the comments toggle does. A guard against a
  // design where the toggle swaps the graph's read for a full one, which
  // brought back an older read on unticking (console#13's first audit).
  test("turning comments off never brings back a read older than what was on screen", async ({ page }) => {
    const p = `${fp}-fresh`;
    skift(["project", "create", p, "--slug", p]);
    const kiwi = create("kiwi one", undefined, p);
    const lemon = create("lemon two", undefined, p);
    skift(["link", kiwi.reference, lemon.reference, "-p", p]);
    const reads = watchReads(page);
    const title = card(page, kiwi).getByTestId("card-title");

    // The graph loads, then comments are read beside it.
    await page.goto(`${state.baseURL}/projects/${p}?filter=1&q=kiwi`);
    await expect(title).toHaveText("kiwi one");
    await page.getByTestId("filter-text-comments").check();
    await expect(page.getByTestId("filter-count")).not.toHaveAttribute("data-texts");

    // The node changes while comments are being read.
    skift(["update", kiwi.reference, "--title", "kiwi renamed", "-p", p]);
    await expect(async () => {
      await refetch(page);
      await expect(title).toHaveText("kiwi renamed", { timeout: 1000 });
    }).toPass();

    // Record every title the card shows from here on.
    await card(page, kiwi).evaluate((el) => {
      const seen: string[] = [];
      (window as unknown as { seenTitles: string[] }).seenTitles = seen;
      const read = () => seen.push(el.querySelector('[data-testid="card-title"]')?.textContent ?? "");
      new MutationObserver(read).observe(el, { subtree: true, childList: true, characterData: true });
    });
    await page.getByTestId("filter-text-comments").uncheck();
    await expect.poll(() => reads.views.at(-1)).toBe(View.REFS);
    await expect.poll(() => reads.inFlight).toBe(0);
    await expect(title).toHaveText("kiwi renamed");
    const seen = await page.evaluate(() => (window as unknown as { seenTitles: string[] }).seenTitles);
    expect(seen).not.toContain("kiwi one");
  });

  test("searching a title word highlights it on the card, and a reference its node's, find-in-page style, until filter mode closes", async ({ page }) => {
    // The highlight is painted with the CSS Custom Highlight API: no element
    // wraps the match, so there is nothing to locate. The test reads the
    // registry instead: each range in the "graph-search" highlight, its text,
    // and the title and node it sits in. Its look is the stylesheet's
    // ::highlight(graph-search) rule, checked to be loaded and yellow.
    const painted = () =>
      page.evaluate(() =>
        [...(CSS.highlights.get("graph-search") ?? [])].map((r) => {
          const el = (r as Range).startContainer.parentElement;
          return {
            text: r.toString(),
            in: el?.closest("[data-testid]")?.getAttribute("data-testid"),
            node: el?.closest(".react-flow__node")?.getAttribute("data-id"),
          };
        }),
      );

    // Only hits are highlighted (console#84): a title holding one of two
    // terms isn't a hit, so "GAMM epic" boxes nothing, though gamma holds
    // "gamm" and the epic's title "epic".
    await visit(page, "?filter=1&q=GAMM%20epic");
    await expect(dimFlag(page, f.c)).toHaveAttribute("data-dimmed", "true");
    await expect.poll(painted).toEqual([]);
    await page.getByTestId("filter-text").fill("GAMM");
    await expect.poll(painted).toEqual([{ text: "gamm", in: "card-title", node: f.c.id }]);
    await page.getByTestId("filter-text").fill("epic");
    await expect.poll(painted).toEqual([{ text: "epic", in: "box-title", node: f.epic.id }]);
    const rule = await page.evaluate(() => {
      for (const sheet of document.styleSheets)
        for (const r of sheet.cssRules) if (r.cssText.startsWith("::highlight(graph-search)")) return r.cssText;
      return undefined;
    });
    expect(rule).toMatch(/background-color: (#fde047|rgb\(253, 224, 71\))/);

    // The card's markup is untouched: no element wraps the match, so the
    // title is still its own text and nothing else.
    const title = card(page, f.c).getByTestId("card-title");
    await expect(title).toHaveText("gamma");
    expect(await title.evaluate((el) => [...el.childNodes].map((c) => c.nodeName))).toEqual(["#text"]);

    // A term naming a node boxes that node's reference, whole, and nothing
    // else's; on an epic, the box header's.
    await page.getByTestId("filter-text").fill(`#${f.c.number}`);
    await expect.poll(painted).toEqual([{ text: `#${f.c.number}`, in: "card-reference", node: f.c.id }]);
    // A box shows its number alone (console#96); the term still names it.
    await page.getByTestId("filter-text").fill(f.epic.reference);
    await expect.poll(painted).toEqual([{ text: `#${f.epic.number}`, in: "box-reference", node: f.epic.id }]);

    await page.getByTestId("filter-close").click();
    await expect.poll(() => page.evaluate(() => CSS.highlights.has("graph-search"))).toBe(false);
  });

  // Highlights outside the canvas (console#85), read from the registry by
  // name, as the canvas's are: each range's text and the element it sits in.
  const marks = (page: Page, name: string) =>
    page.evaluate(
      (n) =>
        [...(CSS.highlights.get(n) ?? [])].map((r) => ({
          text: r.toString(),
          in: (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid"),
        })),
      name,
    );

  test("a hit's hover popover highlights the search in its title, and in its excerpt when bodies are searched", async ({ page }) => {
    await visit(page, "?filter=1&q=gamm&qBody=false");
    await card(page, f.c).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
    await expect.poll(() => marks(page, "popover-search")).toEqual([{ text: "gamm", in: "node-popover-title" }]);
    // A word only in the body: the card is a hit through its body, and the
    // popover's excerpt shows where.
    await page.mouse.move(5, 5);
    await expect(page.getByTestId("node-popover")).toHaveCount(0);
    await visit(page, "?filter=1&q=project-graph");
    await card(page, f.c).hover();
    await expect(page.getByTestId("node-popover-excerpt")).toBeVisible();
    await expect.poll(() => marks(page, "popover-search")).toEqual([{ text: "project-graph", in: "node-popover-excerpt" }]);
  });

  test("a dimmed card's hover popover shows no highlight", async ({ page }) => {
    // "GAMM epic": gamma holds one term, not both, so it is no hit.
    await visit(page, "?filter=1&q=GAMM%20epic");
    await expect(dimFlag(page, f.c)).toHaveAttribute("data-dimmed", "true");
    await card(page, f.c).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await marks(page, "popover-search")).toEqual([]);
  });

  test("a node focused from a search highlights it in the panel: the body only when bodies were searched", async ({ page }) => {
    await visit(page, "?filter=1&q=project-graph");
    await card(page, f.c).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.c.number}(&|$)`));
    // The search stays open (console#125), its text with it.
    await expect(page).toHaveURL(/[?&]filter=true/);
    await expect(page).toHaveURL(/[?&]q=project-graph/);
    await expect(card(page, f.c).locator("[data-dimmed]")).toHaveAttribute("data-dimmed", "false");
    await expect(page.getByTestId("node-body")).toBeVisible();
    await expect.poll(() => marks(page, "panel-search")).toEqual([{ text: "project-graph", in: "node-body" }]);
    // Back returns to the search, with no focus.
    await page.goBack();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page.getByTestId("node-detail")).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=project-graph/);

    // The same word with bodies not searched: gamma isn't a hit, so its
    // panel marks nothing, though its body holds the word.
    await visit(page, "?filter=1&q=project-graph&qBody=false");
    await card(page, f.c).click();
    await expect(page.getByTestId("node-body")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await marks(page, "panel-search")).toEqual([]);
  });

  test("a node focused from a search of comments highlights the word in its comment, only when comments are searched; a non-hit focused next marks nothing", async ({ page }) => {
    await visit(page, "?filter=1&q=marmalade&qComments=true");
    await expect(dimFlag(page, f.c)).toHaveAttribute("data-dimmed", "false");
    await card(page, f.c).click();
    await expect(page.getByTestId("node-comments")).toBeVisible();
    await expect.poll(() => marks(page, "panel-search")).toEqual([{ text: "marmalade", in: "comment-body" }]);
    // Focusing another node from the panel keeps the search; beta is no
    // hit, so its panel marks nothing.
    await openTab(page, "dependency");
    await panel(page).getByRole("button").filter({ hasText: "beta" }).first().click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.b.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=marmalade/);
    await expect.poll(() => marks(page, "panel-search")).toEqual([]);

    // Comments not searched: no highlight in them.
    await visit(page, "?filter=1&q=marmalade");
    await card(page, f.c).click();
    await openTab(page, "comments");
    await expect(page.getByTestId("node-comments")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await marks(page, "panel-search")).toEqual([]);
  });

  test("a term naming the node boxes its reference whole, in the popover and in the panel", async ({ page }) => {
    await visit(page, `?filter=1&q=%23${f.c.number}`);
    await card(page, f.c).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
    await expect.poll(() => marks(page, "popover-search")).toEqual([{ text: `#${f.c.number}`, in: "node-popover-reference" }]);
    await card(page, f.c).click();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect.poll(() => marks(page, "panel-search")).toEqual([{ text: `#${f.c.number}`, in: "node-reference" }]);
  });

  test("the search stays through every way of focusing, and the panel marks only a hit; a view toggle keeps it, clear focus keeps the search", async ({ page }) => {
    const titleMark = [{ text: "gamm", in: "node-title" }];
    // The popover's Open.
    await visit(page, "?filter=1&q=gamm&qBody=false");
    await card(page, f.c).hover();
    await page.getByTestId("node-popover-open").click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.c.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect.poll(() => marks(page, "panel-search")).toEqual(titleMark);
    // One focus, one history entry: Back is the search, with no focus.
    await page.goBack();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    // The "focus #" box, to a hit and to a node that isn't one.
    await visit(page, "?filter=1&q=gamm&qBody=false");
    await page.getByPlaceholder("focus #…").fill(String(f.c.number));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect.poll(() => marks(page, "panel-search")).toEqual(titleMark);
    await visit(page, "?filter=1&q=gamm&qBody=false");
    await page.getByPlaceholder("focus #…").fill(String(f.a.number));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.a.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(300);
    expect(await marks(page, "panel-search")).toEqual([]);
    // A dimmed card, matching the text but not another facet: no marks.
    await visit(page, "?filter=1&q=gamm&kind=-chore&qBody=false");
    await expect(dimFlag(page, f.c)).toHaveAttribute("data-dimmed", "true");
    await card(page, f.c).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${f.c.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(300);
    expect(await marks(page, "panel-search")).toEqual([]);
    // A view toggle keeps it; clear focus keeps the search, with no focus.
    await visit(page, "?filter=1&q=gamm&qBody=false");
    await card(page, f.c).click();
    await expect.poll(() => marks(page, "panel-search")).toEqual(titleMark);
    await page.getByLabel("show done").check();
    await expect(page).toHaveURL(/[?&]closed=true/);
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect.poll(() => marks(page, "panel-search")).toEqual(titleMark);
    await panel(page).getByRole("button", { name: /clear focus/ }).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=gamm/);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
  });
});

// console#133: the text box's debounce timer firing after closing has
// pushed its entry, before the text box unmounts and clears the timer. On
// a real clock that gap is too narrow to hit, so the page holds the timer
// and fires it from inside the close's pushState: exactly in the gap.
test.describe("a debounced text write landing during close (console#133)", () => {
  let project = "";
  test.beforeAll(() => {
    project = `${slug}-close-race`;
    skift(["project", "create", project, "--slug", project]);
    create("otter", undefined, project);
  });

  test("closing mid-typing, with the text box's timer firing after the close is pushed, stays closed and clean", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { holdText: boolean; heldFired: number };
      w.holdText = false;
      w.heldFired = 0;
      // While holdText is set, a 300 ms timer (the text box's debounce,
      // TEXT_DEBOUNCE_MS) is held rather than scheduled.
      const held = new Map<number, () => void>();
      let nextId = -1;
      const setTimeout = window.setTimeout.bind(window);
      const clearTimeout = window.clearTimeout.bind(window);
      window.setTimeout = ((cb: () => void, ms?: number, ...args: unknown[]) => {
        if (!w.holdText || ms !== 300) return setTimeout(cb, ms, ...args);
        const id = nextId--;
        held.set(id, cb);
        return id;
      }) as typeof window.setTimeout;
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined && held.delete(id)) return;
        clearTimeout(id);
      }) as typeof window.clearTimeout;
      // The close's entry is pushed: fire what is held right after it (once
      // the router's history write is done), before React commits the
      // unmount that would clear it.
      const pushState = history.pushState.bind(history);
      history.pushState = (...a: Parameters<History["pushState"]>) => {
        pushState(...a);
        if (!w.holdText || /[?&]filter=/.test(String(a[2]))) return;
        w.holdText = false;
        queueMicrotask(() => {
          for (const cb of held.values()) {
            w.heldFired++;
            cb();
          }
          held.clear();
        });
      };
    });
    await page.goto(`${state.baseURL}/projects/${project}?filter=1`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await page.evaluate(() => ((window as unknown as { holdText: boolean }).holdText = true));
    await page.getByTestId("filter-text").fill("otter");
    await page.keyboard.press("Escape");
    // The race ran: the timer fired once, after the close was pushed.
    await expect.poll(() => page.evaluate(() => (window as unknown as { heldFired: number }).heldFired)).toBe(1);
    await page.waitForTimeout(300);
    await expect(page).not.toHaveURL(/[?&](filter|q)=/);
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    // The text was flushed into the entry the close left.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]q=otter(&|$)/);
  });
});

// console#125: following a hit keeps the search open. A chain long enough
// that a focus in its middle leaves its far end undrawn:
//   otter lead ─► badger ─► otter middle ─► ferret ─► heron ─► otter far
// Focusing "otter middle" (two hops each way) draws all but "otter far".
test.describe("search stays open while following a hit", () => {
  let project = "";
  let n: Filed[] = [];
  test.beforeAll(async () => {
    ({ project, n } = await cameraProject(
      "search-open",
      ["otter lead", "badger", "otter middle", "ferret", "heron", "otter far"],
      [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]],
    ));
    // A body long enough for the panel to scroll well past its header.
    const body = ["An otter in the body.", ...Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}, nothing to find here.`)].join("\n\n");
    skift(["update", n[2].reference, "--body", body, "-p", project]);
  });
  const [lead, badger, middle, , heron, far] = [0, 1, 2, 3, 4, 5].map((i) => () => n[i]);
  const search = (page: Page, q = "q=otter&qBody=false") => page.goto(`${state.baseURL}/projects/${project}?filter=1&${q}`);
  const filterPanel = (page: Page) => page.getByTestId("filter-panel");
  const searchToggle = (page: Page) => filterPanel(page).getByRole("button", { name: "Find", exact: true });
  const dim = (page: Page, x: Filed) => card(page, x).locator("[data-dimmed]");
  const panelMarks = (page: Page) =>
    page.evaluate(() =>
      [...(CSS.highlights.get("panel-search") ?? [])].map((r) => ({ text: r.toString(), in: (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid") })),
    );
  const painted = (page: Page) =>
    page.evaluate(() =>
      [...(CSS.highlights.get("graph-search") ?? [])].map((r) => ({ text: r.toString(), node: (r as Range).startContainer.parentElement?.closest(".react-flow__node")?.getAttribute("data-id") })),
    );
  // The search folded to its header, with its count, and the focused node's
  // panel below it, the match marked.
  async function expectFocusedInSearch(page: Page, x: Filed, title: string) {
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${x.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]filter=true/);
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(filterPanel(page)).toBeVisible();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await expect(page.getByTestId("filter-count")).toHaveText("2 of 5 drawn match");
    await expect(page.getByTestId("filter-results")).toHaveCount(0);
    await expect(page.getByTestId("node-title")).toHaveText(title);
    const [head, detail] = await Promise.all([page.getByTestId("filter-head").boundingBox(), page.getByTestId("node-detail").boundingBox()]);
    expect(detail!.y).toBeGreaterThanOrEqual(head!.y + head!.height - 1);
    await expect.poll(() => panelMarks(page)).toEqual([{ text: "otter", in: "node-title" }]);
  }

  test("double-clicking a result focuses it with the search kept: folded above, the node's panel below it, the match marked", async ({ page }) => {
    await search(page);
    await page.getByTestId("filter-result").filter({ hasText: "otter middle" }).dblclick();
    await expectFocusedInSearch(page, middle(), "otter middle");
  });

  test("single-clicking a matching card does the same", async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expectFocusedInSearch(page, middle(), "otter middle");
  });

  test("the canvas draws the focus's neighborhood, framed as a focus is: non-hits dimmed, hits marked, the hover popover's excerpt too", async ({ page }) => {
    await search(page, "q=otter");
    await card(page, middle()).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${middle().number}(&|$)`));
    await expect(card(page, far())).toHaveCount(0);
    await expect(dim(page, badger())).toHaveAttribute("data-dimmed", "true");
    await expect(dim(page, heron())).toHaveAttribute("data-dimmed", "true");
    await expect(dim(page, lead())).toHaveAttribute("data-dimmed", "false");
    await expect.poll(() => painted(page)).toContainEqual({ text: "otter", node: lead().id });
    // Framed as a focus is, the whole neighborhood, not the hits alone.
    await settled(page);
    expect(await within(card(page, heron()), page.locator(".react-flow"))).toBe(true);
    // A hit's hover popover marks the term in its excerpt.
    await card(page, lead()).hover();
    await expect(page.getByTestId("node-popover-excerpt")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => [...(CSS.highlights.get("popover-search") ?? [])].map((r) => (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid"))))
      .toContain("node-popover-excerpt");
  });

  test("single-clicking a dimmed card focuses it, the search kept, and its panel marks nothing", async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expect(dim(page, badger())).toHaveAttribute("data-dimmed", "true");
    await card(page, badger()).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${badger().number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(300);
    expect(await panelMarks(page)).toEqual([]);
  });

  test("unfolding the search while focused shows both; a hit outside the neighborhood is listed apart and focuses on a double-click; clicking the focused card clears the focus and unfolds the search", async ({ page }) => {
    await search(page);
    const folds = () => page.evaluate(() => JSON.parse(localStorage.getItem("steading.graph.collapsedSections") ?? "[]") as string[]);
    const stored = await folds();
    await card(page, middle()).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await searchToggle(page).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeVisible();
    await expect(page.getByTestId("node-detail")).toBeVisible();
    // The project-wide hits: the two drawn, then the one outside.
    await expect(page.getByTestId("filter-outside")).toHaveText(`1 more match outside #${middle().number}'s neighborhood`);
    await page.getByTestId("filter-outside-toggle").click();
    const outsideRow = page.locator('[data-testid="filter-result"][data-outside]');
    await expect(outsideRow).toHaveCount(1);
    await expect(outsideRow).toContainText("otter far");
    // The fold is the focus's, not this device's stored one.
    expect(await folds()).toEqual(stored);

    // Clicking the focused card again: no focus, the search unfolded.
    await card(page, middle()).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page.getByTestId("node-detail")).toHaveCount(0);
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeVisible();

    // A hit outside the neighborhood, double-clicked, is focused.
    await card(page, middle()).click();
    await searchToggle(page).click();
    await page.getByTestId("filter-outside-toggle").click();
    await page.locator('[data-testid="filter-result"][data-outside]').dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${far().number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=otter/);
    // Another focus folds the search again.
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
  });

  for (const how of ["the close button", "Escape"] as const) {
    test(`closing the search by ${how} while focused leaves the focus and its panel, with no dimming, no highlights, and the camera where it was`, async ({ page }) => {
      await search(page);
      await card(page, middle()).click();
      await expect(dim(page, badger())).toHaveAttribute("data-dimmed", "true");
      await expect.poll(() => panelMarks(page)).not.toEqual([]);
      await settled(page);
      const before = await camera(page);
      if (how === "Escape") await page.keyboard.press("Escape");
      else await page.getByTestId("filter-close").click();
      await expect(filterPanel(page)).toHaveCount(0);
      await expect(page).not.toHaveURL(/filter=|q=/);
      await expect(page).toHaveURL(new RegExp(`[?&]focus=${middle().number}(&|$)`));
      await expect(page.getByTestId("node-title")).toHaveText("otter middle");
      await expect(page.locator('[data-dimmed="true"]')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => CSS.highlights.has("graph-search"))).toBe(false);
      await expect.poll(() => panelMarks(page)).toEqual([]);
      await page.waitForTimeout(500);
      await settled(page);
      expect(await camera(page)).toEqual(before);
    });
  }

  test("Back from a focus made in search returns to the focus before, then to the search with none; Forward returns to the focus", async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${middle().number}(&|$)`));
    await card(page, lead()).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${lead().number}(&|$)`));
    await page.goBack();
    await expect(page.getByTestId("node-title")).toHaveText("otter middle");
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(page.getByTestId("node-detail")).toHaveCount(0);
    await expect(page.getByTestId("filter-text")).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${middle().number}(&|$)`));
    await expect(page.getByTestId("node-title")).toHaveText("otter middle");
    await expect(filterPanel(page)).toBeVisible();
  });

  test("the search's header sticks at the panel's top, the results heading and the focused node's header below it with no seam, a divider between search and node", async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expect(page.getByTestId("search-focus-divider")).toBeVisible();
    await searchToggle(page).click();
    await expect(page.getByTestId("filter-text")).toBeVisible();
    // The results heading sticks just under the search's header.
    const headHeight = Math.floor((await page.getByTestId("filter-head").boundingBox())!.height);
    await expect(page.locator('[data-testid="section-heading"][data-section="results"]')).toHaveCSS("top", `${headHeight}px`);
    // Scrolled deep into the body: the search's header at the panel's top,
    // the node's name right under it, the rest of its header right under that.
    await panel(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect.poll(() => panel(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
    const [p, head, divider, name, more] = await Promise.all(
      ["graph-panel", "filter-head", "search-focus-divider", "node-detail", "node-detail-more"].map(async (id) => (await page.getByTestId(id).boundingBox())!),
    );
    expect(Math.abs(head.y - p.y)).toBeLessThan(1);
    // The divider keeps its height, stuck under the search's header, and
    // the node's name sticks under it.
    expect(divider.height).toBe(8);
    expect(divider.y).toBeLessThanOrEqual(head.y + head.height);
    expect(divider.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
    expect(Math.abs(name.y - (divider.y + divider.height))).toBeLessThan(1);
    expect(more.y).toBeLessThanOrEqual(name.y + name.height);
    expect(more.y).toBeGreaterThan(name.y);
  });

  test("unfolding the search with the panel scrolled down shows its controls, right under its header", async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("node-body")).toBeVisible();
    await panel(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect.poll(() => panel(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
    // The divider keeps its height while scrolled.
    expect((await page.getByTestId("search-focus-divider").boundingBox())!.height).toBe(8);
    await searchToggle(page).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    const [head, text] = await Promise.all([page.getByTestId("filter-head").boundingBox(), page.getByTestId("filter-text").boundingBox()]);
    expect(text!.y).toBeGreaterThanOrEqual(head!.y + head!.height);
    expect(text!.y).toBeLessThan(head!.y + head!.height + 40);
  });

  test('"/" while a node is focused in search unfolds the search with the cursor in its text box', async ({ page }) => {
    await search(page);
    await card(page, middle()).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await page.locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${middle().number}(&|$)`));
  });
});

test.describe("hits outside the focus fold away (console#134)", () => {
  let project = "";
  let n: Filed[] = [];
  const OUTSIDE = 30;
  test.beforeAll(async () => {
    // A focus whose neighborhood holds one hit, and a chain of many more
    // hits beyond it: drawn by the search, not around the focus.
    const titles = ["otter focus", "badger", "ferret", ...Array.from({ length: OUTSIDE }, (_, i) => `otter beyond ${i + 1}`)];
    const links: [number, number][] = [[0, 1], [1, 2], [2, 3]];
    for (let i = 3; i < titles.length - 1; i++) links.push([i, i + 1]);
    ({ project, n } = await cameraProject("fold-outside", titles, links));
  });
  const focus = () => n[0];
  const outsideRows = (page: Page) => page.locator('[data-testid="filter-result"][data-outside]');
  const toggle = (page: Page) => page.getByTestId("filter-outside-toggle");
  const searchToggle = (page: Page) => page.getByTestId("filter-panel").getByRole("button", { name: "Find", exact: true });
  const open = async (page: Page) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${focus().number}&filter=true&q=otter&qBody=false`);
    await expect(page.getByTestId("node-title")).toHaveText("otter focus");
    // Focused, the search starts folded; unfold it to see the list.
    await searchToggle(page).click();
    await expect(page.getByTestId("filter-text")).toBeVisible();
  };

  test("Focus a node in a search whose hits lie mostly outside it: the outside rows are folded, the line still counts them, and the focused node's panel starts on the first screen", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("filter-outside")).toHaveText(`${OUTSIDE} more matches outside #${focus().number}'s neighborhood`);
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("filter-outside-hint")).toBeHidden();
    // The Matches heading counts them too: the drawn hit and the outside ones.
    await expect(page.locator('[data-section="results"]').getByTestId("section-toggle")).toHaveText(`${OUTSIDE + 1} matches`);
    await expect(outsideRows(page)).toHaveCount(OUTSIDE);
    for (const row of await outsideRows(page).all()) await expect(row).toBeHidden();
    // The drawn hit is still listed.
    await expect(page.locator('[data-testid="filter-result"]:not([data-outside])').filter({ hasText: "otter focus" })).toBeVisible();
    const [side, detail] = await Promise.all([page.getByTestId("graph-panel").boundingBox(), page.getByTestId("node-detail").boundingBox()]);
    expect(detail!.y).toBeLessThan(side!.y + side!.height);
    await expect(page.getByTestId("node-title")).toBeInViewport();
  });

  test("Unfolding shows every outside row, and double-clicking one focuses it, folded again for the new focus", async ({ page }) => {
    await open(page);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-outside-hint")).toHaveText("Double-click one to focus it.");
    for (const row of await outsideRows(page).all()) await expect(row).toBeVisible();
    // Folding hides them again.
    await toggle(page).click();
    await expect(outsideRows(page).first()).toBeHidden();
    await toggle(page).click();
    const target = outsideRows(page).filter({ hasText: "otter beyond 20" });
    await target.scrollIntoViewIfNeeded();
    await target.dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${n[22].number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=otter/);
    // The new focus folds the search, which takes the list away: its
    // outside hits come back folded.
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await searchToggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(outsideRows(page).first()).toBeHidden();
  });

  test("Without a focus there are no outside hits and no fold", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=true&q=otter&qBody=false`);
    await expect(page.getByTestId("filter-result").first()).toBeVisible();
    await expect(page.getByTestId("filter-outside")).toHaveCount(0);
    await expect(toggle(page)).toHaveCount(0);
  });
});

test.describe("opening search keeps the focus (console#132)", () => {
  let project = "";
  const p = {} as Record<"epic" | "k1" | "k2" | "far" | "heron", Filed>;
  test.beforeAll(() => {
    project = `${slug}-open-focus-${(cameraProjects++).toString(36)}`;
    skift(["project", "create", project, "--slug", project]);
    p.epic = create("the epic", undefined, project);
    p.k1 = create("otter one", p.epic, project);
    p.k2 = create("child two", p.epic, project);
    // Outside the epic and connected, so a search draws it without a focus
    // and lists it apart with one.
    p.far = create("otter far", undefined, project);
    p.heron = create("heron", undefined, project);
    skift(["link", p.k1.reference, p.k2.reference, "-p", project]);
    skift(["link", p.far.reference, p.heron.reference, "-p", project]);
    // A word deep in a long body, past the panel's first screen.
    const body = [...Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}, nothing to find here.`), "The quince at the end."].join("\n\n");
    skift(["update", p.k2.reference, "--body", body, "-p", project]);
  });
  const filterPanel = (page: Page) => page.getByTestId("filter-panel");
  const searchToggle = (page: Page) => filterPanel(page).getByRole("button", { name: "Find", exact: true });
  const drawn = (page: Page) => page.locator(".react-flow__node").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")).sort());
  const viewport = (page: Page) => page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform);
  const dim = (page: Page, x: Filed) => card(page, x).locator("[data-dimmed]").first();
  const scrollTop = (page: Page) => page.getByTestId("graph-panel").evaluate((el) => el.scrollTop);
  const marks = (page: Page) =>
    page.evaluate(() => [...(CSS.highlights.get("panel-search") ?? [])].map((r) => (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid")));
  // The panel stayed at the text box: nothing scrolled, given time to.
  const stayedAtText = async (page: Page) => {
    await page.waitForTimeout(500);
    expect(await scrollTop(page)).toBe(0);
    await expect(page.getByTestId("filter-text")).toBeInViewport();
  };
  const childTwo = (page: Page) => page.getByTestId("filter-result").filter({ hasText: "child two" });
  const focusEpic = async (page: Page) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.epic.number}`);
    await expect(card(page, p.k1)).toBeVisible();
    await expect(card(page, p.far)).toHaveCount(0);
    await expect(page.getByTestId("node-title")).toHaveText("the epic");
    await page.waitForTimeout(500);
    await settled(page);
  };
  const opens = {
    '"/"': (page: Page) => page.keyboard.press("/"),
    "the search button": (page: Page) => page.getByTestId("filter-toggle").click(),
  };

  for (const [how, open] of Object.entries(opens)) {
    test(`Focus an epic and open search by ${how}: the focus stays, the canvas doesn't move, the search unfolds with the cursor in it above the epic's panel`, async ({ page }) => {
      await focusEpic(page);
      const nodes = await drawn(page);
      const camera = await viewport(page);
      await open(page);
      await expect(filterPanel(page)).toBeVisible();
      await expect(page).toHaveURL(/[?&]filter=true/);
      await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.epic.number}(&|$)`));
      await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("filter-text")).toBeFocused();
      await expect(page.getByTestId("node-title")).toHaveText("the epic");
      const [text, detail] = await Promise.all([page.getByTestId("filter-text").boundingBox(), page.getByTestId("node-detail").boundingBox()]);
      expect(detail!.y).toBeGreaterThan(text!.y + text!.height);
      // Nothing redrawn, nothing moved, given time to.
      await page.waitForTimeout(500);
      await settled(page);
      expect(await drawn(page)).toEqual(nodes);
      expect(await viewport(page)).toBe(camera);
    });
  }

  test("Typing a word found inside and outside the focus's neighborhood dims the drawn non-hits and lists the hit outside it", async ({ page }) => {
    await focusEpic(page);
    const camera = await viewport(page);
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(dim(page, p.k1)).toHaveAttribute("data-dimmed", "false");
    await expect(dim(page, p.k2)).toHaveAttribute("data-dimmed", "true");
    await expect(card(page, p.far)).toHaveCount(0);
    await expect(page.getByTestId("filter-outside")).toHaveText(`1 more match outside #${p.epic.number}'s neighborhood`);
    await page.getByTestId("filter-outside-toggle").click();
    const outsideRow = page.locator('[data-testid="filter-result"][data-outside]');
    await expect(outsideRow).toHaveCount(1);
    await expect(outsideRow).toContainText("otter far");
    // The hits don't steer the camera while a node is focused (console#125).
    await page.waitForTimeout(500);
    await settled(page);
    expect(await viewport(page)).toBe(camera);
  });

  test("The unfold is this focus's: the stored fold is left alone, and following a hit to another node folds the search again", async ({ page }) => {
    // This device's stored fold: folded, so writing it would show.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["filter"]));
        sessionStorage.setItem("seeded", "1");
      }
    });
    await focusEpic(page);
    const folds = () => page.evaluate(() => JSON.parse(localStorage.getItem("steading.graph.collapsedSections") ?? "[]") as string[]);
    const stored = await folds();
    expect(stored).toContain("filter");
    await page.keyboard.press("/");
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    expect(await folds()).toEqual(stored);
    await page.keyboard.type("otter");
    await page.getByTestId("filter-outside-toggle").click();
    await page.locator('[data-testid="filter-result"][data-outside]').dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.far.number}(&|$)`));
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    expect(await folds()).toEqual(stored);
  });

  test("Typing a word the focused node's body holds far down marks it, and the panel doesn't scroll from the text box", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("quince");
    await expect(page).toHaveURL(/[?&]q=quince/);
    await expect(dim(page, p.k2)).toHaveAttribute("data-dimmed", "false");
    await expect
      .poll(() => page.evaluate(() => [...(CSS.highlights.get("panel-search") ?? [])].map((r) => (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid"))))
      .toEqual(["node-body"]);
    await page.waitForTimeout(500);
    expect(await page.getByTestId("graph-panel").evaluate((el) => el.scrollTop)).toBe(0);
    await expect(page.getByTestId("filter-text")).toBeInViewport();
    await expect(page.getByTestId("filter-text")).toBeFocused();
  });

  test("Reopening search over a focus that arrived in search doesn't scroll the panel either", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=child`);
    await childTwo(page).dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.k2.number}(&|$)`));
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("quince");
    await expect(page).toHaveURL(/[?&]q=quince/);
    await expect.poll(() => marks(page)).toEqual(["node-body"]);
    await stayedAtText(page);
  });

  test("A focus that arrived in search stops being a hit and turns into one again as the reader types: the panel doesn't scroll", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=child`);
    await childTwo(page).dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.k2.number}(&|$)`));
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await searchToggle(page).click();
    await page.getByTestId("filter-text").fill("heron");
    await expect(page).toHaveURL(/[?&]q=heron/);
    await expect(dim(page, p.k2)).toHaveAttribute("data-dimmed", "true");
    await page.getByTestId("filter-text").fill("quince");
    await expect(page).toHaveURL(/[?&]q=quince/);
    await expect.poll(() => marks(page)).toEqual(["node-body"]);
    await stayedAtText(page);
  });

  test("Turning Body on in a search a focus arrived in, so the focused node turns into a hit, doesn't scroll the panel", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}&filter=1&q=quince&qBody=false`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(dim(page, p.k2)).toHaveAttribute("data-dimmed", "true");
    await searchToggle(page).click();
    await page.getByTestId("filter-text-body").check();
    await expect(page).not.toHaveURL(/qBody=/);
    await expect(dim(page, p.k2)).toHaveAttribute("data-dimmed", "false");
    await expect.poll(() => marks(page)).toEqual(["node-body"]);
    await page.waitForTimeout(500);
    expect(await scrollTop(page)).toBe(0);
  });

  test("Double-clicking the focused node's own body line in the results opens the panel at that match", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.keyboard.press("/");
    await page.keyboard.type("quince");
    await expect(page).toHaveURL(/[?&]q=quince/);
    await childTwo(page).locator('[data-where="body"]').dblclick();
    await expect(page).toHaveURL(/[?&]hlIn=body/);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    const inView = await page.evaluate(() => {
      const r = [...(CSS.highlights.get("panel-search") ?? [])][0] as Range | undefined;
      const panel = document.querySelector('[data-testid="graph-panel"]')!.getBoundingClientRect();
      const box = r?.getBoundingClientRect();
      return box ? box.top >= panel.top && box.bottom <= panel.bottom : false;
    });
    expect(inView).toBe(true);
    // Back at the top, the same line double-clicked again opens it again.
    await page.getByTestId("graph-panel").evaluate((el) => el.scrollTo({ top: 0 }));
    await expect.poll(() => scrollTop(page)).toBe(0);
    await childTwo(page).locator('[data-where="body"]').dblclick();
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test("Back to the entry where the reader picked a tab, after the same match line was asked again, shows their tab", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.keyboard.press("/");
    await page.keyboard.type("quince");
    await expect(page).toHaveURL(/[?&]q=quince/);
    await childTwo(page).locator('[data-where="body"]').dblclick();
    await expect(page).toHaveURL(/[?&]hlIn=body/);
    await tab("comments").click();
    await expect(page).toHaveURL(/nodeTab=comments/);
    await childTwo(page).locator('[data-where="body"]').dblclick();
    await expect(page).not.toHaveURL(/nodeTab=/);
    await expect(tab("body")).toHaveAttribute("aria-selected", "true");
    await page.goBack();
    await expect(page).toHaveURL(/nodeTab=comments/);
    await expect(tab("comments")).toHaveAttribute("aria-selected", "true");
  });

  test("Following a hit just after typing, before the text settles, still opens the followed node at its match", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=quinc`);
    await expect(childTwo(page)).toBeVisible();
    // The node's details are slow to arrive, as on a real network.
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      await new Promise((r) => setTimeout(r, 900));
      return route.continue();
    });
    await page.getByTestId("filter-text").fill("quince");
    await childTwo(page).locator('[data-where="body"]').dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.k2.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]q=quince/);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test("\"/\" in a search a focus arrived in spends the opening: Back to it after closing opens nothing", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}&filter=1&q=quince`);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    await page.getByTestId("graph-panel").evaluate((el) => el.scrollTo({ top: 0 }));
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.goBack();
    await expect(filterPanel(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await scrollTop(page)).toBe(0);
  });

  test("Text still settling when the search closes spends the opening: Back to it opens nothing", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k2.number}&filter=1&q=quinc`);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    await page.getByTestId("graph-panel").evaluate((el) => el.scrollTo({ top: 0 }));
    await searchToggle(page).click();
    await page.getByTestId("filter-text").fill("quince");
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]q=quince/);
    await expect(filterPanel(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await scrollTop(page)).toBe(0);
  });

  test("Without a focus, opening shows the search over the whole project, as before", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await expect(card(page, p.far)).toBeVisible();
    await page.keyboard.press("/");
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(card(page, p.far)).toBeVisible();
    await expect(card(page, p.k1)).toBeVisible();
  });

  test("Clearing the focus while searching shows the search over the whole project", async ({ page }) => {
    await focusEpic(page);
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await page.getByTestId("graph-panel").getByRole("button", { name: /clear focus/ }).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(card(page, p.far)).toBeVisible();
    await expect(dim(page, p.far)).toHaveAttribute("data-dimmed", "false");
    await expect(dim(page, p.heron)).toHaveAttribute("data-dimmed", "true");
  });

  test("With this device's stored fold folded, clearing the focus leaves the search unfolded until the reader folds it, and writes nothing", async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["filter"]));
        sessionStorage.setItem("seeded", "1");
      }
    });
    const folds = () => page.evaluate(() => JSON.parse(localStorage.getItem("steading.graph.collapsedSections") ?? "[]") as string[]);
    await focusEpic(page);
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await page.getByTestId("graph-panel").getByRole("button", { name: /clear focus/ }).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeVisible();
    await expect(page.getByTestId("filter-text")).toHaveValue("otter");
    expect(await folds()).toContain("filter");
    // Folding it ends the carry: the stored fold shows, still unwritten.
    await searchToggle(page).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    expect(await folds()).toContain("filter");
  });

  test("With the stored fold unfolded, clearing the focus leaves the search unfolded, and one click folds it", async ({ page }) => {
    await focusEpic(page);
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await page.getByTestId("graph-panel").getByRole("button", { name: /clear focus/ }).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await searchToggle(page).click();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("The carried unfold ends when the search closes or another node is focused", async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["filter"]));
        sessionStorage.setItem("seeded", "1");
      }
    });
    const clearFocus = () => page.getByTestId("graph-panel").getByRole("button", { name: /clear focus/ }).click();
    await focusEpic(page);
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await clearFocus();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    // Another focus: its own fold, folded; cleared, the stored fold shows.
    await card(page, p.far).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${p.far.number}(&|$)`));
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    await clearFocus();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
    // Carried again, then closed: Back to the search shows the stored fold.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.epic.number}`);
    await expect(card(page, p.k1)).toBeVisible();
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await clearFocus();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toHaveCount(0);
    await page.goBack();
    await expect(filterPanel(page)).toBeVisible();
    await expect(searchToggle(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("Clicking the focused card while searching clears the focus and shows the search over the whole project", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${p.k1.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.keyboard.press("/");
    await page.keyboard.type("otter");
    await expect(page).toHaveURL(/[?&]q=otter/);
    await card(page, p.k1).click();
    await expect(page).not.toHaveURL(/[?&]focus=/);
    await expect(page).toHaveURL(/[?&]q=otter/);
    await expect(card(page, p.far)).toBeVisible();
    await expect(dim(page, p.far)).toHaveAttribute("data-dimmed", "false");
    await expect(dim(page, p.heron)).toHaveAttribute("data-dimmed", "true");
  });
});

// The filter's camera (console#65), in a project of its own: a chain long
// enough that zooming into one end hides the other.
//   alpha ─► beta s ─► gamma si ─► delta ─► epsilon ─► zeta six ─► omega (dropped)
// alpha is labeled left, zeta six right.
test.describe("fit to hits", () => {
  const titles = ["alpha", "beta s", "gamma si", "delta", "epsilon", "zeta six", "omega, dropped"];
  let project = "";
  let n: Filed[] = [];
  test.beforeAll(async () => {
    ({ project, n } = await cameraProject("hits", titles, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]));
    skift(["update", n[0].reference, "--label", "left", "-p", project]);
    skift(["update", n[5].reference, "--label", "right", "-p", project]);
    skift(["drop", n[6].reference, "--reason", "no_longer_relevant", "-p", project]);
  });

  const pane = (page: Page) => page.locator(".react-flow__pane");
  const viewportStyle = (page: Page) => page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform);
  const zoomOf = async (page: Page) => Number(/scale\(([\d.]+)\)/.exec(await viewportStyle(page))![1]);

  // The same chain in a project of its own, for a scenario that changes
  // the graph's shape.
  async function ownChain(tag: string) {
    const own = await cameraProject(tag, titles, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]);
    skift(["drop", own.n[6].reference, "--reason", "no_longer_relevant", "-p", own.project]);
    return own;
  }

  test("Filtering by a tall epic shows its name: the fit frames its children with the box's header in view, clear of the legend", async ({ page }) => {
    // An epic of six children, each blocking one hub outside it, so they
    // stack in one column a little taller than the canvas: the fit, bound
    // by their height, stays near full size, and the header above them
    // would reach up under the legend's band.
    const tall = `${slug}-cam-tall-epic`;
    skift(["project", "create", tall, "--slug", tall]);
    const epic = create("a tall epic, whose name must show", undefined, tall);
    const hub = create("the hub", undefined, tall);
    const kids = Array.from({ length: 6 }, (_, i) => create(`tall child ${i + 1}`, epic, tall));
    for (const k of kids) skift(["link", k.reference, hub.reference, "-p", tall]);

    await page.goto(`${state.baseURL}/projects/${tall}?filter=1&epic=${epic.number}`);
    await expect(card(page, kids[0])).toBeVisible();
    await settled(page);
    await page.waitForTimeout(300);
    await settled(page);
    // The case the bug needs: the hits fill the canvas's height, and the
    // fit stays close enough to full size that the 34px header above them
    // is taller than the 24px margin under the legend (FIT_MARGIN), so
    // without the fix it would reach under the legend.
    const zoom = await zoomOf(page);
    expect(zoom, "the hits are taller than the canvas").toBeLessThan(1);
    expect(zoom, "the header would reach past the margin under the legend").toBeGreaterThan(24 / 34);
    // The box's header band: its top BOX_HEADER pixels, at this zoom. (Its
    // title text can measure 0 wide in a narrow box, console#96, so the band
    // is what's checked.)
    const box = (await card(page, epic).boundingBox())!;
    const p = (await pane(page).boundingBox())!;
    const legend = (await page.getByTestId("graph-legend").boundingBox())!;
    test.info().annotations.push({ type: "geometry", description: JSON.stringify({ zoom: await zoomOf(page), box, pane: p, legend }) });
    expect(box.y, "the header's top is on the canvas").toBeGreaterThanOrEqual(p.y);
    expect(box.x, "the header's left is on the canvas").toBeGreaterThanOrEqual(p.x);
    const across = box.x < legend.x + legend.width && legend.x < box.x + box.width;
    expect(across, "the box is under the legend's span, so its header could hide").toBe(true);
    expect(box.y, `the header (top ${box.y}) is clear of the legend (bottom ${legend.y + legend.height})`).toBeGreaterThanOrEqual(legend.y + legend.height);
    // And every hit is still framed.
    for (const k of [kids[0], kids[kids.length - 1]]) expect(await within(card(page, k), pane(page)), `${k.reference} in view`).toBe(true);
  });

  test("a hit at the far end of a wide epic is framed at full size, with the epic's top edge in view", async ({ page }) => {
    // An epic holding a chain of seven children; only the last is labeled.
    const wide = `${slug}-cam-wide-epic`;
    skift(["project", "create", wide, "--slug", wide]);
    const epic = create("a wide epic", undefined, wide);
    const kids = Array.from({ length: 7 }, (_, i) => create(`wide child ${i + 1}`, epic, wide));
    for (let i = 1; i < kids.length; i++) skift(["link", kids[i - 1].reference, kids[i].reference, "-p", wide]);
    skift(["update", kids[6].reference, "--label", "far-end", "-p", wide]);

    await page.goto(`${state.baseURL}/projects/${wide}?filter=1&labels=far-end`);
    await expect(card(page, kids[6])).toBeVisible();
    await settled(page);
    await page.waitForTimeout(300);
    await settled(page);
    // Not pulled out across the whole epic to its header's left end.
    expect(await zoomOf(page)).toBe(1);
    expect(await within(card(page, kids[6]), pane(page))).toBe(true);
  });

  test("a lone hit at the bottom of a tall epic is framed at full size, not pulled out to the epic's header", async ({ page }) => {
    // Fourteen children stacked in one column (each blocking a hub outside
    // the epic); only the bottom one is labeled. Taking the header in would
    // zoom out to the whole column, past MIN_HEADER_ZOOM, so the fit frames
    // the hit alone.
    const deep = `${slug}-cam-deep-epic`;
    skift(["project", "create", deep, "--slug", deep]);
    const epic = create("a deep epic", undefined, deep);
    const hub = create("the deep hub", undefined, deep);
    const kids = Array.from({ length: 14 }, (_, i) => create(`deep child ${String(i + 1).padStart(2, "0")}`, epic, deep));
    for (const k of kids) skift(["link", k.reference, hub.reference, "-p", deep]);
    skift(["update", kids[13].reference, "--label", "bottom", "-p", deep]);

    await page.goto(`${state.baseURL}/projects/${deep}?filter=1&labels=bottom`);
    await expect(card(page, kids[13])).toBeAttached();
    await settled(page);
    await page.waitForTimeout(300);
    await settled(page);
    expect(await zoomOf(page)).toBe(1);
    expect(await within(card(page, kids[13]), pane(page))).toBe(true);
    // The hit alone was framed: the epic's header is off the canvas above
    // (on a canvas tall enough to show the whole column at full size, the
    // fallback would never have run, and this says so).
    const epicBox = (await card(page, epic).boundingBox())!;
    const paneBox = (await pane(page).boundingBox())!;
    expect(epicBox.y, "the epic's header is above the canvas").toBeLessThan(paneBox.y);
  });

  // Opens the project in filter mode, then zooms well into its left end, so
  // the right end is out of view.
  async function zoomedIntoLeft(page: Page, where = { project, n }) {
    const { project: p, n: nodes } = where;
    await page.goto(`${state.baseURL}/projects/${p}?filter=1`);
    await expect(card(page, nodes[0])).toBeVisible();
    await settled(page);
    const box = (await card(page, nodes[0]).boundingBox())!;
    for (let i = 0; i < 4; i++) await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, -30);
    await page.waitForTimeout(400);
    await settled(page);
    expect(await within(card(page, nodes[5]), pane(page)), "zeta six starts out of view").toBe(false);
  }

  // Fits the hits of label "right" (zeta six), then the user zooms out a
  // little, so the camera is theirs.
  async function fittedThenMoved(page: Page) {
    await zoomedIntoLeft(page);
    await pickLabel(page, "right");
    await settled(page);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
    await pinch(page, { x: 400, y: 400 }, 20);
    await page.waitForTimeout(400);
    await settled(page);
    return zoomOf(page);
  }

  // Counts the camera's moves from now: bursts of viewport changes with no
  // gap longer than 300ms between them (a slow frame mid-glide is not a
  // second move).
  async function countMoves(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { __moves: number[] };
      w.__moves = [];
      const vp = document.querySelector(".react-flow__viewport")!;
      new MutationObserver(() => w.__moves.push(performance.now())).observe(vp, { attributes: true, attributeFilter: ["style"] });
    });
    return async () => {
      const times = await page.evaluate(() => (window as unknown as { __moves: number[] }).__moves);
      return times.filter((t, i) => i === 0 || t - times[i - 1] > 300).length;
    };
  }

  test("Fit to the hits: zoomed into one corner, a filter matching across the graph brings every hit into view", async ({ page }) => {
    await zoomedIntoLeft(page);
    await pickLabel(page, "left");
    await pickLabel(page, "right");
    await settled(page);
    await expect.poll(() => within(card(page, n[0]), pane(page))).toBe(true);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
  });

  test("typing a word letter by letter fits once, for the settled query", async ({ page }) => {
    await zoomedIntoLeft(page);
    const moves = await countMoves(page);
    // Each camera change, with the address's query at that moment.
    await page.evaluate(() => {
      const w = window as unknown as { __queries: string[] };
      w.__queries = [];
      const vp = document.querySelector(".react-flow__viewport")!;
      new MutationObserver(() => w.__queries.push(new URLSearchParams(location.search).get("q") ?? "")).observe(vp, {
        attributes: true,
        attributeFilter: ["style"],
      });
    });
    // "s", "si" and "six" each match a different set, so a fit per keystroke
    // would start moving before the query settled on "six".
    await page.getByTestId("filter-text").pressSequentially("six", { delay: 60 });
    await expect(page).toHaveURL(/[?&]q=six(&|$)/);
    await page.waitForTimeout(800);
    const queries = await page.evaluate(() => (window as unknown as { __queries: string[] }).__queries);
    expect(queries.length).toBeGreaterThan(0);
    expect(new Set(queries)).toEqual(new Set(["six"]));
    expect(await moves()).toBe(1);
    expect(await within(card(page, n[5]), pane(page))).toBe(true);
  });

  test("a filter with no hits leaves the camera where it is, and doesn't count as a fit", async ({ page }) => {
    await zoomedIntoLeft(page);
    await pickLabel(page, "right");
    await settled(page);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
    await pinch(page, { x: 400, y: 400 }, 20);
    await page.waitForTimeout(400);
    await settled(page);
    const before = await viewportStyle(page);
    await page.getByTestId("filter-text").fill("no such title");
    await expect(page).toHaveURL(/[?&]q=no/);
    await page.waitForTimeout(800);
    expect(await viewportStyle(page)).toBe(before);
    // Clearing the text returns to the hits last fitted: no fit either.
    await page.getByTestId("filter-text").fill("");
    await expect(page).not.toHaveURL(/q=/);
    await page.waitForTimeout(800);
    expect(await viewportStyle(page)).toBe(before);
  });

  test("after a fit, a new filter with the same hits, a refresh that changes the hits, and closing all leave the camera alone", async ({ page }) => {
    await zoomedIntoLeft(page);
    await pickLabel(page, "right");
    await settled(page);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
    // The user moves the camera off the fit.
    await pinch(page, { x: 400, y: 400 }, 20);
    await page.waitForTimeout(400);
    await settled(page);
    const placed = await viewportStyle(page);

    // A new filter with the same hits.
    await page.getByTestId("filter-labelsMode-all").click();
    await expect(page).toHaveURL(/labelsMode=all/);
    await page.waitForTimeout(600);
    expect(await viewportStyle(page)).toBe(placed);

    // A refresh adds a hit under the same filter (a label, so nothing is
    // laid out again).
    skift(["update", n[2].reference, "--label", "right", "-p", project]);
    await refetch(page);
    await expect(dimFlagOf(page, n[2])).toHaveAttribute("data-dimmed", "false", { timeout: 20000 });
    await page.waitForTimeout(600);
    expect(await viewportStyle(page)).toBe(placed);

    await page.getByTestId("filter-close").click();
    await expect(page).not.toHaveURL(/filter=/);
    await page.waitForTimeout(600);
    expect(await viewportStyle(page)).toBe(placed);
    skift(["update", n[2].reference, "--label", "", "-p", project]);
  });

  test("the fit closes an open popover, and opens none on the card it brings under a resting pointer", async ({ page }) => {
    await zoomedIntoLeft(page);
    // Away from where the zoom left the pointer resting, then onto a card.
    const p = (await pane(page).boundingBox())!;
    await page.mouse.move(p.x + p.width / 2, p.y + p.height - 12, { steps: 5 });
    await card(page, n[0]).hover();
    const popover = page.getByTestId("node-popover");
    await expect(popover).toBeVisible();
    // Type without moving the pointer: "/" puts the cursor in the text box.
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("six", { delay: 40 });
    await expect(page).toHaveURL(/[?&]q=six(&|$)/);
    await expect(popover).toHaveCount(0);
    await settled(page);
    await page.waitForTimeout(800);
    await expect(popover).toHaveCount(0);
  });

  test("no popover opens on a card while the fit is still moving the camera", async ({ page }) => {
    await zoomedIntoLeft(page);
    const p = (await pane(page).boundingBox())!;
    await page.mouse.move(p.x + p.width / 2, p.y + p.height - 12, { steps: 5 });
    await page.evaluate(() => {
      const w = window as unknown as { __vp: number[]; __pop?: number };
      w.__vp = [];
      new MutationObserver(() => w.__vp.push(performance.now())).observe(document.querySelector(".react-flow__viewport")!, {
        attributes: true,
        attributeFilter: ["style"],
      });
      new MutationObserver(() => {
        if (w.__pop === undefined && document.querySelector('[data-testid="node-popover"]')) w.__pop = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.press("/");
    await page.keyboard.type("six", { delay: 40 });
    await expect(page).toHaveURL(/[?&]q=six(&|$)/);
    // Onto the middle as the fit starts, then keep the pointer moving so
    // every card that passes under it gets an enter.
    const cx = p.x + p.width / 2;
    const cy = p.y + p.height / 2;
    await page.mouse.move(cx, cy, { steps: 2 });
    for (let i = 0; i < 3; i++) await nudgeThroughGlide(page, cx, cy);
    await settled(page);
    await page.waitForTimeout(600);
    const { vp, pop } = await page.evaluate(() => {
      const w = window as unknown as { __vp: number[]; __pop?: number };
      return { vp: w.__vp, pop: w.__pop };
    });
    expect(vp.length).toBeGreaterThan(0);
    if (pop !== undefined) expect(pop).toBeGreaterThanOrEqual(Math.max(...vp));
  });

  test("a filter that also brings closed nodes in fits its hits, not the whole graph", async ({ page }) => {
    await zoomedIntoLeft(page);
    await page.getByTestId("filter-state-dropped").click();
    await expect(card(page, n[6])).toBeVisible();
    await settled(page);
    await expect.poll(() => within(card(page, n[6]), pane(page))).toBe(true);
    // One card fits at the fit's maximum zoom; the whole chain could not.
    expect(await zoomOf(page)).toBeCloseTo(1, 2);
    expect(await within(card(page, n[0]), pane(page))).toBe(false);
  });
  for (const after of [80, 160]) {
    test(`a relayout landing ${after}ms into the fit's glide still ends with every hit in view`, async ({ page }) => {
      const own = await ownChain(`glide${after}`);
      await zoomedIntoLeft(page, own);
      // A change of shape, read on the next refresh.
      unlink(own.project, own.n[1], own.n[2]);
      await page.getByTestId("filter-text").fill("six");
      await expect(page).toHaveURL(/[?&]q=six(&|$)/);
      await page.waitForTimeout(after);
      await refetch(page);
      await page.waitForTimeout(1200);
      await settled(page);
      await expect.poll(() => within(card(page, own.n[5]), pane(page))).toBe(true);
      // One hit fits at the fit's maximum zoom; a glide cut short by the
      // relayout stops anywhere.
      expect(await zoomOf(page)).toBeCloseTo(1, 2);
    });
  }

  test("a filter change that also hides closed nodes frames its new hits, not the whole graph", async ({ page }) => {
    await zoomedIntoLeft(page);
    await page.getByTestId("filter-state-dropped").click();
    await settled(page);
    await expect.poll(() => within(card(page, n[6]), pane(page))).toBe(true);
    await pickLabel(page, "left");
    await page.waitForTimeout(400);
    // Dropped becomes excluded: the hits are alpha, and omega leaves.
    await page.getByTestId("filter-state-dropped").click();
    await expect(card(page, n[6])).toHaveCount(0);
    await page.waitForTimeout(800);
    await settled(page);
    await expect.poll(() => within(card(page, n[0]), pane(page))).toBe(true);
    expect(await zoomOf(page)).toBeCloseTo(1, 2);
  });

  test("bringing closed nodes in with no hits, or the same hits, keeps the user's zoom", async ({ page }) => {
    const zoom = await fittedThenMoved(page);
    // Blocked and dropped: zeta six is blocked, so the hits stay the same.
    await page.getByTestId("filter-state-blocked").click();
    await page.getByTestId("filter-state-dropped").click();
    await expect(card(page, n[6])).toBeVisible();
    await page.waitForTimeout(800);
    await settled(page);
    expect(await zoomOf(page)).toBeCloseTo(zoom, 3);
    // Only dropped: nothing labeled right is dropped, so no hits.
    await page.getByTestId("filter-state-blocked").click();
    await page.getByTestId("filter-state-blocked").click();
    await expect(page).not.toHaveURL(/blocked/);
    await page.waitForTimeout(800);
    await settled(page);
    expect(await zoomOf(page)).toBeCloseTo(zoom, 3);
  });

  test("closing a filter that brought closed nodes in leaves the zoom where the fit put it", async ({ page }) => {
    await zoomedIntoLeft(page);
    await page.getByTestId("filter-state-dropped").click();
    await settled(page);
    await expect.poll(() => within(card(page, n[6]), pane(page))).toBe(true);
    const zoom = await zoomOf(page);
    await page.getByTestId("filter-close").click();
    await expect(card(page, n[6])).toHaveCount(0);
    await page.waitForTimeout(800);
    await settled(page);
    expect(await zoomOf(page)).toBeCloseTo(zoom, 3);
  });

  test("Back from a focus to the filter frames the hits, not the whole graph", async ({ page }) => {
    await zoomedIntoLeft(page);
    await pickLabel(page, "right");
    await settled(page);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
    await card(page, n[5]).click();
    await expect(page).toHaveURL(/focus=/);
    await settled(page);
    await page.goBack();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await page.waitForTimeout(800);
    await settled(page);
    await expect.poll(() => within(card(page, n[5]), pane(page))).toBe(true);
    expect(await zoomOf(page)).toBeCloseTo(1, 2);
  });
  // Two clicks a moment apart, from inside the page: the first one's filter
  // renders and asks for its fit, and the second lands before that fit's
  // layout does.
  // Each a test id, or a selector when it starts with "[".
  const clickTogether = (page: Page, ...ids: string[]) =>
    page.evaluate(async (testIds) => {
      for (const [i, id] of testIds.entries()) {
        if (i > 0) await new Promise((r) => setTimeout(r, 0));
        (document.querySelector(id.startsWith("[") ? id : `[data-testid="${id}"]`) as HTMLElement).click();
      }
    }, ids);

  test("with the camera untouched, a filter whose hits wait for a relayout fits them, not the whole graph", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1`);
    await expect(card(page, n[0])).toBeVisible();
    await settled(page);
    await page.getByTestId("filter-state-dropped").click();
    await expect(card(page, n[6])).toBeVisible();
    await page.waitForTimeout(800);
    await settled(page);
    await expect.poll(() => within(card(page, n[6]), pane(page))).toBe(true);
    expect(await zoomOf(page)).toBeCloseTo(1, 2);
  });

  test("a fit dropped before its layout landed still happens for the same hits later", async ({ page }) => {
    await zoomedIntoLeft(page);
    // Dropped asks to fit omega once it's drawn; left, at once, makes it no
    // hits and drops that request before it ran.
    // The labels list open first, so its option is there to click.
    await page.getByTestId("filter-labels-input").click();
    await clickTogether(page, "filter-state-dropped", '[data-testid="filter-labels-list"] [data-value="left"]');
    await page.getByTestId("filter-labels-input").press("Escape");
    await expect(page).toHaveURL(/labels=left/);
    await page.waitForTimeout(800);
    // Left excluded: the hits are omega again, never actually fitted.
    await page.getByTestId("find-chip-labels-left").click();
    await expect(page).toHaveURL(/labels=-left/);
    await page.waitForTimeout(800);
    await settled(page);
    await expect.poll(() => within(card(page, n[6]), pane(page))).toBe(true);
    expect(await zoomOf(page)).toBeCloseTo(1, 2);
  });

  test("a fit still waiting when the filter stops applying never fires later", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1`);
    await expect(card(page, n[0])).toBeVisible();
    await settled(page);
    await clickTogether(page, "filter-state-dropped", "filter-reset");
    await page.getByTestId("filter-close").click();
    await expect(page).not.toHaveURL(/filter=/);
    await page.getByLabel("show done").check();
    await expect(card(page, n[6])).toBeVisible();
    await page.waitForTimeout(800);
    await settled(page);
    // "show done" frames the whole graph; the old request would fly to omega.
    expect(await zoomOf(page)).toBeLessThan(0.9);
  });
});

const dimFlagOf = (page: Page, n: Filed) => card(page, n).locator("[data-dimmed]");

// The side panel's sticky header and section headings (console#51).
test.describe("sticky panel", () => {
  const box = async (l: Locator) => (await l.boundingBox())!;
  const toBottom = (page: Page) => panel(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  const overflows = (page: Page) => panel(page).evaluate((el) => el.scrollHeight > el.clientHeight + 20);

  // The top block sits flush at the panel's top, whole; returns its bottom.
  async function pinnedAtTop(page: Page, top: Locator) {
    const p = await box(panel(page));
    const h = await box(top);
    expect(Math.abs(h.y - p.y), "the top block sits at the panel's top").toBeLessThan(1.5);
    expect(h.y + h.height).toBeLessThanOrEqual(p.y + p.height);
    return h.y + h.height;
  }

  // The focused node's header: its name pinned at the top and, unless
  // compact, the rest of it pinned right beneath; then the tab strip
  // (console#108) pinned right under whichever. Returns the bottom of what
  // is pinned.
  async function headerPinned(page: Page) {
    let bottom = await pinnedAtTop(page, page.getByTestId("node-detail"));
    if ((await page.getByTestId("node-detail").getAttribute("data-compact")) !== "true") {
      const rest = await box(page.getByTestId("node-detail-more"));
      expect(Math.abs(rest.y - bottom), "the rest of the header sits right under the name").toBeLessThan(1.5);
      bottom = rest.y + rest.height;
    }
    const strip = await box(page.getByTestId("panel-tab-strip"));
    expect(Math.abs(strip.y - bottom), "the tab strip sits right under the header").toBeLessThan(1.5);
    return strip.y + strip.height;
  }

  // Whether the element is drawn where it is, not covered by anything.
  const uncovered = (l: Locator) =>
    l.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(4, r.height / 2));
      return !!top && (el === top || el.contains(top));
    });

  test("a long body scrolled to the end keeps the node's header and the tab strip on top, and the footer showing", async ({ page }) => {
    const { project, n } = await cameraProject("long-body", ["long body"], []);
    skift(["update", n[0].reference, "--body", Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long body.`).join("\n\n"), "-p", project]);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    const header = page.getByTestId("node-detail");
    await expect(header).toHaveAttribute("data-loaded", "true");
    await expect(page.getByTestId("node-body")).toContainText("Paragraph 40");
    expect(await overflows(page)).toBe(true);
    await toBottom(page);
    const under = await headerPinned(page);
    await expect(header.getByText(n[0].reference, { exact: true })).toBeVisible();
    await expect(page.locator('[role="tab"][data-tab="body"]')).toBeInViewport();
    const footer = await box(panel(page).getByTestId("graph-footer"));
    const p = await box(panel(page));
    expect(footer.y).toBeGreaterThanOrEqual(under);
    expect(footer.y + footer.height).toBeLessThanOrEqual(p.y + p.height + 1);
  });

  test("The node stays named while reading its comments: scrolled to their end, the header and the tab strip stay pinned", async ({ page }) => {
    // A node whose comments run longer than the panel, so the header and
    // the tabs have to stick to stay in view.
    const { project, n } = await cameraProject("comments", ["talked about"], []);
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const long = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1}: ${words}`).join("\n\n");
    skift(["update", n[0].reference, "--body", long, "-p", project]);
    for (let i = 1; i <= 6; i++) skift(["comment", n[0].reference, `Comment ${i}: ${words}`, "-p", project]);
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&nodeTab=comments`);
    const header = page.getByTestId("node-detail");
    await expect(page.getByTestId("node-comments")).toBeVisible();
    expect(await overflows(page)).toBe(true);
    await expect(page.getByTestId("node-comments")).toContainText("Comment 6");
    await toBottom(page);
    await headerPinned(page);
    // State, reference and title, all still in view at the top.
    await expect(header.getByText("ready", { exact: true })).toBeVisible();
    await expect(header.locator('svg[data-state="ready"]')).toBeVisible();
    expect(await uncovered(header.getByText("ready", { exact: true }))).toBe(true);
    await expect(header.getByText(n[0].reference, { exact: true })).toBeVisible();
    await expect(header.getByTestId("node-title")).toHaveText("talked about");
    const tab = page.locator('[role="tab"][data-tab="comments"]');
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(await uncovered(tab)).toBe(true);
  });

  test("The project summary stays visible: with nothing focused, scrolling the long list keeps Whole project on top", async ({ page }) => {
    // Fourteen nodes that each hold one up: more than the list's twelve.
    const titles = Array.from({ length: 14 }, (_, i) => [`blocker ${i}`, `waiting ${i}`]).flat();
    const { project } = await cameraProject("summary", titles, Array.from({ length: 14 }, (_, i) => [2 * i, 2 * i + 1] as [number, number]));
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`${state.baseURL}/projects/${project}`);
    const summary = page.getByTestId("project-summary");
    await expect(summary).toBeVisible();
    expect(await overflows(page)).toBe(true);
    await toBottom(page);
    await pinnedAtTop(page, summary);
    await expect(summary.getByRole("heading", { name: "Whole project" })).toBeVisible();
  });

  test("a header taller than a third of the panel clamps its title and hold reason, each whole in its title attribute", async ({ page }) => {
    const reason = "Parked until the design settles, which needs the review of the layout, the panel and the filter, and a word from everyone involved in all three";
    const { project, n } = await cameraProject("tall", [longTitle("Held")], []);
    skift(["hold", n[0].reference, "--reason", reason, "-p", project]);
    const title = page.getByTestId("node-title");
    const held = page.getByTestId("node-hold").locator("p");

    await page.setViewportSize({ width: 1280, height: 1600 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    await expect(page.getByTestId("node-hold")).toBeVisible();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-tall", "false");
    await expect(title).not.toHaveAttribute("title");

    await page.setViewportSize({ width: 1280, height: 480 });
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-tall", "true");
    await expect(title).toHaveAttribute("title", longTitle("Held"));
    expect(await title.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe("2");
    await expect(held).toHaveAttribute("title", reason);
    expect(await held.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe("1");
  });

  // A held node with labels and an epic, whose header is tall.
  async function heldNode(tag: string) {
    const reason = "Parked until the design settles, which needs the review of the layout, the panel and the filter, and a word from everyone involved";
    const { project, n } = await cameraProject(tag, ["the epic it is in", longTitle("Held")], []);
    skift(["update", n[1].reference, "--parent", n[0].reference, "--label", "ui", "--label", "panel", "--label", "layout", "-p", project]);
    skift(["hold", n[1].reference, "--reason", reason, "-p", project]);
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    skift(["update", n[1].reference, "--body", Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1}: ${words}`).join("\n\n"), "-p", project]);
    // A long comment, so the Comments tab is taller than the panel too.
    skift(["comment", n[1].reference, Array.from({ length: 6 }, (_, i) => `Note ${i + 1}, for project-graph.spec.ts: ${words}`).join("\n\n"), "-p", project]);
    // Twenty nodes waiting on it, so its Dependency tab runs longer than
    // the panel too, and its section headings have to stick.
    for (let i = 0; i < 20; i++) skift(["link", n[1].reference, create(`waits on the held ${i}`, undefined, project).reference, "-p", project]);
    return { project, n };
  }

  // Scrolled to the bottom of the Dependency tab, the header is pinned as
  // its mode says, the tab strip right beneath it (headerPinned), and a
  // section heading right beneath the strip: the offset the headings use
  // (--panel-head on the tab) follows the header's mode.
  async function offsetsHold(page: Page, compact: boolean) {
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-compact", String(compact));
    expect(await overflows(page), "the panel scrolls").toBe(true);
    await toBottom(page);
    const under = await headerPinned(page);
    if (compact) {
      const rest = await box(page.getByTestId("node-detail-more"));
      expect(rest.y + rest.height, "the rest of the header has scrolled away").toBeLessThanOrEqual((await box(panel(page))).y + 1);
    }
    const tops = await page.getByTestId("section-heading").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(tops.some((t) => Math.abs(t - under) < 1.5), `a section heading sits at ${under}: ${tops.join(", ")}`).toBe(true);
  }

  test("in a short panel only the node's name stays pinned; the rest of the header scrolls away, and resizing in and out keeps every offset", async ({ page }) => {
    const { project, n } = await heldNode("compact");
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[1].number}&nodeTab=dependency`);
    await expect(page.getByTestId("node-hold")).toBeVisible();
    await offsetsHold(page, true);
    await page.setViewportSize({ width: 1280, height: 900 });
    await offsetsHold(page, false);
    await page.setViewportSize({ width: 1280, height: 360 });
    await offsetsHold(page, true);
  });


  test("switching tabs while scrolled down brings the new tab's top just under the strip, in either header mode", async ({ page }) => {
    const { project, n } = await heldNode("switch");
    const tabTop = async () => (await box(page.getByTestId("panel-tabpanel"))).y;
    for (const [height, compact] of [[900, false], [360, true]] as const) {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(`${state.baseURL}/projects/${project}?focus=${n[1].number}`);
      await expect(page.getByTestId("node-hold")).toBeVisible();
      await expect(page.getByTestId("node-detail")).toHaveAttribute("data-compact", String(compact));
      await toBottom(page);
      await page.locator('[role="tab"][data-tab="dependency"]').click();
      await expect(page.locator('[data-section="waits-on"]')).toBeVisible();
      const under = await headerPinned(page);
      expect(Math.abs((await tabTop()) - under), `at ${height}px`).toBeLessThan(1.5);
    }
  });
  test("a fresh load and a resize to the same height agree on compact", async ({ page }) => {
    const { project, n } = await heldNode("agree");
    const url = `${state.baseURL}/projects/${project}?focus=${n[1].number}`;
    const name = page.getByTestId("node-detail");
    const settledCompact = async () => {
      await expect(page.getByTestId("node-hold")).toBeVisible();
      await page.waitForTimeout(200);
      return name.getAttribute("data-compact");
    };
    for (const height of [360, 480, 560, 640, 760]) {
      await page.setViewportSize({ width: 1280, height });
      await page.goto(url);
      const fresh = await settledCompact();
      await page.setViewportSize({ width: 1280, height: 1100 });
      await page.goto(url);
      await settledCompact();
      await page.setViewportSize({ width: 1280, height });
      expect(await settledCompact(), `at ${height}px`).toBe(fresh);
    }
  });

  test("moving the focus to a node whose full header fits unclamps it, even when both clamp to the same height", async ({ page }) => {
    // Two nodes alike but for their titles' length, both long enough to
    // clamp to the same two lines: clamped, their headers are the same
    // height, so nothing resizes when the focus moves between them.
    const { project, n } = await cameraProject("refocus", ["refocus epic", longTitle("Long"), `${"Shorter, but still more than two lines on a card's header: ".repeat(2)}the end`], []);
    for (const i of [1, 2]) skift(["update", n[i].reference, "--parent", n[0].reference, "--label", "ui", "-p", project]);
    const name = page.getByTestId("node-detail");
    const fullHeight = async (i: number) => {
      await page.goto(`${state.baseURL}/projects/${project}?focus=${n[i].number}`);
      await expect(name).toHaveAttribute("data-loaded", "true");
      await expect(name).toHaveAttribute("data-tall", "false");
      return (await box(name)).height + (await box(page.getByTestId("node-detail-more"))).height;
    };
    await page.setViewportSize({ width: 1280, height: 1600 });
    const long = await fullHeight(1);
    const shorter = await fullHeight(2);
    expect(long - shorter, "the long title takes more lines than the shorter one").toBeGreaterThan(30);
    // A panel whose third falls halfway between the two full headers.
    const chrome = 1600 - (await box(panel(page))).height;
    await page.setViewportSize({ width: 1280, height: Math.round(1.5 * (long + shorter) + chrome) });
    await expect(name).toHaveAttribute("data-tall", "false");
    await page.getByPlaceholder("focus #…").fill(String(n[1].number));
    await page.keyboard.press("Enter");
    await expect(name.getByTestId("node-title")).toHaveAttribute("title", longTitle("Long"));
    await expect(name).toHaveAttribute("data-tall", "true");
    // Details in, so nothing about the header is still settling.
    await expect(name).toHaveAttribute("data-loaded", "true");
    await expect(page.getByText("loading details…")).toHaveCount(0);
    await page.goBack();
    await expect(name.getByTestId("node-title")).toContainText("Shorter");
    // At once: nothing else is going to re-measure it later.
    await expect(name).toHaveAttribute("data-tall", "false", { timeout: 500 });
    await expect(name.getByTestId("node-title")).not.toHaveAttribute("title");
  });

  test("keyboard focus moving up the list is never hidden under the sticky parts", async ({ page }) => {
    const titles = Array.from({ length: 14 }, (_, i) => [`blocker ${i}`, `waiting ${i}`]).flat();
    const { project } = await cameraProject("tabbing", titles, Array.from({ length: 14 }, (_, i) => [2 * i, 2 * i + 1] as [number, number]));
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`${state.baseURL}/projects/${project}`);
    const links = panel(page).locator(".panel-section-body button");
    await expect(links).toHaveCount(12);
    await links.last().focus();
    for (let i = 11; i > 0; i--) {
      await page.keyboard.press("Shift+Tab");
      await expect(links.nth(i - 1)).toBeFocused();
      expect(await uncovered(links.nth(i - 1)), `link ${i - 1} is hidden under a sticky part`).toBe(true);
    }
  });

  test("keyboard focus moving up a Dependency section is never hidden under its heading or the strip", async ({ page }) => {
    const titles = ["blocked a lot", ...Array.from({ length: 16 }, (_, i) => `blocker ${i}`)];
    const { project, n } = await cameraProject("tabbing-deps", titles, Array.from({ length: 16 }, (_, i) => [1 + i, 0] as [number, number]));
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&nodeTab=dependency`);
    const links = panel(page).locator('#panel-section-waits-on [data-testid="node-link"]');
    await expect(links).toHaveCount(16);
    await links.last().focus();
    for (let i = 15; i > 0; i--) {
      await page.keyboard.press("Shift+Tab");
      await expect(links.nth(i - 1)).toBeFocused();
      expect(await uncovered(links.nth(i - 1)), `row ${i - 1} is hidden under a sticky part`).toBe(true);
    }
  });
});

// Folding side-panel sections away (console#52).
test.describe("collapsible sections", () => {
  const toggleOf = (page: Page, id: string) => page.locator(`[data-section="${id}"]`).getByTestId("section-toggle");
  const bodyOf = (page: Page, id: string) => page.locator(`#panel-section-${id}`);

  // The fold is per section, per device, as it was before tabs; the
  // sections that fold are the Dependency tab's (console#108).
  test("collapsing Waits on hides it, follows the focus to another node, survives a reload, and expands again", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    const toggle = toggleOf(page, "waits-on");
    await expect(bodyOf(page, "waits-on")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAttribute("aria-controls", "panel-section-waits-on");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(bodyOf(page, "waits-on")).toBeHidden();

    await page.getByPlaceholder("focus #…").fill(String(g.c.number));
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("node-detail").getByTestId("node-title")).toHaveText("node c");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(bodyOf(page, "waits-on")).toBeHidden();

    await page.reload();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(bodyOf(page, "waits-on")).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(bodyOf(page, "waits-on")).toBeVisible();
  });

  test("Fold away Waits on: Finishing it unblocks moves up beneath the Waits on heading", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    await expect(bodyOf(page, "waits-on")).toBeVisible();
    const waits = page.locator('[data-testid="panel-section"]').filter({ has: page.locator('[data-section="waits-on"]') });
    const unblocks = page.locator('[data-section="unblocks"]');
    const before = (await unblocks.boundingBox())!.y;
    await toggleOf(page, "waits-on").click();
    await expect(bodyOf(page, "waits-on")).toBeHidden();
    const heading = (await page.locator('[data-section="waits-on"]').boundingBox())!;
    const waitsBox = (await waits.boundingBox())!;
    const after = (await unblocks.boundingBox())!.y;
    expect(after).toBeLessThan(before);
    // Directly beneath: the folded section is just its heading.
    expect(Math.abs(waitsBox.y + waitsBox.height - (heading.y + heading.height))).toBeLessThan(1.5);
    expect(after - (heading.y + heading.height)).toBeLessThan(3);
  });

  test("Tab reaches each heading, and Enter and Space toggle it", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    const toggles = page.getByTestId("graph-panel").getByTestId("section-toggle");
    const count = await toggles.count();
    expect(count).toBeGreaterThan(3);
    // Fold them all, so Tab goes heading to heading.
    for (let i = 0; i < count; i++) await toggles.nth(i).click();
    await toggles.first().focus();
    for (let i = 1; i < count; i++) {
      await page.keyboard.press("Tab");
      await expect(toggles.nth(i)).toBeFocused();
    }
    const last = toggles.nth(count - 1);
    await expect(last).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(last).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(last).toHaveAttribute("aria-expanded", "false");
  });

  test("a collapsed heading shows its count, and the hint only while expanded", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    const waits = page.locator('[data-section="waits-on"]');
    await expect(waits.getByTestId("section-toggle")).toHaveText("Waits on · 1");
    await expect(waits.getByText("open nodes it is held up by, directly or through others")).toBeVisible();
    await waits.getByTestId("section-toggle").click();
    await expect(waits.getByTestId("section-toggle")).toHaveText("Waits on · 1");
    await expect(waits.getByText("open nodes it is held up by, directly or through others")).toHaveCount(0);
    await waits.getByTestId("section-toggle").click();
    await expect(waits.getByText("open nodes it is held up by, directly or through others")).toBeVisible();
    for (const [id, text] of [
      ["unblocks", "Finishing it unblocks · 1"],
      ["waited-on-by", "Waited on by · 1"],
    ] as const) {
      await expect(page.locator(`[data-section="${id}"]`).getByTestId("section-toggle")).toHaveText(text);
    }
    // Comments are a tab now (console#108), counted on the tab.
    await expect(page.locator('[role="tab"][data-tab="comments"]').getByTestId("tab-count")).toHaveText("1");
  });

  test("Holding up the most folds away with nothing focused", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    const toggle = toggleOf(page, "holding-up");
    await expect(bodyOf(page, "holding-up")).toBeVisible();
    await toggle.click();
    await expect(bodyOf(page, "holding-up")).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("folding Find hides only its controls and reset: the filter stays on, its chips and count in view", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?filter=1&labels=graph-ui`);
    const toggle = page.getByTestId("filter-panel").getByTestId("section-toggle");
    await expect(page.getByTestId("filter-text")).toBeVisible();
    await page.getByTestId("filter-text").fill("node");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await expect(page.getByTestId("filter-count")).toBeVisible();
    await expect(page.getByTestId("find-chip-labels-graph-ui")).toBeVisible();
    await expect(page.getByTestId("filter-reset")).toHaveCount(0);
    await expect(card(page, g.a).locator("[data-dimmed]")).toHaveAttribute("data-dimmed", "true");
    // The text typed just before folding still reached the address.
    await expect(page).toHaveURL(/[?&]q=node(&|$)/);
    // "/" unfolds it, with the cursor in the text box.
    await page.locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeFocused();
  });

  test("The choice follows the reader: Waits on folded on one node is folded on the next", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    await expect(bodyOf(page, "waits-on")).toBeVisible();
    await toggleOf(page, "waits-on").click();
    await expect(bodyOf(page, "waits-on")).toBeHidden();
    await card(page, g.a).click();
    await expect(page.getByTestId("node-detail").getByTestId("node-title")).toHaveText("node a");
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "false");
    await expect(bodyOf(page, "waits-on")).toBeHidden();
  });

  // A node with many blockers and many dependents, so the Dependency tab's
  // sections run longer than the panel and their headings stick.
  async function crowded(tag: string) {
    const titles = ["crowded", ...Array.from({ length: 24 }, (_, i) => `before ${i}`), ...Array.from({ length: 24 }, (_, i) => `after ${i}`)];
    const links: [number, number][] = [
      ...Array.from({ length: 24 }, (_, i) => [1 + i, 0] as [number, number]),
      ...Array.from({ length: 24 }, (_, i) => [0, 25 + i] as [number, number]),
    ];
    const { project, n } = await cameraProject(tag, titles, links);
    return { project, node: n[0] };
  }

  test("folding a section whose heading is stuck keeps the heading, and the keyboard's focus, in view under the tab strip", async ({ page }) => {
    // Waits on long enough that folding it clamps the panel's scroll: the
    // browser's own scroll anchoring can't keep the place then. Sections
    // below it, so the fold clamps the scroll partway, not to 0.
    const { project, node } = await crowded("fold-stuck");
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${node.number}&nodeTab=dependency`);
    await expect(page.locator('#panel-section-waits-on [data-testid="node-link"]')).toHaveCount(24);
    const panelEl = page.getByTestId("graph-panel");
    await panelEl.evaluate((el) => (el.scrollTop = 500));
    const toggle = toggleOf(page, "waits-on");
    // Clicked where it is stuck (a click focuses it without scrolling first).
    await toggle.click();
    await expect(bodyOf(page, "waits-on")).toBeHidden();
    await expect(toggle).toBeFocused();
    const p = (await panelEl.boundingBox())!;
    const strip = (await page.getByTestId("panel-tab-strip").boundingBox())!;
    const t = (await toggle.boundingBox())!;
    expect(t.y).toBeGreaterThanOrEqual(strip.y + strip.height - 1);
    expect(t.y + t.height).toBeLessThanOrEqual(p.y + p.height);
    expect(
      await toggle.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!top && el.contains(top);
      }),
    ).toBe(true);
  });

  test("with other sections folded, an expanded section's heading still sticks beneath the tab strip", async ({ page }) => {
    const { project, node } = await crowded("fold-others");
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${node.number}&nodeTab=dependency`);
    await expect(page.locator('#panel-section-waited-on-by [data-testid="node-link"]')).toHaveCount(24);
    for (const id of ["waits-on", "unblocks"]) await toggleOf(page, id).click();
    const panelEl = page.getByTestId("graph-panel");
    // Partway into Waited on by, which runs on below the fold.
    await panelEl.evaluate((el) => (el.scrollTop = 300));
    const strip = (await page.getByTestId("panel-tab-strip").boundingBox())!;
    const heading = (await page.locator('[data-section="waited-on-by"]').boundingBox())!;
    expect(Math.abs(heading.y - (strip.y + strip.height))).toBeLessThan(1.5);
  });

  test("the toolbar button unfolds a folded Find with the cursor in its text box", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?filter=1`);
    const toggle = page.getByTestId("filter-panel").getByTestId("section-toggle");
    await toggle.click();
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await page.getByTestId("filter-close").click();
    await page.getByTestId("filter-toggle").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeFocused();
  });

  test("a chip's X and Escape still work while Find is folded", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?filter=1&labels=graph-ui`);
    await page.getByTestId("filter-panel").getByTestId("section-toggle").click();
    await page.getByRole("button", { name: "Remove label graph-ui" }).click();
    await expect(page).not.toHaveURL(/labels=/);
    await expect(page.locator('[data-dimmed="true"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await expect(page).not.toHaveURL(/filter=/);
  });

  test("a folded section stays findable: the browser's find-in-page match unfolds it", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    await toggleOf(page, "waits-on").click();
    const body = bodyOf(page, "waits-on");
    await expect(body).toHaveAttribute("hidden", "until-found");
    // What the browser fires on a find-in-page match inside it.
    await body.evaluate((el) => el.dispatchEvent(new Event("beforematch")));
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
  });

  test("two tabs folding different sections keep both folds", async ({ page, context }) => {
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    const other = await context.newPage();
    await other.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    // Both tabs up and settled before either folds anything.
    await expect(toggleOf(page, "waited-on-by")).toBeVisible();
    await expect(toggleOf(other, "waited-on-by")).toBeVisible();
    await toggleOf(page, "waits-on").click();
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "false");
    await toggleOf(other, "waited-on-by").click();
    await expect(toggleOf(other, "waited-on-by")).toHaveAttribute("aria-expanded", "false");
    // The other tab follows along as it happens, and a reload keeps both.
    await expect(toggleOf(page, "waited-on-by")).toHaveAttribute("aria-expanded", "false");
    await expect(toggleOf(other, "waits-on")).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "false");
    await expect(toggleOf(page, "waited-on-by")).toHaveAttribute("aria-expanded", "false");
    // The other tab clears storage: this one follows, every section open.
    await other.evaluate(() => localStorage.clear());
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "true");
    await expect(toggleOf(page, "waited-on-by")).toHaveAttribute("aria-expanded", "true");
    await other.close();
  });

  test("anything but section ids in the stored set is dropped, and a bad value folds nothing", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("steading.graph.collapsedSections", JSON.stringify([1, null, "waits-on"])));
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}&nodeTab=dependency`);
    await expect(toggleOf(page, "waits-on")).toHaveAttribute("aria-expanded", "false");
    await toggleOf(page, "unblocks").click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("steading.graph.collapsedSections")))
      .toBe(JSON.stringify(["waits-on", "unblocks"]));
  });
});

// A new focus starts the side panel at its top; a refresh keeps the place
// (console#58).
test.describe("panel scroll on a new focus", () => {
  const scrollTop = (page: Page) => panel(page).evaluate((el) => el.scrollTop);
  const toBottom = async (page: Page) => {
    await panel(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await scrollTop(page), "the panel scrolled down").toBeGreaterThan(100);
  };
  const titled = (page: Page, title: string) => expect(page.getByTestId("node-detail").getByTestId("node-title")).toHaveText(title);
  const longBody = (who: string) => Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of ${who}'s long description.`).join("\n\n");

  // Two long reads, the first blocking the second, so each one's panel
  // overflows and links to the other.
  async function longReads(tag: string) {
    const { project, n } = await cameraProject(tag, ["first read", "second read"], [[0, 1]]);
    for (const m of n) skift(["update", m.reference, "--body", longBody(m.reference), "-p", project]);
    return { project, first: n[0], second: n[1] };
  }
  async function openRead(page: Page, project: string, node: Filed, title: string) {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${node.number}`);
    await titled(page, title);
    await expect(page.getByTestId("node-body")).toContainText("Paragraph 40");
  }

  test("A new focus starts at the top: a link in the panel", async ({ page }) => {
    // A node many wait on, so its Dependency tab (console#108) runs longer
    // than the panel and the link is far down it.
    const titles = ["many wait", ...Array.from({ length: 30 }, (_, i) => `waiting ${i}`)];
    const { project, n } = await cameraProject("scroll-link", titles, Array.from({ length: 30 }, (_, i) => [0, 1 + i] as [number, number]));
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&nodeTab=dependency`);
    await titled(page, "many wait");
    await expect(page.locator('#panel-section-waited-on-by [data-testid="node-link"]')).toHaveCount(30);
    await toBottom(page);
    // Clicked where it is, without Playwright scrolling the panel to it first.
    const link = panel(page).locator("#panel-section-waited-on-by").getByRole("button", { name: /waiting 29/ });
    await link.evaluate((el) => (el as HTMLElement).click());
    await expect(page).toHaveURL(new RegExp(`focus=${n[30].number}`));
    await titled(page, "waiting 29");
    await expect.poll(() => scrollTop(page)).toBe(0);
  });

  test("A new focus starts at the top: a card click", async ({ page }) => {
    const { project, first, second } = await longReads("scroll-card");
    await openRead(page, project, first, "first read");
    await toBottom(page);
    await card(page, second).click();
    await titled(page, "second read");
    await expect.poll(() => scrollTop(page)).toBe(0);
  });

  test("A new focus starts at the top: the focus box, and back to the whole project", async ({ page }) => {
    const { project, first, second } = await longReads("scroll-box");
    await openRead(page, project, first, "first read");
    await toBottom(page);
    await page.getByPlaceholder("focus #…").fill(second.reference);
    await page.getByPlaceholder("focus #…").press("Enter");
    await titled(page, "second read");
    await expect.poll(() => scrollTop(page)).toBe(0);

    // From a focused node to none: first's card again, then clicked to unfocus.
    await openRead(page, project, first, "first read");
    await toBottom(page);
    await card(page, first).click();
    await expect(page).not.toHaveURL(/focus=/);
    await expect.poll(() => scrollTop(page)).toBe(0);
  });

  test("Back and Forward start each node at its top", async ({ page }) => {
    const { project, first, second } = await longReads("scroll-history");
    await openRead(page, project, first, "first read");
    await card(page, second).click();
    await titled(page, "second read");
    await expect(page.getByTestId("node-body")).toContainText("Paragraph 40");
    await toBottom(page);
    await page.goBack();
    await titled(page, "first read");
    await expect.poll(() => scrollTop(page)).toBe(0);
    await toBottom(page);
    await page.goForward();
    await titled(page, "second read");
    await expect.poll(() => scrollTop(page)).toBe(0);
  });

  test("A refresh keeps your place", async ({ page }) => {
    // A node many wait on, read on its Dependency tab, whose rows a refresh
    // redraws.
    const titles = ["many wait", ...Array.from({ length: 30 }, (_, i) => `waiting ${i}`)];
    const { project, n } = await cameraProject("scroll-refresh", titles, Array.from({ length: 30 }, (_, i) => [0, 1 + i] as [number, number]));
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&nodeTab=dependency`);
    await expect(page.locator('#panel-section-waited-on-by [data-testid="node-link"]')).toHaveCount(30);
    await panel(page).evaluate((el) => (el.scrollTop = 300));
    // The graph data changes under the focused node, and the page reads
    // it: a node waiting on it is renamed, a row of the same height.
    skift(["update", n[20].reference, "--title", "waiting 19, renamed", "-p", project]);
    await refetch(page);
    await expect(panel(page)).toContainText("waiting 19, renamed");
    expect(await scrollTop(page)).toBe(300);
  });
});

test.describe("filter results", () => {
  const rp = `${slug}-results`;
  // A long chain, so fitting the whole graph zooms well out: locating a
  // node then has to move and zoom the camera. Linked last to first, so the
  // canvas draws it right to left by number, and the list's order can't
  // pass for number order. Three "fruit" cards are drawn; a done one and
  // one with no edges match but aren't. A done one with no edges, labeled
  // "seed" alone, is hidden by both toggles.
  const chain = ["red apple", "plain one", "red berry", "plain two", "plain three", "red cherry", "plain four", "plain five"];
  const r = {} as Record<"apple" | "berry" | "cherry" | "two" | "date" | "elder" | "fig" | "grape", Filed>;
  let n: Filed[] = [];
  test.beforeAll(() => {
    skift(["project", "create", rp, "--slug", rp]);
    n = chain.map((t) => create(t, undefined, rp));
    for (let i = 1; i < n.length; i++) skift(["link", n[i].reference, n[i - 1].reference, "-p", rp]);
    [r.apple, r.berry, r.two, r.cherry] = [n[0], n[2], n[3], n[5]];
    r.date = create("red date", undefined, rp);
    skift(["link", r.apple.reference, r.date.reference, "-p", rp]);
    r.elder = create("red elder", undefined, rp);
    // Open, its one edge to the done node: hidden for having no drawn edge,
    // though Show done would draw it by drawing that neighbor.
    r.fig = create("red fig", undefined, rp);
    skift(["link", r.date.reference, r.fig.reference, "-p", rp]);
    for (const x of [r.date, r.elder, r.fig]) skift(["update", x.reference, "--label", "fruit", "-p", rp]);
    // "pick" too (--label sets the whole list): exactly three matches, all drawn.
    for (const x of [r.apple, r.berry, r.cherry]) skift(["update", x.reference, "--label", "fruit", "--label", "pick", "-p", rp]);
    skift(["complete", r.date.reference, "--result", "eaten, for project-graph.spec.ts", "-p", rp]);
    r.grape = create("red grape", undefined, rp);
    skift(["update", r.grape.reference, "--label", "seed", "-p", rp]);
    skift(["complete", r.grape.reference, "--result", "eaten, for project-graph.spec.ts", "-p", rp]);
    // A word found nowhere but this comment.
    skift(["comment", r.two.reference, "a quokka was seen here, for project-graph.spec.ts", "-p", rp]);
  });

  const visit = async (page: Page, query: string) => {
    await page.goto(`${state.baseURL}/projects/${rp}${query}`);
    await expect(page.getByTestId("filter-results")).toBeVisible();
    await settled(page);
  };
  const rows = (page: Page) => page.getByTestId("filter-result");
  const heading = (page: Page) => page.locator('[data-section="results"]').getByTestId("section-toggle");
  const zoomOf = async (page: Page) =>
    Number(/scale\(([\d.]+)\)/.exec(await page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform))![1]);
  // The smallest text on a card, its reference (11px), as drawn on screen:
  // its font size times the canvas's zoom.
  const referencePx = async (page: Page, x: Filed) =>
    parseFloat(await card(page, x).getByTestId("card-reference").evaluate((el) => getComputedStyle(el).fontSize)) * (await zoomOf(page));
  // How far a card's center is from the canvas's, as fractions of its size.
  async function offCenter(page: Page, x: Filed) {
    const c = (await card(page, x).boundingBox())!;
    const v = (await page.locator(".react-flow").boundingBox())!;
    return {
      x: Math.abs(c.x + c.width / 2 - (v.x + v.width / 2)) / v.width,
      y: Math.abs(c.y + c.height / 2 - (v.y + v.height / 2)) / v.height,
    };
  }

  test("a label filter matching three drawn nodes lists them as three matches, in the canvas's order", async ({ page }) => {
    await visit(page, "?filter=1&labels=pick");
    await expect(heading(page)).toHaveText("3 matches");
    await expect(rows(page)).toHaveCount(3);
    // The chain runs left to right on one row, from the last node created
    // to the first, so the list reads cherry, berry, apple, as the cards do.
    await expect(rows(page)).toHaveText([/red cherry/, /red berry/, /red apple/]);
    const xs = await Promise.all([r.cherry, r.berry, r.apple].map(async (x) => (await card(page, x).boundingBox())!.x));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    // Each row shows the node's reference and title.
    await expect(rows(page).nth(1)).toContainText(r.berry.reference);
  });

  test("Focus a hit from the list: double-clicking the second row focuses its node, the search kept; Back returns to the search", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    const filtered = page.url();
    const second = rows(page).nth(1);
    await expect(second).toContainText(r.berry.reference);
    await expect(second).toHaveAttribute("title", "Click to center the canvas on it; double-click to focus it");

    await second.dblclick();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${r.berry.number}(&|$)`));
    await expect(page).toHaveURL(/[?&]filter=true/);
    await expect(page).toHaveURL(/[?&]labels=fruit/);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page.getByTestId("node-detail")).toContainText(r.berry.reference);

    await page.goBack();
    await expect(page).toHaveURL(filtered);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(rows(page)).toHaveCount(3);
    await expect(page).not.toHaveURL(/[?&]focus=/);
  });

  test("Locate a hit without focusing it: the second row centers its card at a legible zoom and rings it", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    const url = page.url();
    // Fitted to its hits, the chain is too wide to read.
    expect(await referencePx(page, r.berry)).toBeLessThan(10);

    await rows(page).nth(1).click();
    await expect(card(page, r.berry).getByTestId("card-located")).toBeAttached();
    await settled(page);
    const off = await offCenter(page, r.berry);
    expect(off.x, "centered across").toBeLessThan(0.1);
    expect(off.y, "centered down").toBeLessThan(0.1);
    expect(await referencePx(page, r.berry)).toBeGreaterThanOrEqual(10);
    // No node is focused, filter mode stays open, and the address is as it
    // was: camera position is not address state.
    expect(page.url()).toBe(url);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page.getByTestId("node-detail")).toHaveCount(0);
    await expect(rows(page).nth(1)).toHaveAttribute("aria-current", "true");
    await expect(rows(page).nth(0)).not.toHaveAttribute("aria-current");
    // The ring goes once it has played.
    await expect(card(page, r.berry).getByTestId("card-located")).toHaveCount(0, { timeout: 3000 });

    // Another row moves the camera on, and becomes the current one.
    await rows(page).nth(2).click();
    await expect(card(page, r.apple).getByTestId("card-located")).toBeAttached();
    await settled(page);
    expect((await offCenter(page, r.apple)).x).toBeLessThan(0.1);
    await expect(rows(page).nth(2)).toHaveAttribute("aria-current", "true");
    await expect(rows(page).nth(1)).not.toHaveAttribute("aria-current");
  });

  test("hovering a row points its node out in place: a jump and a ring, with nothing else moving", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    const viewport = () => page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform);
    // Where every card is laid, and every edge's path.
    const placed = () =>
      page.evaluate(() => [
        ...[...document.querySelectorAll<HTMLElement>(".react-flow__node")].map((el) => `${el.dataset.id} ${el.style.transform}`),
        ...[...document.querySelectorAll(".react-flow__edge path")].map((el) => el.getAttribute("d")),
      ]);
    const [camera, layout] = [await viewport(), await placed()];
    const berry = card(page, r.berry).locator("[data-card]");

    await rows(page).nth(1).hover();
    await expect(berry).toHaveAttribute("data-preview", "true");
    // The jump: an animation that scales the card up and back.
    expect(await berry.evaluate((el) => el.getAnimations().map((a) => (a as CSSAnimation).animationName))).toContain("graph-jump");
    await expect(berry).toHaveCSS("outline-style", "solid");
    await expect(card(page, r.apple).locator("[data-card]")).not.toHaveAttribute("data-preview");
    // Only the hovered row's card: the camera, the layout and the edges stay.
    await page.waitForTimeout(500);
    expect(await viewport()).toBe(camera);
    expect(await placed()).toEqual(layout);
    await expect(page).not.toHaveURL(/focus=/);

    // Leaving the row lets the card go.
    await page.getByTestId("filter-text").hover();
    await expect(berry).not.toHaveAttribute("data-preview");
  });

  test("Hits hidden by a view toggle: a done match is counted, and turning on Show done lists it", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    const line = page.getByTestId("filter-hidden-done");
    await expect(line).toHaveText(/^1 more node matches but is hidden by Show done\./);
    await expect(rows(page).filter({ hasText: "red date" })).toHaveCount(0);
    // The heading counts every match, drawn or hidden: three drawn, the
    // done one, and two open ones with no drawn edge.
    await expect(heading(page)).toHaveText("6 matches");
    await line.getByRole("button").click();
    await expect(page.getByLabel("show done")).toBeChecked();
    await expect(page).toHaveURL(/[?&]closed=true/);
    await expect(rows(page).filter({ hasText: "red date" })).toHaveCount(1);
    // Drawing the done node draws fig, its open neighbor, too; elder is
    // still hidden, and still counted.
    await expect(rows(page).filter({ hasText: "red fig" })).toHaveCount(1);
    await expect(heading(page)).toHaveText("6 matches");
    await expect(line).toHaveCount(0);
  });

  test("with no match drawn, the hidden line says how many match, not how many more, and no empty state shows", async ({ page }) => {
    await visit(page, "?filter=1&q=date");
    await expect(rows(page)).toHaveCount(0);
    // The heading counts it, so it agrees with the line below.
    await expect(heading(page)).toHaveText("1 match");
    await expect(page.getByTestId("filter-hidden-done")).toHaveText(/^1 node matches but is hidden by Show done\./);
    await expect(page.getByTestId("filter-results-empty")).toHaveCount(0);
  });

  test("open matches with no drawn edge are counted under Show unconnected, even one Show done would draw, and turning it on lists them", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    const line = page.getByTestId("filter-hidden-unconnected");
    // Elder has no edges; fig's only edge is to the done node. Both are
    // open, so neither is counted under Show done.
    await expect(line).toHaveText(/^2 more nodes match but are hidden by Show unconnected\./);
    await expect(page.getByTestId("filter-hidden-done")).toHaveText(/^1 more node matches/);
    await line.getByRole("button").click();
    await expect(page.getByLabel("show unconnected")).toBeChecked();
    await expect(rows(page).filter({ hasText: "red elder" })).toHaveCount(1);
    await expect(rows(page).filter({ hasText: "red fig" })).toHaveCount(1);
    await expect(line).toHaveCount(0);
    // The done match is still hidden, by Show done alone.
    await expect(page.getByTestId("filter-hidden-done")).toBeVisible();
  });

  test("Scenario: Unconnected first. The line for hits hidden by Show unconnected comes before the line for hits hidden by Show done", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    await expect(page.getByLabel("show unconnected")).not.toBeChecked();
    await expect(page.getByLabel("show done")).not.toBeChecked();
    await expect(page.getByTestId(/^filter-hidden-/)).toHaveCount(2);
    expect(await page.getByTestId(/^filter-hidden-/).evaluateAll((els) => els.map((el) => el.dataset.testid))).toEqual([
      "filter-hidden-unconnected",
      "filter-hidden-done",
    ]);
  });

  test("a hit hidden by both toggles is named in rail order, Show unconnected and Show done, on the last line", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit,seed");
    const both = page.getByTestId("filter-hidden-both");
    await expect(both).toHaveText(/^1 more node matches but is hidden by Show unconnected and Show done\./);
    await expect(both.getByRole("button")).toHaveText("Turn both on");
    expect(await page.getByTestId(/^filter-hidden-/).evaluateAll((els) => els.map((el) => el.dataset.testid))).toEqual([
      "filter-hidden-unconnected",
      "filter-hidden-done",
      "filter-hidden-both",
    ]);
  });

  test("at the panel's narrowest, no toggle's name on a hidden-hits line breaks: Show stays with its thing", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit,seed");
    await page.getByTestId("panel-resize").focus();
    await page.keyboard.press("Home");
    await expect(page.getByTestId("panel-resize")).toHaveAttribute("aria-valuenow", "280");
    const names = page.getByTestId("filter-toggle-name");
    await expect(names).toHaveText(["Show unconnected", "Show done", "Show unconnected", "Show done"]);
    // A span that wraps draws one box per line.
    expect(await names.evaluateAll((els) => els.map((el) => el.getClientRects().length))).toEqual([1, 1, 1, 1]);
  });

  test("a text match in a comment says so, with the snippet and the match marked", async ({ page }) => {
    await visit(page, "?filter=1&q=quokka&qComments=true");
    await expect(rows(page)).toHaveCount(1);
    const row = rows(page).first();
    await expect(row).toContainText(r.two.reference);
    const where = row.getByTestId("filter-result-where");
    // An icon says where, its words kept for screen readers and the tooltip.
    await expect(where).toHaveText(/^in a comment: a quokka was seen here/);
    await expect(where.locator('[title="in a comment"] svg')).toBeVisible();
    await expect(where.locator("mark")).toHaveText("quokka");
    // A title match is marked in the title, with no "in ..." line.
    await page.goto(`${state.baseURL}/projects/${rp}?filter=1&q=berry&qBody=false`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().locator("mark")).toHaveText("berry");
    await expect(rows(page).first().getByTestId("filter-result-where")).toHaveCount(0);
  });

  test("no matches: the list says so, and its reset clears the filter", async ({ page }) => {
    await visit(page, "?filter=1&q=nowhereatall");
    await expect(heading(page)).toHaveText("0 matches");
    await expect(page.getByTestId("filter-results-empty")).toContainText("No matches");
    await page.getByTestId("filter-results-reset").click();
    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    // Nothing filters, so there is no list.
    await expect(page.getByTestId("filter-results")).toHaveCount(0);
  });

  test("a long unbroken snippet or title wraps: the panel never scrolls sideways in filter mode", async ({ page }) => {
    // The hard-text fixture's body holds a long URL with no spaces.
    await page.goto(`${state.baseURL}/projects/${layoutSlug}?filter=1&q=github`);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByTestId("filter-result-where")).toContainText("github.com/steading-ai");
    await expectNoHorizontalOverflow(panel(page), "side panel listing a URL snippet");
    // A title that is one long word.
    const own = await cameraProject("wrap", ["x".repeat(160), "plain"], [[0, 1]]);
    await page.goto(`${state.baseURL}/projects/${own.project}?filter=1&q=${"x".repeat(20)}`);
    await expect(rows(page)).toHaveCount(1);
    await expectNoHorizontalOverflow(panel(page), "side panel listing a 160-character title");
  });

  test("a hovered row that stops matching lets its card go, though no pointer left it", async ({ page }) => {
    const { project, n } = await cameraProject("stuck-hover", ["kiwi one", "kiwi two", "kiwi three"], [[0, 1], [1, 2]]);
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=kiwi`);
    await expect(rows(page)).toHaveCount(3);
    const two = card(page, n[1]).locator("[data-card]");
    await rows(page).filter({ hasText: "kiwi two" }).hover();
    await expect(two).toHaveAttribute("data-preview", "true");
    // Typing (fill moves no pointer) takes the row away from under it.
    await page.getByTestId("filter-text").fill("kiwi one");
    await expect(rows(page)).toHaveCount(1);
    await expect(two).toHaveAttribute("data-dimmed", "true");
    await expect(two).not.toHaveAttribute("data-preview");
    // Forgotten, not just hidden: with the pointer gone from the list, the
    // row coming back brings no preview with it.
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
    await page.getByTestId("filter-text").fill("kiwi");
    await expect(rows(page)).toHaveCount(3);
    await expect(two).not.toHaveAttribute("data-preview");
  });

  test("a focused row whose node a refresh stops matching lets its card go", async ({ page }) => {
    const { project, n } = await cameraProject("stuck-focus", ["kiwi one", "kiwi two", "kiwi three"], [[0, 1], [1, 2]]);
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=kiwi&qBody=false`);
    await expect(rows(page)).toHaveCount(3);
    const two = card(page, n[1]).locator("[data-card]");
    await rows(page).filter({ hasText: "kiwi two" }).focus();
    await expect(two).toHaveAttribute("data-preview", "true");
    skift(["update", n[1].reference, "--title", "plum two", "-p", project]);
    await refetch(page);
    await expect(rows(page)).toHaveCount(2);
    await expect(two).not.toHaveAttribute("data-preview");
  });

  test("a row reached by keyboard keeps its card pointed out after the pointer leaves; a clicked one doesn't", async ({ page }) => {
    await visit(page, "?filter=1&labels=pick");
    const [cherry, berry] = [card(page, r.cherry).locator("[data-card]"), card(page, r.berry).locator("[data-card]")];
    // A click focuses the button (in Chrome), but the preview follows the
    // pointer: once it leaves, the card is let go.
    await rows(page).nth(0).click();
    await page.getByTestId("filter-text").hover();
    await expect(rows(page).nth(0)).toBeFocused();
    await expect(cherry).not.toHaveAttribute("data-preview");
    // Tab to the next row: keyboard focus holds its preview, wherever the
    // pointer is.
    await page.keyboard.press("Tab");
    await expect(rows(page).nth(1)).toBeFocused();
    await expect(berry).toHaveAttribute("data-preview", "true");
    await page.getByTestId("filter-text").hover();
    await expect(berry).toHaveAttribute("data-preview", "true");
    // Focus moving on lets it go.
    await page.getByTestId("filter-text").focus();
    await expect(berry).not.toHaveAttribute("data-preview");
  });

  // An 8-card chain, half of it labeled "even", fitted to its hits, for the
  // scenarios where something else takes the camera from a locate.
  async function evenChain(tag: string) {
    const titles = Array.from({ length: 8 }, (_, i) => `kiwi ${i + 1}`);
    const own = await cameraProject(tag, titles, titles.slice(1).map((_, i) => [i, i + 1] as [number, number]));
    for (const x of [own.n[1], own.n[3], own.n[5], own.n[7]]) skift(["update", x.reference, "--label", "even", "-p", own.project]);
    return own;
  }
  // A refresh that changes the graph's shape: a new first link in the chain.
  async function reshape(page: Page, project: string, first: Filed) {
    const added = create("kiwi added", undefined, project);
    skift(["link", added.reference, first.reference, "-p", project]);
    await refetch(page);
    await expect(card(page, added)).toBeVisible();
    await page.waitForTimeout(800);
    await settled(page);
  }

  test("a locate a hits fit takes the camera from is dropped: a later refresh doesn't bring the camera back to it", async ({ page }) => {
    const { project, n } = await evenChain("taken-by-fit");
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=kiwi`);
    await expect(rows(page)).toHaveCount(8);
    await settled(page);
    // Click a row, and before its glide ends, include a label: a new
    // settled filter, whose hits fit takes the camera.
    await rows(page).filter({ hasText: "kiwi 7" }).click();
    await pickLabel(page, "even");
    await expect(page).toHaveURL(/[?&]labels=even/);
    await page.waitForTimeout(800);
    await settled(page);
    await expect(card(page, n[6]).getByTestId("card-located")).toHaveCount(0);
    await reshape(page, project, n[0]);
    // Still no ring on kiwi 7, and the camera hasn't gone back to it.
    await expect(card(page, n[6]).getByTestId("card-located")).toHaveCount(0);
    expect((await offCenter(page, n[6])).x).toBeGreaterThan(0.2);
  });

  test("a locate the zoom buttons cut short is dropped: no ring, and a later refresh doesn't bring the camera back to it", async ({ page }) => {
    const { project, n } = await evenChain("taken-by-zoom");
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=kiwi`);
    await expect(rows(page)).toHaveCount(8);
    await settled(page);
    await rows(page).filter({ hasText: "kiwi 7" }).click();
    await page.locator(".react-flow__controls-zoomout").click();
    await page.waitForTimeout(800);
    await settled(page);
    await expect(card(page, n[6]).getByTestId("card-located")).toHaveCount(0);
    const off = (await offCenter(page, n[6])).x;
    await reshape(page, project, n[0]);
    await expect(card(page, n[6]).getByTestId("card-located")).toHaveCount(0);
    // Where the zoom left it, give or take the refresh keeping the middle
    // card in place: not pulled back to the middle.
    expect((await offCenter(page, n[6])).x).toBeGreaterThan(Math.min(0.1, off / 2));
  });

  test("a locate made while comments load isn't pulled away by the hits fit that follows", async ({ page }) => {
    // Hold every comment read for a while, so the filter's hits aren't
    // settled, and its fit waits, when the row is clicked.
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      await new Promise((done) => setTimeout(done, 3000));
      await route.continue();
    });
    await page.goto(`${state.baseURL}/projects/${rp}?filter=1&labels=pick&q=red&qComments=true`);
    await expect(page.getByTestId("filter-count")).toHaveAttribute("data-texts", "loading");
    await rows(page).nth(1).click();
    await expect(card(page, r.berry).getByTestId("card-located")).toBeAttached();
    await expect(page.getByTestId("filter-count")).not.toHaveAttribute("data-texts", { timeout: 15000 });
    await page.waitForTimeout(800);
    await settled(page);
    expect((await offCenter(page, r.berry)).x).toBeLessThan(0.1);
    expect(await referencePx(page, r.berry)).toBeGreaterThanOrEqual(10);
  });

  test("a relayout landing mid-glide doesn't leave the locate short: the card still ends up centered", async ({ page }) => {
    const titles = Array.from({ length: 8 }, (_, i) => `glide ${i + 1}`);
    const { project, n } = await cameraProject("mid-glide", titles, titles.slice(1).map((_, i) => [i, i + 1] as [number, number]));
    // A refresh's per-node reads can be held, so its relayout lands the
    // moment they are let go: just after the click, inside the 400ms glide.
    let hold = false;
    let held = 0;
    const waiting: (() => void)[] = [];
    const release = () => waiting.splice(0).forEach((go) => go());
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      if (hold) {
        held++;
        await new Promise<void>((go) => waiting.push(go));
      }
      await route.continue();
    });
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=glide`);
    await expect(rows(page)).toHaveCount(8);
    await settled(page);
    // A change of shape waiting in skift, read the moment the row is
    // clicked: a new first link in the chain, which moves every card a
    // column along, the clicked one included.
    const added = create("glide added", undefined, project);
    skift(["link", added.reference, n[0].reference, "-p", project]);
    hold = true;
    await refetch(page);
    await expect.poll(() => held).toBeGreaterThan(0);
    // When the new card appears, and when the camera last moved: the
    // relayout must land while the glide is still going, or this test
    // proves nothing.
    await page.evaluate((id) => {
      const w = window as unknown as { __added?: number; __moved?: number };
      new MutationObserver(() => (w.__moved = performance.now())).observe(document.querySelector(".react-flow__viewport")!, { attributes: true, attributeFilter: ["style"] });
      new MutationObserver((_, watch) => {
        if (!document.querySelector(`[data-id="${id}"]`)) return;
        w.__added = performance.now();
        watch.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    }, added.id);
    await rows(page).nth(6).click();
    hold = false;
    release();
    await expect(card(page, added)).toBeVisible();
    await expect(card(page, n[6]).getByTestId("card-located")).toBeAttached();
    await settled(page);
    const { __added, __moved } = await page.evaluate(() => {
      const w = window as unknown as { __added?: number; __moved?: number };
      return { __added: w.__added, __moved: w.__moved };
    });
    expect(__added! + 50, "the relayout landed mid-glide").toBeLessThan(__moved!);
    const off = await offCenter(page, n[6]);
    expect(off.x).toBeLessThan(0.1);
    expect(off.y).toBeLessThan(0.1);
  });

  test("a row clicked before its node is laid out locates it once the layout lands", async ({ page }) => {
    await visit(page, "?filter=1&labels=fruit");
    // Turn on Show done, and click the date's row the moment it is listed,
    // before the layout that draws its card can land (ELK lays out
    // asynchronously): the row comes with the toggle, the card after.
    const drawnAtClick = await page.evaluate(
      ({ title, id }) =>
        new Promise<boolean>((done) => {
          const row = () => [...document.querySelectorAll<HTMLElement>('[data-testid="filter-result"]')].find((e) => e.textContent?.includes(title));
          new MutationObserver((_, watch) => {
            const found = row();
            if (!found) return;
            watch.disconnect();
            const drawn = !!document.querySelector(`[data-id="${id}"]`);
            found.click();
            done(drawn);
          }).observe(document.body, { childList: true, subtree: true });
          document.querySelector<HTMLElement>('[data-testid="filter-show-done"]')!.click();
        }),
      { title: "red date", id: r.date.id },
    );
    expect(drawnAtClick, "the card isn't drawn yet when its row is clicked").toBe(false);
    await expect(card(page, r.date).getByTestId("card-located")).toBeAttached();
    await settled(page);
    expect((await offCenter(page, r.date)).x).toBeLessThan(0.1);
    expect(await referencePx(page, r.date)).toBeGreaterThanOrEqual(10);
  });
});

// Search highlights mark hits only (console#84): a card another facet dims
// shows none, whatever its title holds.
test.describe("search highlights on dimmed cards", () => {
  test("A dimmed card loses its highlight: excluding the state of one of three title hits unboxes it, and clearing the exclusion boxes it again", async ({ page }) => {
    // "panel three" waits on the other two, so it is blocked; they
    // are ready.
    const { project, n } = await cameraProject("dim-highlight", ["panel one", "panel two", "panel three"], [[0, 2]]);
    skift(["link", n[1].reference, n[2].reference, "-p", project]);
    // Each painted range, by the node it sits in (see console#13's test).
    const paintedIn = () =>
      page.evaluate(() =>
        [...(CSS.highlights.get("graph-search") ?? [])].map((r) => (r as Range).startContainer.parentElement?.closest(".react-flow__node")?.getAttribute("data-id")),
      );
    const dimmed = (x: Filed) => card(page, x).locator("[data-dimmed]");

    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=panel`);
    await expect(card(page, n[2]).getByTestId("state-bar")).toHaveAttribute("data-state", "blocked");
    await expect.poll(async () => (await paintedIn()).sort()).toEqual([n[0].id, n[1].id, n[2].id].sort());

    // Include, then exclude, "blocked".
    const blocked = page.getByTestId("filter-state-blocked");
    await blocked.click();
    await blocked.click();
    await expect(blocked).toHaveAttribute("data-mode", "exclude");
    await expect(dimmed(n[2])).toHaveAttribute("data-dimmed", "true");
    await expect.poll(async () => (await paintedIn()).sort()).toEqual([n[0].id, n[1].id].sort());

    // Clearing the exclusion boxes it again.
    await blocked.click();
    await expect(blocked).toHaveAttribute("data-mode", "off");
    await expect(dimmed(n[2])).toHaveAttribute("data-dimmed", "false");
    await expect.poll(async () => (await paintedIn()).sort()).toEqual([n[0].id, n[1].id, n[2].id].sort());
  });
});

// A node focused from a search opens its panel at the first match
// (console#85), however far down its description or comments put it.
test.describe("panel opens at the search's first match", () => {
  let project = "";
  let n: Filed[] = [];
  test.beforeAll(async () => {
    ({ project, n } = await cameraProject("first-match", ["long reader", "quetzal in the title", "neighbor", "zephyr everywhere", "numbat in a link"], [[0, 2], [1, 2], [3, 2], [4, 2]]));
    // A description long enough to push its match, and the comment after
    // it, far below the panel's first screen, with plenty after the match
    // too, so the panel can scroll it right up to the sticky parts (and a
    // scroll that ignored them would leave it underneath).
    const filler = (from: number) => Array.from({ length: 40 }, (_, i) => `Filler paragraph ${from + i}, nothing to find here.`);
    const body = [...filler(1), "Then, the quetzal.", ...filler(41)].join("\n\n");
    skift(["update", n[0].reference, "--body", body, "-p", project]);
    skift(["comment", n[0].reference, "A zephyr went by, for project-graph.spec.ts", "-p", project]);
    // A title hit that holds the word in its body and a comment too.
    skift(["update", n[3].reference, "--body", "The zephyr in the body.", "-p", project]);
    skift(["comment", n[3].reference, "The zephyr in a comment.", "-p", project]);
    // A word only in a link's address: a hit by the source, nothing drawn.
    skift(["update", n[4].reference, "--title", "a node with a link", "--body", "See [the docs](https://example.com/numbat).", "-p", project]);
  });

  const scrollTop = (page: Page) => panel(page).evaluate((el) => el.scrollTop);
  // Each mark in the panel, by what it sits in.
  const panelMarks = (page: Page) =>
    page.evaluate(() =>
      [...(CSS.highlights.get("panel-search") ?? [])].map((r) => (r as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid")),
    );
  // Whether the first panel highlight is on view: inside the panel, and the
  // topmost thing at its middle (not under the sticky header or a heading).
  const firstMarkOnView = (page: Page) =>
    page.evaluate(() => {
      const r = [...(CSS.highlights.get("panel-search") ?? [])][0] as Range | undefined;
      if (!r) return "no highlight";
      const box = r.getBoundingClientRect();
      const p = document.querySelector("[data-graph-panel]")!.getBoundingClientRect();
      if (box.height === 0 || box.top < p.top || box.bottom > p.bottom) return "outside the panel";
      const hit = document.elementFromPoint(box.left + 1, box.top + box.height / 2);
      return hit && r.startContainer.parentElement?.contains(hit) ? "on view" : `covered by ${hit?.closest("[data-testid]")?.getAttribute("data-testid")}`;
    });
  const focusFrom = async (page: Page, query: string, target: Filed) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&${query}`);
    await card(page, target).click();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  };

  test("a match deep in the description: the panel opens scrolled to it, just under the sticky parts, again on Back and Forward or a second click", async ({ page }) => {
    await focusFrom(page, "q=quetzal", n[0]);
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    const first = await scrollTop(page);
    expect(first).toBeGreaterThan(300);
    // The node's details are cached now, so these scroll on the panel's
    // first render: the same place, not under the header.
    await page.goBack();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await page.goForward();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    expect(Math.abs((await scrollTop(page)) - first)).toBeLessThan(2);
    await page.goBack();
    await card(page, n[0]).click();
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    expect(Math.abs((await scrollTop(page)) - first)).toBeLessThan(2);
  });

  test("a match in a comment: the panel opens on the Comments tab, at the comment", async ({ page }) => {
    await focusFrom(page, "q=zephyr&qComments=true", n[0]);
    await expect(page.locator('[role="tab"][data-tab="comments"]')).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
  });

  test("a match in a late comment among long ones: the panel opens on the Comments tab scrolled to it, just under the strip", async ({ page }) => {
    const { project: p, n: m } = await cameraProject("late-comment", ["chatty"], []);
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    for (let i = 1; i <= 8; i++) skift(["comment", m[0].reference, i === 7 ? `Comment 7: ${words} ocelot ${words}` : `Comment ${i}: ${words}`, "-p", p]);
    await page.goto(`${state.baseURL}/projects/${p}?focus=${m[0].number}&filter=1&q=ocelot&qComments=1`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(page.locator('[role="tab"][data-tab="comments"]')).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    expect(await scrollTop(page)).toBeGreaterThan(300);
  });

  test("a match's tab shows from the first render, never the reader's tab first, and the reader's folds stay put", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await page.evaluate(() => localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["waits-on"])));
    // Watch, from the page's start, which tab the panel draws: only the
    // match's. The address names the reader's tab, Dependency; the match is
    // in the body, which the graph's own read already holds, so the opening
    // knows it at once. (A match only in a comment is known once the node's
    // details arrive, so the reader's tab shows until then.)
    await page.addInitScript(() => {
      const w = window as unknown as { __tabs: string[] };
      w.__tabs = [];
      const note = () => {
        const t = document.querySelector<HTMLElement>('[data-testid="panel-tabpanel"]')?.dataset.tab;
        if (t && w.__tabs[w.__tabs.length - 1] !== t) w.__tabs.push(t);
      };
      new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tab"] });
    });
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&filter=1&q=quetzal&nodeTab=dependency`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    expect(await page.evaluate(() => (window as unknown as { __tabs: string[] }).__tabs), "only the match's tab was drawn").toEqual(["body"]);
    // The reader's fold stays put.
    expect(await page.evaluate(() => localStorage.getItem("steading.graph.collapsedSections"))).toBe(JSON.stringify(["waits-on"]));
  });

  test("a title hit marks its body and comments only when they were searched, and never a comment's author or marks", async ({ page }) => {
    await focusFrom(page, "q=zephyr&qBody=false", n[3]);
    await expect.poll(() => panelMarks(page)).toEqual(["node-title"]);
    await focusFrom(page, "q=zephyr", n[3]);
    await expect.poll(() => panelMarks(page)).toEqual(["node-title", "node-body"]);
    // Comments are a tab of their own (console#108): marked once shown.
    await focusFrom(page, "q=zephyr&qBody=false&qComments=true", n[3]);
    await openTab(page, "comments");
    await expect.poll(() => panelMarks(page)).toEqual(["node-title", "comment-body"]);
    // A comment's author isn't its text. Put the author's id, as the panel
    // shows it (its last six characters), in the title, so the node is a
    // hit on it: the title is marked, the comment's author label is not.
    const author = (await panel(page).getByTestId("node-comments").locator(".mono").first().textContent())!.replace("…", "");
    skift(["update", n[3].reference, "--title", `zephyr ${author}`, "-p", project]);
    await focusFrom(page, `q=${author}&qBody=false&qComments=true`, n[3]);
    await openTab(page, "comments");
    await expect(panel(page).getByTestId("node-comments")).toBeVisible();
    await expect.poll(() => panelMarks(page)).toEqual(["node-title"]);
  });

  test("the match's tab is kept, into the address, when the match is drawn in it; with nothing drawn, the reader's tab returns", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    // The address names the reader's tab, Dependency; the match is in the body.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&filter=1&q=quetzal&nodeTab=dependency`);
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    await expect(tab("body")).toHaveAttribute("aria-selected", "true");
    await expect(page).not.toHaveURL(/[?&]nodeTab=/);
    // A word only in a link's address: nothing drawn to open at.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[4].number}&filter=1&q=numbat&nodeTab=dependency`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]nodeTab=dependency/);
    expect(await panelMarks(page)).toEqual([]);
  });

  test("Back to a node focused from a search, after picking another tab and moving on, shows the tab picked; so does a reload", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    await focusFrom(page, "q=quetzal", n[0]);
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    // Picked on the search's visit: marked in the address.
    await tab("dependency").click();
    await expect(page).toHaveURL(/[?&]hlSeen=/);
    await panel(page).getByRole("button").filter({ hasText: "neighbor" }).first().click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${n[2].number}(&|$)`));
    await page.goBack();
    await expect(page.getByTestId("node-title")).toHaveText("long reader");
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await page.reload();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(300);
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]nodeTab=dependency/);
  });

  test("a refresh keeps the reader's place, a failed one too: the panel doesn't go back to the match", async ({ page }) => {
    await focusFrom(page, "q=quetzal", n[0]);
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    await panel(page).evaluate((el) => (el.scrollTop = 0));
    // The node's details fail to read, then come back.
    await page.route("**/skift.v1.GraphService/GetNode", (route) => route.abort());
    await expect.poll(async () => { await refetch(page); return page.getByTestId("node-detail").getAttribute("data-loaded"); }, { timeout: 30000 }).toBe("false");
    await page.unroute("**/skift.v1.GraphService/GetNode");
    await refetch(page);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true", { timeout: 30000 });
    await page.waitForTimeout(500);
    expect(await scrollTop(page)).toBe(0);
  });
  test("details that fail to load: the reader's tab returns; while they are held, the reader can pick another tab", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    const link = `${state.baseURL}/projects/${project}?focus=${n[0].number}&filter=1&q=quetzal&nodeTab=dependency`;
    await page.goto(`${state.baseURL}/projects/${project}`);
    // The node's own read in full fails; the graph's reads (refs) go through.
    const isFull = (body: Buffer | null) => !!body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL;
    await page.route("**/skift.v1.GraphService/GetNode", (route) => (isFull(route.request().postDataBuffer()) ? route.abort() : route.continue()));
    // With nothing to open at, the reader's tab returns.
    await page.goto(link);
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true", { timeout: 30000 });
    // The read neither arrives nor fails (held): the match's tab shows, and
    // the reader can pick another, though nothing settled the opening.
    await page.unroute("**/skift.v1.GraphService/GetNode");
    await page.route("**/skift.v1.GraphService/GetNode", (route) => (isFull(route.request().postDataBuffer()) ? new Promise<void>(() => {}) : route.continue()));
    await page.goto(link);
    await expect(tab("body")).toHaveAttribute("aria-selected", "true");
    await tab("dependency").click();
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]nodeTab=dependency/);
  });

  test("a tab picked while the details load stays picked when they arrive with a match only in a comment", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    const isFull = (body: Buffer | null) => !!body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL;
    const held: Route[] = [];
    let holding = true;
    await page.route("**/skift.v1.GraphService/GetNode", (route) => (holding && isFull(route.request().postDataBuffer()) ? void held.push(route) : route.continue()));
    // "zephyr" is only in a comment of the long reader: unknown until its
    // details arrive.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&filter=1&q=zephyr&qComments=1`);
    await expect(page.getByTestId("node-title")).toHaveText("long reader");
    await expect.poll(() => held.length).toBeGreaterThan(0);
    await tab("dependency").click();
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    holding = false;
    for (const r of held) await r.continue();
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(500);
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]nodeTab=dependency/);
  });

  test("a live edit that moves the first match out of the title opens nothing once the visit has settled", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    const { project: p, n: m } = await cameraProject("live-move", ["a kiwi bird"], []);
    skift(["update", m[0].reference, "--body", "A kiwi in the body.", "-p", p]);
    // The first match is in the title: nothing opens; the reader's tab stays.
    await page.goto(`${state.baseURL}/projects/${p}?focus=${m[0].number}&filter=1&q=kiwi&nodeTab=dependency`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
    await page.waitForTimeout(300);
    // The title loses the word: the first match is the body's now.
    skift(["update", m[0].reference, "--title", "a bird", "-p", p]);
    await refetch(page);
    await expect(page.getByTestId("node-title")).toHaveText("a bird");
    await page.waitForTimeout(500);
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
  });

  test("returning to an earlier search's address opens at its match again, and the reader can pick another tab", async ({ page }) => {
    const tab = (t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
    // Two carried-search addresses next to each other in history (a pasted
    // link), the second not a hit.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}&filter=1&q=quetzal&nodeTab=dependency`);
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    await page.evaluate((url) => {
      history.pushState(history.state, "", url);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    }, `/projects/${project}?focus=${n[2].number}&filter=1&q=quetzal&nodeTab=dependency`);
    await expect(page.getByTestId("node-title")).toHaveText("neighbor");
    await page.goBack();
    await expect(page.getByTestId("node-title")).toHaveText("long reader");
    await expect(tab("body")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => firstMarkOnView(page)).toBe("on view");
    await tab("dependency").click();
    await expect(tab("dependency")).toHaveAttribute("aria-selected", "true");
  });

  test("a match in the title: the panel doesn't scroll; and a focus that wasn't from a search opens at the top", async ({ page }) => {
    await focusFrom(page, "q=quetzal", n[1]);
    await expect.poll(() => page.evaluate(() => (CSS.highlights.get("panel-search")?.size ?? 0) > 0)).toBe(true);
    expect(await scrollTop(page)).toBe(0);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(0);
  });
});

// console#42: skift's WatchEvents stream, not a poll, keeps the graph
// current. Nothing here asks for a refetch: each change is made through
// the skift CLI and has to arrive on its own.
// console#140: the focused node's full read (GetNode, VIEW_FULL) had no
// data once it had only failed, so its project couldn't be told and every
// event in the org invalidated it: as each chain of tries failed, the next
// event anywhere started another, and its failure never settled.
test.describe("a focused node whose full read fails (console#140)", () => {
  // Count the focused node's full reads, failing them while `failing` says.
  async function countFullReads(page: Page, node: Filed) {
    const reads = { count: 0, failing: true };
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (req?.view === View.FULL && req.node === node.reference) {
        reads.count++;
        if (reads.failing) return route.abort();
      }
      return route.continue();
    });
    return reads;
  }
  // A read and its three retries take about 7 s (1, 2 and 4 s apart).
  const SETTLE_MS = 9000;

  test("Activity in another project doesn't reread a node whose full read fails", async ({ page }) => {
    const { project, n } = await cameraProject("detail-fail", ["unreadable in full", "its neighbor"], [[0, 1]]);
    const elsewhere = await cameraProject("detail-busy", ["busy elsewhere"], []);
    const reads = await countFullReads(page, n[0]);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    await expect(page.getByTestId("node-title")).toHaveText("unreadable in full");
    await expect.poll(() => reads.count).toBeGreaterThan(0);
    // Its tries settle, failed.
    await page.waitForTimeout(SETTLE_MS);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "false");
    const settled = reads.count;
    // Another project changes, several times over the next few seconds.
    for (const p of ["p0", "p1", "p2", "p3", "p1", "p2"]) {
      skift(["update", elsewhere.n[0].reference, "--priority", p, "-p", elsewhere.project]);
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(1500);
    expect(reads.count, "the node's full read is not tried again").toBe(settled);
  });

  test("A change in the node's own project still reads it again", async ({ page }) => {
    const { project, n } = await cameraProject("detail-back", ["unreadable for now", "its neighbor"], [[0, 1]]);
    const reads = await countFullReads(page, n[0]);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n[0].number}`);
    await expect(page.getByTestId("node-title")).toHaveText("unreadable for now");
    await expect.poll(() => reads.count).toBeGreaterThan(0);
    await page.waitForTimeout(SETTLE_MS);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "false");
    // Its full read can succeed now; another node in its project changes.
    reads.failing = false;
    skift(["update", n[1].reference, "--priority", "p1", "-p", project]);
    await expect(page.getByTestId("node-detail"), "the panel shows the node's details").toHaveAttribute("data-loaded", "true", { timeout: 5000 });
  });
});

test.describe("live updates from skift's stream", () => {
  const streamState = (page: Page) => panel(page).getByTestId("stream-state");

  // Every GetNode the page sends, by node and view, from now on.
  function recordReads(page: Page) {
    const reads: { node: string; view: View }[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/skift.v1.GraphService/GetNode")) return;
      const body = request.postDataBuffer();
      if (!body) return;
      const req = fromBinary(GetNodeRequestSchema, new Uint8Array(body));
      reads.push({ node: req.node, view: req.view });
    });
    return reads;
  }

  // Every WatchEvents the page opens, by the cursor it resumes from.
  function recordStreams(page: Page) {
    const cursors: string[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/skift.v1.EventService/WatchEvents")) return;
      const body = request.postDataBuffer();
      // A Connect stream request is enveloped: one flag byte, a four-byte
      // length, then the message.
      cursors.push(body ? fromBinary(WatchEventsRequestSchema, new Uint8Array(body.subarray(5))).cursor : "");
    });
    return cursors;
  }

  // Count the page's loads, so a test can say there was no reload.
  function recordLoads(page: Page) {
    const loads = { count: 0 };
    page.on("load", () => loads.count++);
    return loads;
  }

  async function openLive(page: Page, project: string, first: Filed) {
    await openCamera(page, project, first);
    await expect(streamState(page)).toHaveAttribute("data-state", "live");
    await expect(streamState(page)).toHaveText("live");
  }

  test("A change appears without a reload: a priority changed through skift shows on the card within 2 seconds", async ({ page }) => {
    const { project, n } = await cameraProject("live-prio", ["live a", "live b", "live c"], [[0, 1], [1, 2]]);
    const loads = recordLoads(page);
    await openLive(page, project, n[0]);
    const loadsBefore = loads.count;
    const reads = recordReads(page);
    await expect(card(page, n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p2");

    skift(["update", n[1].reference, "--priority", "p0", "-p", project]);
    const changed = Date.now();
    await expect(card(page, n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p0", { timeout: 2000 });
    expect(Date.now() - changed).toBeLessThan(2000);
    expect(loads.count).toBe(loadsBefore);

    // Only the changed node's edges were read again, not every node's.
    await page.waitForTimeout(500);
    expect(reads.filter((r) => r.view === View.REFS).map((r) => r.node)).toEqual([n[1].reference]);
  });

  test("a node filed, an edge added and an edge removed through skift appear on the canvas without a reload", async ({ page }) => {
    const { project, n } = await cameraProject("live-shape", ["shape a", "shape b"], [[0, 1]]);
    const loads = recordLoads(page);
    await openLive(page, project, n[0]);
    const loadsBefore = loads.count;

    // Filed and linked: a node with no edges at all isn't drawn.
    const added = create("shape filed while watching", undefined, project);
    skift(["link", n[1].reference, added.reference, "-p", project]);
    await expect(card(page, added)).toBeAttached({ timeout: 2000 });
    await expect(edge(page, n[1], added)).toBeAttached({ timeout: 2000 });

    unlink(project, n[0], n[1]);
    await expect(edge(page, n[0], n[1])).toHaveCount(0, { timeout: 2000 });
    await expect(edge(page, n[1], added)).toBeAttached();
    expect(loads.count).toBe(loadsBefore);
  });

  test("an edge into another project, recorded there, still shows in this project's count", async ({ page }) => {
    // skift records an edge's event on its waiting end: here the other
    // project's node, so this graph hears of it only through the node.
    const { project, n } = await cameraProject("live-cross", ["cross a", "cross b"], [[0, 1]]);
    const other = await cameraProject("live-cross-other", ["over there"], []);
    await openLive(page, project, n[0]);
    await expect(panel(page)).not.toContainText("edges to other projects");

    skift(["link", n[1].reference, other.n[0].reference, "-p", other.project]);
    await expect(panel(page)).toContainText("1 edges to other projects not drawn", { timeout: 2000 });

    unlink(other.project, n[1], other.n[0]);
    await expect(panel(page)).not.toContainText("edges to other projects", { timeout: 2000 });
  });

  // A steading binary of the test's own, beside the suite's, so the
  // connection to skift can be cut and brought back without touching what
  // every other test is served by. It listens on `addr`, or any free port.
  const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  async function ownSteading(addr = "127.0.0.1:0"): Promise<{ child: ChildProcess; addr: string }> {
    const child = spawn(join(REPO_ROOT, "steading"), ["--mode", "local", "--listen", addr, "--mill-socket", state.millSocket, "--skift-socket", state.skiftSocket], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { child, addr: await waitForListenAddr(child, 15000) };
  }

  test("The stream drops: the page says it is reconnecting, and changes made meanwhile appear once it is live again", async ({ page }) => {
    const { project, n } = await cameraProject("live-drop", ["drop a", "drop b"], [[0, 1]]);
    let own = await ownSteading();
    test.info().attach("steading", { body: own.addr });
    try {
      const streams = recordStreams(page);
      await page.goto(`http://${own.addr}/projects/${project}`);
      await expect(card(page, n[0])).toBeVisible();
      await expect(streamState(page)).toHaveAttribute("data-state", "live");
      expect(streams).toEqual([""]);

      // The connection drops: the server between the page and skift goes
      // away, and every attempt to reopen the stream fails while it's gone.
      await stopProcess(own.child);
      await expect(streamState(page)).toHaveAttribute("data-state", "reconnecting", { timeout: 5000 });
      await expect(streamState(page)).toHaveText("reconnecting to skift");
      await expect(page.getByTestId("sidebar-skift")).toContainText("reconnecting");

      skift(["update", n[1].reference, "--priority", "p0", "-p", project]);
      skift(["update", n[0].reference, "--priority", "p1", "-p", project]);
      await page.waitForTimeout(1000);
      await expect(card(page, n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p2");

      // It returns, at the same address.
      own = await ownSteading(own.addr);
      await expect(streamState(page)).toHaveAttribute("data-state", "live", { timeout: 20000 });
      await expect(page.getByTestId("sidebar-skift")).not.toContainText("reconnecting");
      await expect(card(page, n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p0", { timeout: 5000 });
      await expect(card(page, n[0]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p1");
      // It resumed from where it was, not from now.
      expect(streams.length).toBeGreaterThan(1);
      expect(streams.at(-1)).not.toBe("");

      // Again, with nothing changed while it was down: skift's resumed
      // stream says nothing, and the page is live again all the same. Down
      // for 8 seconds, it says it is reconnecting the whole time.
      await stopProcess(own.child);
      await expect(streamState(page)).toHaveAttribute("data-state", "reconnecting", { timeout: 5000 });
      const sampled = await page.evaluate(async () => {
        const seen: string[] = [];
        for (let i = 0; i < 80; i++) {
          seen.push(document.querySelector("[data-testid=stream-state]")?.getAttribute("data-state") ?? "");
          await new Promise((r) => setTimeout(r, 100));
        }
        return seen;
      });
      expect(sampled.filter((st) => st !== "reconnecting")).toEqual([]);
      own = await ownSteading(own.addr);
      await expect(streamState(page)).toHaveAttribute("data-state", "live", { timeout: 20000 });
      await expect(page.getByTestId("sidebar-skift")).not.toContainText("reconnecting");
    } finally {
      await stopProcess(own.child);
    }
  });

  test("with skift out of reach from the start, the page says it can't reach skift rather than reconnecting", async ({ page }) => {
    const child = spawn(join(REPO_ROOT, "steading"), ["--mode", "local", "--listen", "127.0.0.1:0", "--mill-socket", state.millSocket, "--skift-socket", `${state.skiftSocket}.missing`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const addr = await waitForListenAddr(child, 15000);
      await page.goto(`http://${addr}/projects/${slug}`);
      await expect(page.getByTestId("sidebar-skift")).toContainText("unreachable", { timeout: 10000 });
      await expect(page.getByTestId("sidebar-skift")).not.toContainText("reconnecting");
    } finally {
      await stopProcess(child);
    }
  });

  test("five tabs open at once in local mode all load and stay live: a hidden tab gives its streams back", async ({ page, context }) => {
    // Local mode is HTTP/1.1, six connections per host. Each tab holds
    // skift's and mill's streams while it's shown. As a browser does, each
    // tab is hidden when the next one opens in front of it.
    const { project, n } = await cameraProject("live-tabs", ["tabs a", "tabs b"], [[0, 1]]);
    const hide = (p: Page) =>
      p.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    const show = (p: Page) =>
      p.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        Object.defineProperty(document, "hidden", { value: false, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    const tabs = [page];
    await openLive(page, project, n[0]);
    for (let i = 1; i < 5; i++) {
      await hide(tabs[i - 1]);
      const tab = await context.newPage();
      tabs.push(tab);
      await openLive(tab, project, n[0]);
    }

    // The tab in front sees a change; a hidden one shown again catches up
    // from its cursor.
    skift(["update", n[1].reference, "--priority", "p0", "-p", project]);
    await expect(card(tabs[4], n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p0", { timeout: 2000 });
    await hide(tabs[4]);
    await show(tabs[0]);
    await expect(card(tabs[0], n[1]).getByTestId("priority-tag")).toHaveAttribute("data-priority", "p0", { timeout: 5000 });
    await expect(streamState(tabs[0])).toHaveAttribute("data-state", "live", { timeout: 5000 });
    for (const tab of tabs.slice(1)) await tab.close();
  });

  test("the footer says the graph is live, where it said how often it was polled", async ({ page }) => {
    const { project, n } = await cameraProject("live-footer", ["footer a", "footer b"], [[0, 1]]);
    await openLive(page, project, n[0]);
    await expect(page.getByTestId("graph-footer")).toContainText(/^read .+, live$/);
    await expect(page.getByTestId("graph-footer")).not.toContainText("refreshed every");
  });
});

// Focusing an epic draws the work it contains (console#60), with or without
// grouping. A project of its own: the epic holds three open children, k1
// blocking k2 and k3 with no edges at all, and a done one; outside it, out
// blocks k2 and other stands unrelated.
//   epic ⊃ { k1 ─► k2, k3, gone(done) }
//   out ─► k2          other
test.describe("focusing an epic", () => {
  async function epicProject(tag: string) {
    const project = `${slug}-epic-${tag}-${(cameraProjects++).toString(36)}`;
    skift(["project", "create", project, "--slug", project]);
    const epic = create("the epic", undefined, project);
    const [k1, k2, k3, gone] = ["child one", "child two", "child three, unconnected", "child done"].map((t) =>
      create(t, epic, project),
    );
    const out = create("outside blocker", undefined, project);
    const other = create("unrelated", undefined, project);
    skift(["link", k1.reference, k2.reference, "-p", project]);
    skift(["link", out.reference, k2.reference, "-p", project]);
    skift(["complete", gone.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
    return { project, epic, k1, k2, k3, gone, out, other };
  }

  test("Focus an epic without grouping: it is drawn as the box of its children", async ({ page }) => {
    const p = await epicProject("flat");
    await page.goto(`${state.baseURL}/projects/${p.project}?focus=${p.epic.number}&flat=1`);
    await expect(page.getByLabel("group by epic")).not.toBeChecked();
    const box = card(page, p.epic);
    await expect(box).toBeVisible();
    await expect(box.locator("[data-box]"), "the epic is drawn as a box").toBeAttached();
    for (const k of [p.k1, p.k2, p.k3]) {
      await expect(card(page, k)).toBeVisible();
      expect(await within(card(page, k), box), `${k.reference} inside the epic's box`).toBe(true);
    }
    await expect(edge(page, p.k1, p.k2)).toBeAttached();
    // Show done is off, the unrelated node is outside the epic, and a
    // child's blocker outside it is counted on the card, not drawn.
    await expect(card(page, p.gone)).toHaveCount(0);
    await expect(card(page, p.other)).toHaveCount(0);
    await expect(card(page, p.out)).toHaveCount(0);
    await expect(card(page, p.k2)).toContainText("+1 hidden");

    await page.getByLabel("show done").check();
    await expect(card(page, p.gone)).toBeVisible();
  });

  test("Focus an epic with grouping: its children sit in its box", async ({ page }) => {
    const p = await epicProject("grouped");
    await page.goto(`${state.baseURL}/projects/${p.project}?focus=${p.epic.number}`);
    const box = card(page, p.epic);
    await expect(box).toBeVisible();
    for (const k of [p.k1, p.k2, p.k3]) {
      await expect(card(page, k)).toBeVisible();
      expect(await within(card(page, k), box), `${k.reference} inside the epic's box`).toBe(true);
    }
    await expect(card(page, p.other)).toHaveCount(0);
  });

  test("An unconnected child shows while its epic is focused", async ({ page }) => {
    const p = await epicProject("isolated");
    // A focus always shows unconnected nodes and hides the toggle, so k3
    // is drawn because it is in the epic, whatever the address's isolated
    // param. Being in an epic doesn't count as a connection when nothing
    // is focused; that rule is a later node's.
    await page.goto(`${state.baseURL}/projects/${p.project}?focus=${p.epic.number}&flat=1`);
    await expect(page.getByLabel("show unconnected")).toHaveCount(0);
    await expect(card(page, p.k3)).toBeVisible();
  });

  test("Focusing a child does not pull in its siblings", async ({ page }) => {
    const p = await epicProject("child");
    await page.goto(`${state.baseURL}/projects/${p.project}?focus=${p.k3.number}&flat=1`);
    await expect(card(page, p.k3)).toBeVisible();
    for (const k of [p.k1, p.k2]) await expect(card(page, k)).toHaveCount(0);
    // A child is no epic: with grouping off, nothing is boxed.
    await expect(card(page, p.epic)).toHaveCount(0);
  });
});

// console#76: long chip groups stay in bounds. Each group folds from its
// heading, which counts its values; a long one starts folded and, opened,
// shows its most used values, in the facet's order, then "+N more".
test.describe("filter groups", () => {
  const gp = `${slug}-groups`;
  // Sixteen kinds, k01 to k16, one node each; k12 to k16 are on a second
  // node too, so they're the most used though they sort last. Labels pick
  // from a dropdown (console#127), so Kind is the long chip group here. It
  // also offers skift's four named kinds at 0 (console#121): twenty values.
  const kinds = Array.from({ length: 16 }, (_, i) => `k${String(i + 1).padStart(2, "0")}`);
  const popular = kinds.slice(11);
  test.beforeAll(() => {
    skift(["project", "create", gp, "--slug", gp]);
    let last: Filed | undefined;
    for (const k of [...kinds, ...popular]) {
      const n = create(`a ${k}`, undefined, gp);
      skift(["update", n.reference, "--kind", k, "-p", gp]);
      if (last) skift(["link", last.reference, n.reference, "-p", gp]);
      last = n;
    }
  });

  const visit = async (page: Page, query = "") => {
    await page.goto(`${state.baseURL}/projects/${gp}?filter=1${query}`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
  };
  const group = (page: Page, id: string) => page.getByTestId(`filter-group-${id}`);
  const toggle = (page: Page, id: string) => group(page, id).getByTestId("filter-group-toggle");
  const summary = (page: Page, id: string) => group(page, id).getByTestId("filter-group-summary");
  // The chips shown: those past the cutoff are rendered too, each hidden
  // until found.
  const chips = (page: Page, id: string) => group(page, id).locator(`[data-testid^="filter-${id}-k"]:not([hidden] *)`);

  test("sixteen kinds: the group starts folded, its heading counts them, and opened it shows its twelve most used, by name, then +N more", async ({ page }) => {
    await visit(page);
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "true");
    await expect(toggle(page, "kind")).toHaveAttribute("aria-expanded", "false");
    await expect(summary(page, "kind")).toHaveText("· 20");
    await expect(chips(page, "kind").first()).toBeHidden();

    await toggle(page, "kind").click();
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "false");
    await expect(chips(page, "kind")).toHaveCount(12);
    // The twelve most used: the five on two nodes, then the first seven of
    // the rest (the named kinds, at 0, rank last). They read by name, as every kind does once shown.
    const names = () => chips(page, "kind").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("filter-kind-", "")));
    expect(await names()).toEqual([...kinds.slice(0, 7), ...popular]);
    await expect(group(page, "kind").getByTestId("filter-kind--all")).toHaveText("+8 more");

    await group(page, "kind").getByTestId("filter-kind--all").click();
    await expect(chips(page, "kind")).toHaveCount(16);
    expect(await names()).toEqual(kinds);
    await expect(group(page, "kind").getByTestId("filter-kind--all")).toHaveText("fewer");
    await group(page, "kind").getByTestId("filter-kind--all").click();
    await expect(chips(page, "kind")).toHaveCount(12);
  });

  test("the heading counts what's included and excluded, and a chosen value past the cutoff still shows", async ({ page }) => {
    // k08 and k09 rank past the first twelve.
    await visit(page, "&kind=k08,-k09");
    await expect(summary(page, "kind")).toHaveText("· 20 · 1 included · 1 excluded");
    await toggle(page, "kind").click();
    await expect(group(page, "kind").getByTestId("filter-kind-k08")).toHaveAttribute("data-mode", "include");
    await expect(group(page, "kind").getByTestId("filter-kind-k09")).toHaveAttribute("data-mode", "exclude");
    await expect(chips(page, "kind")).toHaveCount(14);
    await expect(group(page, "kind").getByTestId("filter-kind--all")).toHaveText("+6 more");
    // A value past the cutoff not chosen stays behind "+N more".
    await expect(group(page, "kind").getByTestId("filter-kind-k10")).toBeHidden();
  });

  test("folding a short group hides its chips and keeps its count; it stays folded after a reload, as an opened long group stays open", async ({ page }) => {
    await visit(page, "&priority=p2");
    await expect(group(page, "priority")).toHaveAttribute("data-folded", "false");
    await expect(group(page, "priority").getByTestId("filter-priority-p2")).toBeVisible();
    await expect(summary(page, "priority")).toHaveText("· 5 · 1 included");

    await toggle(page, "priority").click();
    await expect(group(page, "priority").getByTestId("filter-priority-p2")).toBeHidden();
    await expect(summary(page, "priority")).toHaveText("· 5 · 1 included");
    await toggle(page, "kind").click();
    await expect(chips(page, "kind").first()).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(group(page, "priority")).toHaveAttribute("data-folded", "true");
    await expect(group(page, "priority").getByTestId("filter-priority-p2")).toBeHidden();
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "false");
    await expect(chips(page, "kind")).toHaveCount(12);
    // Not in the address: the fold is this device's, not the filter's.
    await expect(page).not.toHaveURL(/fold|collapse/);
  });

  test("epics are all listed, no cut, and a long title is cut short in its option and chip, whole in the tooltip", async ({ page }) => {
    // Its own project: five epics, the last with a long title.
    const ep = `${slug}-groups-epics`;
    skift(["project", "create", ep, "--slug", ep]);
    const epics = [1, 3, 1, 2, 1].map((kids, i) => {
      const epic = create(i === 4 ? longTitle("epic 5") : `epic ${i + 1}`, undefined, ep);
      for (let k = 0; k < kids; k++) create(`child ${k + 1} of epic ${i + 1}`, epic, ep);
      return epic;
    });
    const long = `#${epics[4].number} ${longTitle("epic 5")}`;
    await page.goto(`${state.baseURL}/projects/${ep}?filter=1&closed=1&isolated=1&epic=${epics[4].number}`);
    await expect(group(page, "epic")).toHaveAttribute("data-folded", "false");
    await expect(summary(page, "epic")).toHaveText("· 5 · 1 included");
    await expect(group(page, "epic").getByTestId("filter-epic--all")).toHaveCount(0);
    // The chip: cut short inside the panel, the whole title on hover.
    const chip = page.getByTestId(`find-chip-epic-${epics[4].number}`);
    await expect(chip).toHaveAttribute("title", `${long} (included: click to exclude)`);
    expect(await chip.locator(".truncate").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectWithin(chip, '[data-testid="find-chips"]', "epic chip");
    // The list: every epic, by number, the long one cut short as well.
    await page.getByTestId("filter-epic-input").click();
    const opts = page.getByTestId("filter-epic-list").getByRole("option");
    expect(await opts.evaluateAll((els) => els.map((e) => e.getAttribute("data-value")))).toEqual(epics.map((e) => String(e.number)));
    const option = opts.filter({ has: page.locator(`[title="${long}"]`) });
    await expect(option).toHaveAttribute("data-value", String(epics[4].number));
    expect(await option.locator(".truncate").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  });

  test("a folded group's chips, and those past its cutoff, are still found by find-in-page, which shows them in place", async ({ page }) => {
    await visit(page);
    const body = group(page, "kind").locator("#filter-group-kind");
    const k10 = group(page, "kind").getByTestId("filter-kind-k10");
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "true");
    // Folded, and past the cutoff: both hidden until found, so the
    // browser's find searches them.
    await expect(body).toHaveAttribute("hidden", "until-found");
    await expect(k10.locator("xpath=ancestor::*[@hidden][1]")).toHaveAttribute("hidden", "until-found");
    await expect(k10).toBeAttached();

    // What the browser does on a match in k10, in one task: from the
    // innermost hidden ancestor out, it fires a bubbling beforematch at
    // each, then removes its attribute.
    const reveal = (chip: Element) => {
      (window as unknown as { __found: Element }).__found = chip;
      for (let el: Element | null = chip; el; el = el.parentElement) {
        if (el.getAttribute("hidden") !== "until-found") continue;
        el.dispatchEvent(new Event("beforematch", { bubbles: true }));
        el.removeAttribute("hidden");
      }
    };
    await k10.evaluate(reveal);
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "false");
    await expect(group(page, "kind").getByTestId("filter-kind--all")).toHaveText("fewer");
    await expect(chips(page, "kind")).toHaveCount(16);
    const names = await chips(page, "kind").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("filter-kind-", "")));
    expect(names).toEqual(kinds);
    // Both changes were kept.
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("steading.graph.filterGroup.kind")))!)).toEqual({ fold: "open", all: true });
    // The match is still the element the browser found, where it was.
    expect(await k10.evaluate((chip) => chip === (window as unknown as { __found: Element }).__found)).toBe(true);
    await expect(k10).toBeVisible();
  });

  test("the +N more control keeps keyboard focus and says whether it has shown all", async ({ page }) => {
    await visit(page);
    await toggle(page, "kind").click();
    const all = group(page, "kind").getByTestId("filter-kind--all");
    await expect(all).toHaveAttribute("aria-expanded", "false");
    await expect(all).toHaveAttribute("aria-controls", "filter-group-kind");
    await all.focus();
    await page.keyboard.press("Enter");
    await expect(all).toHaveText("fewer");
    await expect(all).toHaveAttribute("aria-expanded", "true");
    await expect(all).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(all).toHaveText("+8 more");
    await expect(all).toBeFocused();
  });

  test("an untouched group doesn't fold under the reader when the stream brings it a thirteenth value", async ({ page }) => {
    const tp = `${slug}-groups-grow`;
    skift(["project", "create", tp, "--slug", tp]);
    // Eight kinds and skift's four named ones (console#121): twelve values.
    const filed = [...kinds.slice(0, 8), "k09"].map((k) => {
      const n = create(`a ${k}`, undefined, tp);
      if (k !== "k09") skift(["update", n.reference, "--kind", k, "-p", tp]);
      return n;
    });
    for (let i = 1; i < filed.length; i++) skift(["link", filed[i - 1].reference, filed[i].reference, "-p", tp]);
    await page.goto(`${state.baseURL}/projects/${tp}?filter=1`);
    await expect(summary(page, "kind")).toHaveText("· 12");
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "false");

    skift(["update", filed[8].reference, "--kind", "k09", "-p", tp]);
    await expect(summary(page, "kind")).toHaveText("· 13", { timeout: 5000 });
    await page.waitForTimeout(300);
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "false");
    await expect(chips(page, "kind").first()).toBeVisible();
  });

  test("two tabs: a choice made in one isn't undone by the other, which follows it", async ({ page, context }) => {
    await visit(page);
    const other = await context.newPage();
    await visit(other);
    // In this tab, open Kind and show all of them.
    await toggle(page, "kind").click();
    await group(page, "kind").getByTestId("filter-kind--all").click();
    await expect(chips(page, "kind")).toHaveCount(16);
    // The other tab, opened before, follows; folding Priority there keeps it.
    await expect(group(other, "kind")).toHaveAttribute("data-folded", "false");
    await expect(chips(other, "kind")).toHaveCount(16);
    await toggle(other, "priority").click();
    await expect(group(other, "priority")).toHaveAttribute("data-folded", "true");
    // And folding Kind there leaves its "show all" alone.
    await toggle(other, "kind").click();
    await other.close();
    await page.reload();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(group(page, "kind")).toHaveAttribute("data-folded", "true");
    await toggle(page, "kind").click();
    await expect(chips(page, "kind")).toHaveCount(16);
    await expect(group(page, "priority")).toHaveAttribute("data-folded", "true");

    // A change this tab hasn't heard of yet (a page gets no storage event
    // for its own writes, so this stands in for another tab's not yet
    // delivered): folding Kind here starts from what's stored, not from
    // this tab's copy, so the stored "show all: false" survives.
    await page.evaluate(() => localStorage.setItem("steading.graph.filterGroup.kind", JSON.stringify({ fold: "open", all: false })));
    await toggle(page, "kind").click();
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("steading.graph.filterGroup.kind")))!)).toEqual({ fold: "closed", all: false });

    // Another tab clears storage: this one follows, back to the defaults.
    const third = await context.newPage();
    await third.goto(`${state.baseURL}/projects/${gp}`);
    await third.evaluate(() => localStorage.clear());
    await third.close();
    await expect(group(page, "priority")).toHaveAttribute("data-folded", "false");
  });
});

// console#124: every facet group sits under one Filters heading below the
// text search, which folds them as a whole and, folded, counts the active
// ones. The fold is this device's (a collapsed section, console#52).
test.describe("Filters section", () => {
  const fp = `${slug}-filters-section`;
  // A bug labeled apple, and a task.
  test.beforeAll(() => {
    skift(["project", "create", fp, "--slug", fp]);
    const a = create("a bug", undefined, fp);
    const b = create("a task", undefined, fp);
    skift(["link", a.reference, b.reference, "-p", fp]);
    skift(["update", a.reference, "--kind", "bug", "--label", "apple", "-p", fp]);
  });

  const visit = async (page: Page, query = "") => {
    await page.goto(`${state.baseURL}/projects/${fp}?filter=1${query}`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
  };
  const section = (page: Page) => page.getByTestId("filter-facets");
  const toggle = (page: Page) => section(page).getByTestId("filter-facets-toggle");
  const summary = (page: Page) => section(page).getByTestId("filter-facets-summary");

  // console#136. Scenario: Groups read as part of Filters. A slight indent
  // (the narrow panel can't spare more), and the levels differ by heading.
  test("the groups read as part of Filters: Filters' heading is set as the panel's sections are, and each group's heading is smaller and fainter", async ({ page }) => {
    await visit(page, "&kind=bug");
    await expect(section(page)).toHaveAttribute("data-folded", "false");
    const style = (el: Locator) =>
      el.evaluate((e) => {
        const s = getComputedStyle(e);
        return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight), color: s.color };
      });
    const filters = await style(section(page).locator("h3"));
    const results = await style(page.locator('[data-testid="section-heading"][data-section="results"] h2'));
    // A peer of the panel's other sections, not a style of its own.
    expect(filters).toEqual(results);
    const parent = (await section(page).locator("h3").boundingBox())!;
    for (const id of ["labels", "kind", "gates"]) {
      const h4 = page.getByTestId(`filter-group-${id}`).locator("h4");
      expect((await h4.boundingBox())!.x).toBeGreaterThan(parent.x);
      const group = await style(h4);
      expect(group.size).toBeLessThan(filters.size);
      expect(group.weight).toBeLessThan(filters.weight);
      expect(group.color).not.toBe(filters.color);
    }
  });

  test("folding Filters hides the groups but not the text box; folded, it counts the active facets, and a reload keeps it folded", async ({ page }) => {
    await visit(page, "&kind=bug");
    await expect(section(page)).toHaveAttribute("data-folded", "false");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-group-kind")).toBeVisible();
    // Open, each group says what it holds; the heading adds nothing.
    await expect(summary(page)).toHaveCount(0);

    await toggle(page).click();
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#filter-facets-body")).toHaveAttribute("hidden", "until-found");
    for (const id of ["labels", "kind", "state", "priority", "gates"]) await expect(page.getByTestId(`filter-group-${id}`)).toBeHidden();
    await expect(page.getByTestId("filter-text")).toBeVisible();
    await expect(page.getByTestId("filter-text-body")).toBeVisible();
    await expect(summary(page)).toHaveText("· 1 active");

    await page.reload();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(page.getByTestId("filter-group-kind")).toBeHidden();
    await expect(summary(page)).toHaveText("· 1 active");
    // Not in the address: the fold is this device's, not the filter's.
    await expect(page).not.toHaveURL(/fold|collapse/);
  });

  test("the folded count takes in the dropdown groups and Gates, a group once however many values it holds", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["filters"])));
    await visit(page, "&kind=bug,-task&labels=apple&gate=none");
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(summary(page)).toHaveText("· 3 active");
    // Nothing active, nothing to say.
    await visit(page);
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(summary(page)).toHaveCount(0);
  });

  test("folded, reset and close stay in the header, and reset still clears everything, text included", async ({ page }) => {
    await visit(page, "&kind=bug&q=bug");
    await toggle(page).click();
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(page.getByTestId("filter-reset")).toBeVisible();
    await expect(page.getByTestId("filter-close")).toBeVisible();
    await page.getByTestId("filter-reset").click();
    await expect(page).not.toHaveURL(/kind=|q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    await expect(summary(page)).toHaveCount(0);
  });

  test("find-in-page on a chip's name unfolds the section, and the folded group it is in", async ({ page }) => {
    // Filters folded, and Priority inside it, so the match is under two folds.
    await page.addInitScript(() => {
      localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(["filters"]));
      localStorage.setItem("steading.graph.filterGroup.priority", JSON.stringify({ fold: "closed" }));
    });
    await visit(page);
    await expect(section(page)).toHaveAttribute("data-folded", "true");
    await expect(page.getByTestId("filter-group-priority")).toHaveAttribute("data-folded", "true");
    const chip = page.getByTestId("filter-priority-p2");
    await expect(chip).toHaveText(/P2/);
    await expect(chip).toBeHidden();

    // What the browser does on a match in the chip, in one task: from the
    // innermost hidden ancestor out, it fires a bubbling beforematch at
    // each, then removes its attribute.
    await chip.evaluate((el) => {
      for (let at: Element | null = el; at; at = at.parentElement) {
        if (at.getAttribute("hidden") !== "until-found") continue;
        at.dispatchEvent(new Event("beforematch", { bubbles: true }));
        at.removeAttribute("hidden");
      }
    });
    await expect(section(page)).toHaveAttribute("data-folded", "false");
    await expect(page.getByTestId("filter-group-priority")).toHaveAttribute("data-folded", "false");
    await expect(chip).toBeVisible();
    // Both kept, as this device's folds.
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("steading.graph.collapsedSections")))!)).not.toContain("filters");
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("steading.graph.filterGroup.priority")))!)).toEqual({ fold: "open" });
  });
});

// console#127: Labels pick from a type-to-filter, multi-select dropdown
// with counts and include/exclude per option; what is chosen shows as
// chips, folded or not, each toggling on a click and removed by its X.
test.describe("labels dropdown", () => {
  const lp = `${slug}-labels-dropdown`;
  // apple on two nodes, banana on two, cherry on one.
  test.beforeAll(() => {
    skift(["project", "create", lp, "--slug", lp]);
    const a = create("apple and banana", undefined, lp);
    const b = create("apple and cherry", undefined, lp);
    const c = create("banana", undefined, lp);
    skift(["link", a.reference, b.reference, "-p", lp]);
    skift(["link", b.reference, c.reference, "-p", lp]);
    skift(["update", a.reference, "--label", "apple", "--label", "banana", "-p", lp]);
    skift(["update", b.reference, "--label", "apple", "--label", "cherry", "-p", lp]);
    skift(["update", c.reference, "--label", "banana", "-p", lp]);
  });

  const visit = async (page: Page, query = "") => {
    await page.goto(`${state.baseURL}/projects/${lp}?filter=1${query}`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
  };
  const input = (page: Page) => page.getByTestId("filter-labels-input");
  const list = (page: Page) => page.getByTestId("filter-labels-list");
  const option = (page: Page, v: string) => list(page).locator(`[data-value="${v}"]`);
  const chip = (page: Page, v: string) => page.getByTestId(`find-chip-labels-${v}`);
  const shownOptions = (page: Page) => list(page).getByRole("option").evaluateAll((els) => els.map((e) => e.getAttribute("data-value")));

  test("typing narrows the list; picking two labels includes both, and each shows as a chip with its count in Find's header, the list open or not", async ({ page }) => {
    await visit(page);
    await input(page).click();
    await expect(list(page)).toBeVisible();
    await expect(list(page)).toHaveAttribute("aria-multiselectable", "true");
    expect(await shownOptions(page)).toEqual(["apple", "banana", "cherry"]);
    await expect(option(page, "apple")).toHaveAttribute("aria-label", "apple, 2 nodes, not filtered");
    await input(page).fill("an");
    await expect.poll(() => shownOptions(page)).toEqual(["banana"]);
    await option(page, "banana").click();
    await expect(page).toHaveURL(/[?&]labels=banana(&|$)/);
    // The list stays open across picks.
    await expect(list(page)).toBeVisible();
    // A press on the list's footer hint keeps it open too.
    await list(page).locator("xpath=following-sibling::p").click();
    await expect(list(page)).toBeVisible();
    await expect(option(page, "banana")).toHaveAttribute("aria-selected", "true");
    await input(page).fill("pp");
    await expect.poll(() => shownOptions(page)).toEqual(["apple"]);
    await option(page, "apple").click();
    await expect(page).toHaveURL(/[?&]labels=banana%2Capple(&|$)/);
    await expect(chip(page, "apple")).toHaveText("apple2");
    await expect(chip(page, "apple")).toBeVisible();
    // Only there: the group doesn't repeat them (console#147).
    await expect(page.getByTestId("filter-group-labels").getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await page.getByTestId("filter-count").click();
    await expect(list(page)).toHaveCount(0);
    await expect(chip(page, "apple")).toHaveText("apple2");
    await expect(chip(page, "banana")).toHaveText("banana2");
    await expect(chip(page, "apple")).toHaveAttribute("data-mode", "include");
    await expect(chip(page, "cherry")).toHaveCount(0);
  });

  test("an option's exclude control writes -apple; a chip's click toggles it between apple and -apple, and its X removes it", async ({ page }) => {
    await visit(page);
    await input(page).click();
    // The pointer's control; the keyboard's way is Shift+Enter.
    const exclude = option(page, "apple").getByTestId("filter-labels-exclude");
    await expect(exclude).toHaveAttribute("aria-pressed", "false");
    await exclude.click();
    await expect(page).toHaveURL(/[?&]labels=-apple(&|$)/);
    await expect(exclude).toHaveAttribute("aria-pressed", "true");
    await expect(option(page, "apple")).toHaveAttribute("aria-label", "apple, 2 nodes, excluded");
    // Hidden from assistive technology, which reads the state in the
    // option's name: the list exposes no button.
    await expect(list(page).getByRole("button")).toHaveCount(0);
    await input(page).press("Escape");
    await expect(list(page)).toHaveCount(0);

    await expect(chip(page, "apple")).toHaveAttribute("data-mode", "exclude");
    await chip(page, "apple").click();
    await expect(page).toHaveURL(/[?&]labels=apple(&|$)/);
    await expect(chip(page, "apple")).toHaveAttribute("data-mode", "include");
    await chip(page, "apple").click();
    await expect(page).toHaveURL(/[?&]labels=-apple(&|$)/);
    await page.getByRole("button", { name: "Remove label apple" }).click();
    await expect(page).not.toHaveURL(/labels=/);
    await expect(chip(page, "apple")).toHaveCount(0);
  });

  const header = (page: Page) => page.getByTestId("find-chips");
  const headerIds = (page: Page) =>
    header(page).locator('[data-testid^="find-chip-"]:visible').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("find-chip-", "")));

  test("Find's header shows a chip per criterion, in the panel's order whatever the address's, and an X removes one", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await page.addInitScript(() => localStorage.setItem("steading.graph.findChipsAll", "true"));
    await visit(page, "&gate=none&priority=p2&state=ready&kind=task&labels=banana,apple");
    await expect.poll(() => headerIds(page)).toEqual(["labels-apple", "labels-banana", "kind-task", "state-ready", "priority-p2", "gate"]);
    await expect(page.getByTestId("find-chip-labels-apple")).toHaveText("apple2");
    await page.getByRole("button", { name: "Remove kind task" }).click();
    await expect(page).not.toHaveURL(/kind=/);
    await page.getByRole("button", { name: "Remove no gates" }).click();
    await expect(page).not.toHaveURL(/gate=/);
    await expect.poll(() => headerIds(page)).toEqual(["labels-apple", "labels-banana", "state-ready", "priority-p2"]);
  });

  const textChip = (page: Page) => page.getByTestId("find-chip-text");
  const panelToggle = (page: Page) => page.getByTestId("filter-panel").getByTestId("section-toggle");

  test("the search text's chip comes first in Find's header, with its own count, folded or not; a blank search has none", async ({ page }) => {
    await visit(page, "&q=apple&priority=p2&kind=bug");
    await dragPanel(page, -120);
    await expect.poll(() => headerIds(page)).toEqual(["text", "kind-bug", "priority-p2"]);
    // Two titles hold it, though with the kind nothing matches.
    await expect(textChip(page)).toHaveText("apple2");
    await expect(page.getByTestId("filter-count")).toHaveText(/^0 of/);
    await expect(textChip(page)).toHaveAttribute("title", "apple (click to edit)");
    await panelToggle(page).click();
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await expect.poll(() => headerIds(page)).toEqual(["text", "kind-bug", "priority-p2"]);
    await visit(page, "&q=%20%20&priority=p2");
    await expect.poll(() => headerIds(page)).toEqual(["priority-p2"]);
  });

  test("the text chip's X clears the search alone, and text typed just before it doesn't come back", async ({ page }) => {
    await visit(page, "&q=apple&qBody=false&qComments=true&priority=p2");
    await page.getByTestId("filter-text").fill("apple and more");
    // Before the typing pause ends.
    await page.getByRole("button", { name: "Remove search apple" }).click();
    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    await page.waitForTimeout(600);
    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(page.getByTestId("filter-text")).toHaveValue("");
    await expect(page).toHaveURL(/[?&]qBody=false(&|$)/);
    await expect(page).toHaveURL(/[?&]qComments=true(&|$)/);
    await expect.poll(() => headerIds(page)).toEqual(["priority-p2"]);
    // Back brings the search back.
    await page.goBack();
    await expect(textChip(page)).toBeVisible();
    await expect(page.getByTestId("filter-text")).toHaveValue("apple");
  });

  test("a click on the text's chip puts the cursor in the text box, unfolding Find first", async ({ page }) => {
    await visit(page, "&q=apple");
    await textChip(page).click();
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await panelToggle(page).click();
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await textChip(page).click();
    await expect(panelToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page).toHaveURL(/[?&]q=apple(&|$)/);
  });

  test("with a long search and no room for a label, the labels' rectangle isn't drawn empty", async ({ page }) => {
    await visit(page, "&q=a%20rather%20long%20search%20text&labels=apple,banana");
    const group = page.getByTestId("find-labels");
    await expect.poll(() => headerIds(page)).toEqual(["text"]);
    await expect(group).toBeHidden();
    await expect(page.getByTestId("find-more")).toHaveText("+2 more");
    await dragPanel(page, -300);
    await expect(group).toBeVisible();
    await expect.poll(() => headerIds(page)).toEqual(["text", "labels-apple", "labels-banana"]);
  });

  test("several labels share a rectangle in Find's header, dashed for any and solid for all; one has none", async ({ page }) => {
    await visit(page, "&labels=apple,banana");
    const group = page.getByTestId("find-labels");
    await expect(group).toHaveCSS("border-top-style", "dashed");
    // Thin enough that the title line is no taller for it.
    expect((await header(page).boundingBox())!.height).toBe(26);
    await page.getByTestId("filter-labelsMode-all").click();
    await expect(group).toHaveCSS("border-top-style", "solid");
    await page.getByRole("button", { name: "Remove label apple" }).click();
    await expect(group).toHaveCount(0);
    await expect(page.getByTestId("find-chip-labels-banana")).toBeVisible();
    // An excluded label counts as one of several.
    await visit(page, "&labels=apple,-banana");
    await expect(group.locator("[data-chip-toggle]")).toHaveCount(2);
    await expect(group.getByTestId("find-chip-labels-banana")).toHaveAttribute("data-mode", "exclude");
  });

  // The panel's left border dragged by dx; left (negative) widens it.
  const dragPanel = async (page: Page, dx: number) => {
    const b = (await page.getByTestId("panel-resize").boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 5 });
    await page.mouse.up();
  };

  test("with Find folded, its header shows a chip for each criterion, the two labels in one rectangle, and no reset", async ({ page }) => {
    await visit(page, "&labels=apple,banana&state=ready");
    // Room for all three on the line.
    await dragPanel(page, -120);
    await page.getByTestId("filter-panel").getByTestId("section-toggle").click();
    await expect(page.getByTestId("filter-text")).toBeHidden();
    await expect.poll(() => headerIds(page)).toEqual(["labels-apple", "labels-banana", "state-ready"]);
    await expect(page.getByTestId("find-labels").locator("[data-chip-toggle]:visible")).toHaveCount(2);
    await expect(page.getByTestId("filter-count")).toBeVisible();
    await expect(page.getByTestId("filter-reset")).toHaveCount(0);
  });

  test("widening the panel brings chips out from behind +N more, and narrowing it puts them back", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await visit(page, "&labels=apple,banana,cherry&priority=p0,p1,p2");
    const more = page.getByTestId("find-more");
    await expect(more).toBeVisible();
    const narrow = await headerIds(page);
    await dragPanel(page, -400);
    await expect(more).toHaveCount(0);
    expect(await headerIds(page)).toHaveLength(6);
    await dragPanel(page, 400);
    await expect(more).toBeVisible();
    expect(await headerIds(page)).toEqual(narrow);
  });

  test("a chip toggled by keyboard keeps focus, or hands it to +N more when its minus no longer fits; so does one a narrower line hides", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await visit(page, "&labels=apple,banana&state=ready&priority=p2");
    const frame = page.getByTestId("graph-panel-frame");
    const width = (w: number) => frame.evaluate((el, w) => void (el.style.width = `${w}px`), w);
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    let handed = 0;
    // Steps smaller than the minus, so some width just misses fitting it.
    for (let w = 280; w <= 440; w += 8) {
      await width(w);
      const last = (await headerIds(page)).at(-1)!;
      const toggle = page.getByTestId(`find-chip-${last}`);
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("data-mode", "exclude");
      const kept = await toggle.isVisible();
      if (!kept) handed++;
      await expect.poll(focused, `${last} at ${w}px`).toBe(kept ? `find-chip-${last}` : "find-more");
      // Back to included, wherever it is.
      await toggle.evaluate((el) => (el as HTMLElement).click());
      await expect(toggle).toHaveAttribute("data-mode", "include");
    }
    expect(handed).toBeGreaterThan(0);
    await width(600);
    await page.getByTestId("find-chip-priority-p2").focus();
    await width(280);
    await expect(page.getByTestId("find-chip-priority-p2")).toBeHidden();
    await expect.poll(focused).toBe("find-more");
    // With every chip shown, none hides, so focus stays put.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("find-more")).toHaveText("fewer");
    await width(330);
    await page.getByTestId("find-chip-priority-p2").focus();
    await width(280);
    await page.waitForTimeout(200);
    expect(await focused()).toBe("find-chip-priority-p2");
  });

  test("wrapped into four rows or fewer, the chips don't scroll", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("steading.graph.findChipsAll", "true"));
    // One label, and several in their rectangle; two rows, and more.
    for (const query of ["&labels=apple&state=ready&priority=p0,p1,p2", "&labels=apple,banana,cherry", "&labels=apple,banana,cherry&state=ready,-done&kind=task&priority=p0,p1"]) {
      await visit(page, query);
      await expect(page.getByTestId("find-more")).toHaveText("fewer");
      const over = await page.getByTestId("find-list").evaluate((el) => [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth]);
      expect(over, query).toEqual([0, 0]);
    }
  });

  test("wrapped, the chips take four rows at most and scroll past that, with fewer always in view", async ({ page }) => {
    const wp = `${slug}-find-rows`;
    skift(["project", "create", wp, "--slug", wp]);
    const n = create("carries twenty labels", undefined, wp);
    const many = Array.from({ length: 20 }, (_, i) => `long-label-${String(i + 1).padStart(2, "0")}`);
    skift(["update", n.reference, ...many.flatMap((l) => ["--label", l]), "-p", wp]);
    await page.goto(`${state.baseURL}/projects/${wp}?filter=1&isolated=1&labels=${many.join(",")}`);
    await page.getByTestId("find-more").click();
    await expect(page.getByTestId("find-more")).toHaveText("fewer");
    const box = page.getByTestId("find-list");
    expect((await box.boundingBox())!.height).toBeLessThanOrEqual(102);
    const last = page.getByTestId(`find-chip-labels-${many[19]}`);
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await expect(page.getByTestId("find-more")).toBeInViewport();
    // A change to the chips leaves their scroll where it is.
    const at = await box.evaluate((el) => el.scrollTop);
    expect(at).toBeGreaterThan(0);
    await last.click();
    await expect(last).toHaveAttribute("data-mode", "exclude");
    expect(await box.evaluate((el) => el.scrollTop)).toBe(at);
  });

  test("+N more follows the choice made in another tab", async ({ page, context }) => {
    const query = "&labels=apple,banana,cherry&priority=p0,p1,p2";
    const other = await context.newPage();
    await visit(page, query);
    await visit(other, query);
    await page.getByTestId("find-more").click();
    await expect(other.getByTestId("find-more")).toHaveText("fewer");
    await other.getByTestId("find-more").click();
    await expect(page.getByTestId("find-more")).toHaveText(/^\+\d more$/);
    await other.close();
  });

  test("chips past Find's title line wait behind +N more, which wraps them all into view and back", async ({ page }) => {
    await visit(page, "&gate=none&priority=p0,p1,p2,-p3&labels=apple,banana,cherry");
    const more = page.getByTestId("find-more");
    await expect(more).toHaveText(/^\+\d more$/);
    const shown = await headerIds(page);
    expect(shown.length).toBeGreaterThan(0);
    await expect(more).toHaveText(`+${8 - shown.length} more`);
    expect((await header(page).boundingBox())!.height).toBeLessThan(28);
    // Hovering names what's hidden, a line each.
    const every = ["Label: apple", "Label: banana", "Label: cherry", "Priority: P0", "Priority: P1", "Priority: P2", "Priority: P3 (excluded)", "Gates: none"];
    await expect(more).toHaveAttribute("title", every.slice(shown.length).join("\n"));
    await more.click();
    await expect(more).toHaveText("fewer");
    await expect(more).not.toHaveAttribute("title");
    expect(await headerIds(page)).toHaveLength(8);
    expect((await header(page).boundingBox())!.height).toBeGreaterThan(28);
    // This device's choice: it holds over a reload.
    await page.reload();
    await expect(more).toHaveText("fewer");
    await more.click();
    expect(await headerIds(page)).toEqual(shown);
  });

  test("a long list doesn't scroll under the pointer: hovering an option cut off at its bottom edge leaves it put, and the arrows still scroll", async ({ page }) => {
    // Thirty labels on one node: more than the list shows at once.
    const sp = `${slug}-labels-scroll`;
    skift(["project", "create", sp, "--slug", sp]);
    const n = create("carries thirty labels", undefined, sp);
    const many = Array.from({ length: 30 }, (_, i) => `l${String(i + 1).padStart(2, "0")}`);
    skift(["update", n.reference, ...many.flatMap((l) => ["--label", l]), "-p", sp]);
    await page.goto(`${state.baseURL}/projects/${sp}?filter=1&isolated=1`);
    await input(page).click();
    const ul = list(page);
    await expect(ul.getByRole("option")).toHaveCount(30);
    const scrollTop = () => ul.evaluate((el) => el.scrollTop);
    // The first option the list's bottom edge cuts.
    const box = (await ul.boundingBox())!;
    const cut = await ul.evaluate((el) => {
      const bottom = el.getBoundingClientRect().bottom;
      return [...el.querySelectorAll('[role="option"]')].findIndex((o) => o.getBoundingClientRect().bottom > bottom);
    });
    expect(cut).toBeGreaterThan(0);
    const target = (await ul.getByRole("option").nth(cut).boundingBox())!;
    // Down the list, as a reader moves toward it, into the part that shows.
    const x = box.x + 40;
    await page.mouse.move(x, box.y + 5);
    await page.mouse.move(x, target.y + 2, { steps: 20 });
    await page.waitForTimeout(500);
    expect(await scrollTop()).toBe(0);
    await expect(ul.getByRole("option").nth(cut)).toHaveClass(/bg-surface-3/);
    // A click picks what is under the pointer.
    await page.mouse.click(x, target.y + 2);
    await expect(page).toHaveURL(new RegExp(`[?&]labels=${many[cut]}(&|$)`));
    // The wheel brings another option under the resting pointer, with no
    // move; a click picks it, and the list stays where the wheel left it.
    await page.mouse.wheel(0, 40);
    await expect.poll(scrollTop).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    const wheeled = await scrollTop();
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).toHaveURL(/[?&]labels=l\d\d%2Cl\d\d(&|$)/);
    await page.waitForTimeout(300);
    expect(await scrollTop()).toBe(wheeled);
    // The arrows still bring the option they move to into view: Up from
    // the top wraps to the last.
    await input(page).fill("l");
    await page.keyboard.press("ArrowUp");
    await expect.poll(scrollTop).toBeGreaterThan(0);
    const activeShows = () =>
      input(page).evaluate((el) => {
        const li = document.getElementById(el.getAttribute("aria-activedescendant") ?? "")!;
        const ul = li.closest('[role="listbox"]')!.getBoundingClientRect();
        const r = li.getBoundingClientRect();
        return { value: li.getAttribute("data-value"), shows: r.top >= ul.top && r.bottom <= ul.bottom };
      });
    await expect.poll(activeShows).toEqual({ value: "l30", shows: true });
    // Typing highlights the first match, and brings it into view too, with
    // the list at its very top.
    await input(page).fill("");
    await expect.poll(activeShows).toEqual({ value: "l01", shows: true });
    await expect.poll(scrollTop).toBe(0);
    // So it does when the first match was highlighted already, and the wheel
    // scrolled it away.
    await ul.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(activeShows).toEqual({ value: "l01", shows: false });
    await page.keyboard.press("l");
    await expect.poll(activeShows).toEqual({ value: "l01", shows: true });
    // The list scrolls, but is no tab stop: Tab goes on to the next control,
    // the next group's fold.
    await page.keyboard.press("Tab");
    await expect(list(page)).toHaveCount(0);
    await expect(page.getByTestId("filter-group-kind").getByTestId("filter-group-toggle")).toBeFocused();
  });

  test("with the list open, a click on a control below it lands, though the list closes", async ({ page }) => {
    await visit(page);
    await input(page).click();
    await expect(list(page)).toBeVisible();
    await page.getByTestId("filter-kind-bug").click();
    await expect(page).toHaveURL(/[?&]kind=bug(&|$)/);
    await expect(list(page)).toHaveCount(0);
  });

  test("a right-press outside the open list closes it at once, as its context menu would swallow the release", async ({ page }) => {
    await visit(page);
    await input(page).click();
    await expect(list(page)).toBeVisible();
    const box = (await page.getByTestId("filter-kind-bug").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down({ button: "right" });
    await expect(list(page)).toHaveCount(0);
    await page.mouse.up({ button: "right" });
  });

  test("removing a chip by its X from the keyboard moves focus to the chip in its place, then the one before, then Find's own toggle", async ({ page }) => {
    await visit(page, "&labels=apple,banana,cherry");
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    await page.getByRole("button", { name: "Remove label apple" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]labels=banana%2Ccherry(&|$)/);
    await expect.poll(focused).toBe("find-chip-labels-banana");
    // So it does when the group re-renders before the address has the
    // removal: here its fold, clicked in the same task as the X.
    const toggle = page.getByTestId("filter-group-labels").getByTestId("filter-group-toggle");
    await page.getByRole("button", { name: "Remove label banana" }).evaluate((x) => {
      (x as HTMLElement).click();
      document.querySelector<HTMLElement>('[aria-controls="filter-group-labels"]')!.click();
    });
    await expect(page).toHaveURL(/[?&]labels=cherry(&|$)/);
    await expect.poll(focused).toBe("find-chip-labels-cherry");
    await toggle.click();
    await expect(page.getByTestId("filter-group-labels")).toHaveAttribute("data-folded", "false");
    // Banana back, with the group unfolded, for the rest.
    await visit(page, "&labels=banana,cherry");
    // The last chip's X: focus goes back to the one before.
    await page.getByRole("button", { name: "Remove label cherry" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]labels=banana(&|$)/);
    await expect.poll(focused).toBe("find-chip-labels-banana");
    // The only one: focus goes to Find's fold toggle.
    await page.getByRole("button", { name: "Remove label banana" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/labels=/);
    await expect(page.getByTestId("filter-panel").getByTestId("section-toggle")).toBeFocused();
  });

  test("a click on a chip's X moves no focus", async ({ page }) => {
    await visit(page, "&labels=apple,banana");
    // On a touch screen, focus in a text box would bring up the keyboard.
    await page.getByRole("button", { name: "Remove label apple" }).click();
    await expect(page).toHaveURL(/[?&]labels=banana(&|$)/);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName)).not.toMatch(/^(filter-|find-)/);
  });

  test.describe("on touch", () => {
    test.use({ hasTouch: true });

    test("with the list open, a tap on a control below it lands, though the list closes", async ({ page }) => {
      await visit(page, "&labels=apple");
      await input(page).tap();
      await expect(list(page)).toBeVisible();
      await page.getByTestId("filter-kind-bug").tap();
      await expect(page).toHaveURL(/[?&]kind=bug(&|$)/);
      await expect(list(page)).toHaveCount(0);
      // So does a tap on a chip in Find's header, above it.
      await input(page).tap();
      await expect(list(page)).toBeVisible();
      await chip(page, "apple").tap();
      await expect(page).toHaveURL(/[?&]labels=-apple(&|$)/);
    });
  });

  test("from the keyboard alone: the arrows move, Enter includes and clears, Shift+Enter excludes, and Escape closes the list but not filter mode", async ({ page }) => {
    await visit(page);
    // From the search box, Tab walks to the labels box.
    await page.getByTestId("filter-text").focus();
    for (let i = 0; i < 20 && !(await input(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(input(page)).toBeFocused();
    await expect(list(page)).toHaveCount(0);
    const active = () => input(page).evaluate((el) => document.getElementById(el.getAttribute("aria-activedescendant") ?? "")?.getAttribute("data-value"));

    await page.keyboard.press("ArrowDown");
    await expect(list(page)).toBeVisible();
    await expect.poll(active).toBe("apple");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]labels=apple(&|$)/);
    await expect(option(page, "apple")).toHaveAttribute("aria-label", "apple, 2 nodes, included");

    await page.keyboard.press("ArrowDown");
    await expect.poll(active).toBe("banana");
    await page.keyboard.press("Shift+Enter");
    await expect(page).toHaveURL(/[?&]labels=apple%2C-banana(&|$)/);
    await expect(option(page, "banana")).toHaveAttribute("aria-label", "banana, 2 nodes, excluded");
    // Shift+Enter again switches it back to included; Enter clears it.
    await page.keyboard.press("Shift+Enter");
    await expect(page).toHaveURL(/[?&]labels=apple%2Cbanana(&|$)/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]labels=apple(&|$)/);
    // Up from the first wraps to the last.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect.poll(active).toBe("cherry");

    await page.keyboard.press("Escape");
    await expect(list(page)).toHaveCount(0);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page).toHaveURL(/[?&]filter=/);
    await expect(input(page)).toBeFocused();
    await expect(chip(page, "apple")).toBeVisible();
    // With the list closed, Escape is the page's again: filter mode closes.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
  });
});

test.describe("label tags in the side panel (console#131)", () => {
  const tp = `${slug}-label-tags`;
  const t = {} as Record<"a" | "b" | "c", Filed>;
  // a carries skift and settings, b settings, c other: linked, so one
  // project draws them all.
  test.beforeAll(() => {
    skift(["project", "create", tp, "--slug", tp]);
    t.a = create("tagged twice", undefined, tp);
    t.b = create("settings only", undefined, tp);
    t.c = create("something else", undefined, tp);
    skift(["link", t.a.reference, t.b.reference, "-p", tp]);
    skift(["link", t.b.reference, t.c.reference, "-p", tp]);
    skift(["update", t.a.reference, "--label", "skift", "--label", "settings", "--kind", "bug", "--priority", "p1", "-p", tp]);
    skift(["update", t.b.reference, "--label", "settings", "-p", tp]);
    skift(["update", t.c.reference, "--label", "other", "-p", tp]);
  });

  const visit = async (page: Page, query: string) => {
    await page.goto(`${state.baseURL}/projects/${tp}?focus=${t.a.number}${query}`);
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  };
  const tags = (page: Page) => page.getByTestId("node-detail-more").getByTestId("node-tags");
  const tag = (page: Page, l: string) => tags(page).getByRole("button", { name: `Filter by label ${l}` });
  const chip = (page: Page, v: string) => page.getByTestId(`find-chip-labels-${v}`);
  const params = (page: Page) => [...new URL(page.url()).searchParams.keys()].sort();
  const labelsBox = (page: Page) => page.getByTestId("filter-labels-input");
  const shiftClick = (page: Page, l: string) => tag(page, l).click({ modifiers: ["Shift"] });
  const folds = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("steading.graph.collapsedSections") ?? "[]") as string[]);
  // This device's folds, set once: a reload or Back keeps what the page
  // made of them.
  const seedFolds = (page: Page, sections: string[]) =>
    page.addInitScript((sections) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("steading.graph.collapsedSections", JSON.stringify(sections));
        sessionStorage.setItem("seeded", "1");
      }
    }, sections);

  test("with filter mode closed, clicking a label tag clears the focus and opens the search on that label alone, shown as a chosen chip", async ({ page }) => {
    // Filter params left in a closed address (a hand-made link) don't come
    // along: the tag asks for its label and nothing else.
    await visit(page, "&nodeTab=comments&labels=other&kind=bug&labelsMode=all&q=thing");
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await tag(page, "settings").click();
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    expect(params(page)).toEqual(["filter", "labels"]);
    await expect(chip(page, "settings")).toBeVisible();
    await expect(chip(page, "settings")).toHaveAttribute("data-mode", "include");
    await expect(chip(page, "other")).toHaveCount(0);
    await expect(page.getByTestId("node-detail")).toHaveCount(0);
    // The whole project, its settings nodes the hits.
    await expect(card(page, t.c)).toBeVisible();
    await expect(page.getByTestId("filter-result")).toHaveCount(2);
    // The cursor is in the Labels box, its list closed.
    await expect(labelsBox(page)).toBeFocused();
    await expect(page.getByTestId("filter-labels-list")).toHaveCount(0);
  });

  test("with filter mode open, a label tag clears the focus and replaces the whole search with that label", async ({ page }) => {
    for (const query of ["&filter=1&labels=skift&labelsMode=all&kind=bug&q=tag", "&filter=1&labels=-settings", "&filter=1&labels=settings&q=tag"]) {
      await visit(page, query);
      await tag(page, "settings").click();
      await expect(page).not.toHaveURL(/[?&]focus=/);
      await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
      expect(params(page)).toEqual(["filter", "labels"]);
      await expect(chip(page, "settings")).toHaveAttribute("data-mode", "include");
      await expect(chip(page, "skift")).toHaveCount(0);
      await expect(page.getByTestId("filter-text")).toHaveValue("");
      await expect(page.getByTestId("node-detail")).toHaveCount(0);
      await expect(labelsBox(page)).toBeFocused();
    }
  });

  test("Shift+click with filter mode closed opens it on that label alone and keeps the focus, the cursor in the Labels box", async ({ page }) => {
    await visit(page, "&nodeTab=comments&labels=other&kind=bug&q=thing");
    await shiftClick(page, "settings");
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    expect(params(page)).toEqual(["filter", "focus", "labels", "nodeTab"]);
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");
    await expect(chip(page, "settings")).toHaveAttribute("data-mode", "include");
    await expect(labelsBox(page)).toBeFocused();
  });

  test("Shift+click selects no text: with the caret in the panel, the Shift-press doesn't extend a selection to the tag", async ({ page }) => {
    await visit(page, "");
    // The caret at the start of the title, then a Shift-press on the tag,
    // held: before the cursor moves anywhere, nothing is selected. (A
    // button takes no part in a selection, so there is nothing to prevent.)
    await page.getByTestId("node-title").click({ position: { x: 2, y: 4 } });
    const box = (await tag(page, "settings").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Shift");
    await page.mouse.down();
    const selected = await page.evaluate(() => getSelection()?.toString() ?? "");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    expect(selected).toBe("");
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
  });

  test("Scenario: A label adds to an open filter. Shift+clicking settings with labels=skift gives labels=skift,settings", async ({ page }) => {
    await visit(page, "&filter=1&labels=skift");
    await shiftClick(page, "settings");
    await expect(page).toHaveURL(/[?&]labels=skift%2Csettings(&|$)/);
  });

  test("Shift+click with text still typing writes it into the entry left first: Back returns to it", async ({ page }) => {
    await visit(page, "&filter=1&labels=skift");
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("tw");
    await shiftClick(page, "settings");
    await expect(page).toHaveURL(/[?&]labels=skift%2Csettings(&|$)/);
    await expect(page).toHaveURL(/[?&]q=tw(&|$)/);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]labels=skift(&|$)/);
    await expect(page).toHaveURL(/[?&]q=tw(&|$)/);
    await expect(page.getByTestId("filter-text")).toHaveValue("tw");
  });

  test("a click with the search folded on this device unfolds it for the cursor, and leaves the stored fold folded", async ({ page }) => {
    await seedFolds(page, ["filter"]);
    await visit(page, "");
    await tag(page, "settings").click();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await expect(labelsBox(page)).toBeFocused();
    expect(await folds(page)).toEqual(["filter"]);
    // Folding it is the reader's: the stored fold shows again.
    await page.getByTestId("filter-panel").getByRole("button", { name: "Find", exact: true }).click();
    await expect(labelsBox(page)).toBeHidden();
    expect(await folds(page)).toEqual(["filter"]);
  });

  test("with the Filters section folded, either click puts the cursor in the text box, and the fold stays", async ({ page }) => {
    await seedFolds(page, ["filters"]);
    await visit(page, "");
    await tag(page, "settings").click();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page.getByTestId("filter-facets")).toHaveAttribute("data-folded", "true");
    await visit(page, "");
    await shiftClick(page, "skift");
    await expect(page).toHaveURL(/[?&]labels=skift(&|$)/);
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(page.getByTestId("filter-facets")).toHaveAttribute("data-folded", "true");
    expect(await folds(page)).toEqual(["filters"]);
  });

  test("Shift+click with filter mode open adds the label as included, switching it from excluded, and leaves the rest and the focus alone", async ({ page }) => {
    await visit(page, "&filter=1&labels=skift&labelsMode=all&kind=bug&q=tag");
    await shiftClick(page, "settings");
    await expect(page).toHaveURL(/[?&]labels=skift%2Csettings(&|$)/);
    await expect(page).toHaveURL(/[?&]labelsMode=all(&|$)/);
    await expect(page).toHaveURL(/[?&]kind=bug(&|$)/);
    await expect(page).toHaveURL(/[?&]q=tag(&|$)/);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${t.a.number}(&|$)`));
    await expect(chip(page, "skift")).toHaveAttribute("data-mode", "include");
    await expect(chip(page, "settings")).toHaveAttribute("data-mode", "include");
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");
    // The search, folded for the focus, unfolds for the cursor.
    await expect(labelsBox(page)).toBeFocused();

    await visit(page, "&filter=1&labels=-settings");
    await shiftClick(page, "settings");
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await expect(chip(page, "settings")).toHaveAttribute("data-mode", "include");
  });

  test("Shift+click on an included label leaves the address as it is, adding no history entry", async ({ page }) => {
    await visit(page, "&filter=1&labels=settings");
    const before = page.url();
    const entries = await page.evaluate(() => history.length);
    await shiftClick(page, "settings");
    await expect(labelsBox(page)).toBeFocused();
    await page.waitForTimeout(300);
    expect(page.url()).toBe(before);
    expect(await page.evaluate(() => history.length)).toBe(entries);
  });

  test("with the Labels group folded, a label tag puts the cursor in the text box instead, and leaves the fold", async ({ page }) => {
    await visit(page, "&filter=1&labels=skift");
    await page.keyboard.press("/");
    const group = page.getByTestId("filter-group-labels");
    await group.getByTestId("filter-group-toggle").click();
    await expect(group).toHaveAttribute("data-folded", "true");
    await tag(page, "settings").click();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await expect(group).toHaveAttribute("data-folded", "true");
    await expect(chip(page, "settings")).toBeVisible();
  });

  test("label tags are buttons with a pointer, a name and a tooltip; priority and kind tags are not; the keyboard works them", async ({ page }) => {
    await visit(page, "");
    const settings = tag(page, "settings");
    await expect(settings).toHaveAttribute("title", "Filter by label settings\nShift+click to add it to the current filter");
    // Read once each: the name, then the Shift hint.
    await expect(settings).toHaveAccessibleName("Filter by label settings");
    await expect(settings).toHaveAccessibleDescription("Shift+click to add it to the current filter");
    expect(await settings.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
    // Only the two labels are buttons.
    await expect(tags(page).getByRole("button")).toHaveCount(2);
    expect(await tags(page).getByTestId("priority-tag").evaluate((el) => el.tagName)).toBe("SPAN");
    await expect(tags(page).getByText("bug", { exact: true })).toHaveCount(1);
    expect(await tags(page).getByText("bug", { exact: true }).evaluate((el) => el.tagName)).toBe("SPAN");
    // Enter and Space both work it, and with Shift they add.
    await settings.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await visit(page, "");
    await tag(page, "skift").focus();
    await page.keyboard.press(" ");
    await expect(page).toHaveURL(/[?&]labels=skift(&|$)/);
    await visit(page, "&filter=1&labels=skift");
    await tag(page, "settings").focus();
    await page.keyboard.press("Shift+Enter");
    await expect(page).toHaveURL(/[?&]labels=skift%2Csettings(&|$)/);
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");
    await visit(page, "&filter=1&labels=other");
    await tag(page, "skift").focus();
    await page.keyboard.press("Shift+Space");
    await expect(page).toHaveURL(/[?&]labels=other%2Cskift(&|$)/);
    // One history entry each: no plain click followed the Shift.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]labels=other(&|$)/);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${t.a.number}(&|$)`));
  });

  test("the popover and cards keep plain tags", async ({ page }) => {
    await visit(page, "");
    // Only the focused panel's tags are buttons.
    await expect(page.getByTestId("label-tag")).toHaveCount(2);
    await card(page, t.b).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
    await expect(page.getByTestId("node-popover").getByText("settings", { exact: true })).toBeVisible();
    await expect(page.getByTestId("node-popover").getByRole("button", { name: /Filter by label/ })).toHaveCount(0);
    await expect(page.getByTestId("label-tag")).toHaveCount(2);
  });

  test("Back after the click returns to the focus and the search as they were, text still typing included", async ({ page }) => {
    await visit(page, "&nodeTab=comments");
    const before = page.url();
    await tag(page, "settings").click();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await page.goBack();
    await expect(page).toHaveURL(before);
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");

    await visit(page, "&filter=1&labels=skift");
    // A focus folds the search; "/" unfolds it, the cursor in its text box.
    // Typed, and clicked before the text box's pause writes it.
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-text")).toBeFocused();
    await page.keyboard.type("twice");
    await tag(page, "settings").click();
    await expect(page).toHaveURL(/[?&]labels=settings(&|$)/);
    await expect(page).not.toHaveURL(/[?&]q=/);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]labels=skift(&|$)/);
    await expect(page).toHaveURL(/[?&]q=twice(&|$)/);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${t.a.number}(&|$)`));
    await expect(page.getByTestId("filter-text")).toHaveValue("twice");
    await expect(page.getByTestId("node-title")).toHaveText("tagged twice");
  });
});

// console#96: a narrow epic box (as wide as its one child) cuts its title
// with an ellipsis rather than losing it: the title alone gives way, the
// reference shows whole (the node's number; the project is the page's),
// and nothing overflows the header. The suite's long project names are the
// case that left no room before.
test.describe("narrow epic box header", () => {
  const np = `${slug}-narrow-box`;
  let epic: Filed;
  let child: Filed;
  test.beforeAll(() => {
    skift(["project", "create", np, "--slug", np]);
    epic = create("an epic whose title is far too long to fit in a box as narrow as its one child card", undefined, np);
    child = create("its one child", epic, np);
  });

  async function expectTitleCut(page: Page) {
    const box = card(page, epic);
    const header = box.getByTestId("box-header");
    const title = box.getByTestId("box-title");
    const reference = box.getByTestId("box-reference");
    await expect(title).toBeVisible();
    const t = await title.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      cut: el.scrollWidth > el.clientWidth,
      overflow: getComputedStyle(el).textOverflow,
      tooltip: el.getAttribute("title"),
    }));
    test.info().annotations.push({ type: "title", description: JSON.stringify(t) });
    expect(t.width, "some of the title shows").toBeGreaterThan(0);
    expect(t.cut, "the title is cut").toBe(true);
    expect(t.overflow, "and ends in an ellipsis").toBe("ellipsis");
    // Its full text is in its popover (console#59), or in the panel when
    // focused: no native tooltip competes with the popover.
    expect(t.tooltip, "no native tooltip on the title").toBe("");
    // What's shown: the full reference beside it is for screen readers only.
    const r = await reference.evaluate((el) => ({
      whole: el.scrollWidth <= el.clientWidth,
      text: el.querySelector("[aria-hidden]")?.textContent,
      tooltip: el.getAttribute("title"),
    }));
    expect(r, "the reference shows whole, as the node's number, with the full reference its tooltip").toEqual({
      whole: true,
      text: `#${epic.number}`,
      tooltip: epic.reference,
    });
    await expectNoHorizontalOverflow(header, "box header");
  }

  test("A narrow box keeps its title: with grouping on, the header shows the reference whole and the title cut with an ellipsis", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${np}?isolated=1`);
    await expect(card(page, child)).toBeVisible();
    await expectTitleCut(page);
  });

  test("the same with the epic focused and grouping off", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${np}?focus=${epic.number}&flat=1&isolated=1`);
    await expect(card(page, child)).toBeVisible();
    await expectTitleCut(page);
  });
});

// A point in the box, below its header, where the box itself is what
// the pointer is over: none of its children, no edge, no handle.
async function boxEmptySpot(page: Page, epic: Filed): Promise<{ x: number; y: number; cursor: string }> {
  const spot = await card(page, epic).evaluate((node) => {
    const r = node.getBoundingClientRect();
    const header = node.querySelector("[data-testid=box-header]")!.getBoundingClientRect();
    for (let y = header.bottom + 2; y < r.bottom - 2; y += 4) {
      for (let x = r.left + 2; x < r.right - 2; x += 4) {
        const hit = document.elementFromPoint(x, y);
        if (hit && hit.closest(".react-flow__node") === node && !hit.closest("[data-testid=box-header]") && !hit.closest(".react-flow__handle")) {
          return { x, y, cursor: getComputedStyle(hit).cursor };
        }
      }
    }
    return null;
  });
  expect(spot, "the box has empty space outside its header and children").not.toBeNull();
  return spot!;
}

// console#103: a click anywhere in an epic's box, outside its children,
// focuses the epic, so the whole box shows the pointing finger, not just
// its header. A child card inside it is its own target.
test.describe("an epic box looks clickable where it is clickable", () => {
  const bp = `${slug}-box-pointer`;
  let epic: Filed;
  let first: Filed;
  test.beforeAll(() => {
    skift(["project", "create", bp, "--slug", bp]);
    epic = create("an epic around two children", undefined, bp);
    first = create("its first child", epic, bp);
    create("its second child", epic, bp);
  });

  const emptySpot = (page: Page) => boxEmptySpot(page, epic);

  test("An epic box looks clickable where it is clickable: over its empty space the cursor is the pointing finger, and a click there focuses the epic", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${bp}`);
    await expect(card(page, first)).toBeVisible();
    await expect(card(page, epic).locator("[data-box]")).toBeVisible();

    const spot = await emptySpot(page);
    expect(spot.cursor, "the box's empty space shows the pointing finger").toBe("pointer");
    await expect(card(page, epic).locator("[data-box]"), "and says what a click does").toHaveAttribute("title", "focus this epic");
    await page.mouse.click(spot.x, spot.y);
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${epic.number}(&|$)`));
  });

  test("the same over the box header", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${bp}`);
    const header = card(page, epic).getByTestId("box-header");
    await expect(header).toBeVisible();
    expect(await header.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
    await header.click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${epic.number}(&|$)`));
  });

  test("a child card inside the box keeps its own cursor, and clicking it focuses the child, not the epic", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${bp}`);
    const child = card(page, first);
    await expect(child).toBeVisible();
    expect(await child.locator("[data-card]").first().evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
    await child.click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${first.number}(&|$)`));
  });
});

// console#99: on a project's graph a node of that project shows as "#N":
// the page already names the project. The full reference is its tooltip,
// and what a screen reader hears.
test.describe("references on a project's graph", () => {
  // The panel's reference copies itself (console#130), so its tooltip and
  // name say so: `copy` gives what they read there instead.
  async function expectShort(ref: Locator, n: Filed, where: string, copy?: { tooltip: string; name: string }) {
    const r = await ref.evaluate((el) => ({
      shown: el.querySelector("[aria-hidden]")?.textContent,
      tooltip: el.getAttribute("title"),
      spoken: el.querySelector(".sr-only")?.textContent,
    }));
    expect(r, where).toEqual({ shown: `#${n.number}`, tooltip: copy?.tooltip ?? n.reference, spoken: n.reference });
    await expect(ref, `${where} reads as the full reference`).toHaveAccessibleName(copy?.name ?? n.reference);
  }

  test("a card, its popover, the focused node's panel and a results row each show #N, the full reference its tooltip and accessible name (the panel's say it copies, console#130)", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${slug}`);
    await expect(card(page, g.b)).toBeVisible();
    await expectShort(card(page, g.b).getByTestId("card-reference"), g.b, "the card");

    await card(page, g.b).hover();
    await expect(page.getByTestId("node-popover")).toBeVisible();
    await expectShort(page.getByTestId("node-popover-reference"), g.b, "the popover");

    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}`);
    await expect(page.getByTestId("node-detail")).toBeVisible();
    await expectShort(page.getByTestId("node-reference"), g.b, "the panel's header", {
      tooltip: `Click to copy ${g.b.reference} to clipboard.`,
      name: `Copy ${g.b.reference}`,
    });
    // The panel's "part of" line names its epic the same way.
    await expect(panel(page).getByRole("button", { name: `part of ${g.epic.reference} the epic` })).toBeVisible();

    await page.goto(`${state.baseURL}/projects/${slug}?filter=1&q=${encodeURIComponent(g.b.reference)}`);
    const row = page.getByTestId("filter-result").filter({ has: page.locator(`[title="${g.b.reference}"]`) });
    await expect(row).toHaveCount(1);
    await expectShort(row.locator(`[title="${g.b.reference}"]`), g.b, "the results row");
  });
});

// console#130: the focused node's panel copies its full reference on a
// click (or Enter or Space), and a toast (console#129) says so. Chromium
// only, the suite's one browser: the context is granted the clipboard, and
// the test reads back what the page wrote. The page's clock is installed
// and held once the panel is up, so a toast's 4 s runs only when a test
// steps it.
test.describe("copy the focused node's reference (console#130)", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  async function openPanel(page: Page) {
    await page.clock.install();
    await page.goto(`${state.baseURL}/projects/${slug}?focus=${g.b.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    // The clipboard outlives the test (one per browser, not per context), so
    // each test starts it empty: a copy that writes nothing fails. A test
    // that takes the clipboard away, or refuses every write, has nothing to
    // clear; anywhere else the clear must hold.
    const cleared = await page.evaluate(async () => {
      if (!navigator.clipboard) return "no clipboard";
      return navigator.clipboard.writeText("").then(
        () => navigator.clipboard.readText(),
        () => "refused",
      );
    });
    expect(["", "no clipboard", "refused"], "the clipboard starts empty").toContain(cleared);
    return page.getByTestId("node-reference");
  }
  const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
  const toasts = (page: Page) => page.getByTestId("toast");
  const success = (ref: string) => `"${ref}" copied to clipboard.`;
  // What has focus, as a test can name it.
  const focused = (page: Page) =>
    page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return "body";
      const toast = a.closest('[data-testid="toast"]');
      if (toast) return `toast ${[...document.querySelectorAll('[data-testid="toast"]')].indexOf(toast)}`;
      return a.getAttribute("data-testid") ?? a.tagName;
    });

  test("Copy the focused node's reference: a click puts the full reference on the clipboard, and a success toast says so", async ({ page }) => {
    const ref = await openPanel(page);
    await expect(ref).toHaveText(`#${g.b.number}${g.b.reference}`); // shown short, spoken in full
    await ref.click();
    await expect.poll(() => clipboard(page)).toBe(g.b.reference);
    await expect(toasts(page)).toHaveCount(1);
    await expect(toasts(page)).toHaveText(success(g.b.reference));
    await expect(toasts(page)).toHaveAttribute("data-type", "success");
  });

  test("The reference hints it can be copied: the tooltip says what a click does, and the cursor is a pointer", async ({ page }) => {
    const ref = await openPanel(page);
    await ref.hover();
    await expect(ref).toHaveAttribute("title", `Click to copy ${g.b.reference} to clipboard.`);
    expect(await ref.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
    await expect(ref).toHaveAccessibleName(`Copy ${g.b.reference}`);
  });

  for (const key of ["Enter", "Space"]) {
    test(`${key} on the focused reference copies too`, async ({ page }) => {
      const ref = await openPanel(page);
      await ref.focus();
      await page.keyboard.press(key);
      await expect.poll(() => clipboard(page)).toBe(g.b.reference);
      await expect(toasts(page)).toHaveText(success(g.b.reference));
    });
  }

  test("the toast's X closes it at once", async ({ page }) => {
    const ref = await openPanel(page);
    await ref.click();
    await expect(toasts(page)).toHaveCount(1);
    await toasts(page).getByRole("button", { name: "Dismiss notification" }).click();
    await expect(toasts(page)).toHaveCount(0);
  });

  test("untouched, the toast is gone after its 4 s, and not before", async ({ page }) => {
    const ref = await openPanel(page);
    await ref.click();
    await expect(toasts(page)).toHaveCount(1);
    await page.mouse.move(0, 0); // nothing hovers it
    await page.clock.runFor(3500);
    await expect(toasts(page), "still there before its time").toHaveCount(1);
    await page.clock.runFor(700); // past 4 s, and its 150 ms fade
    await expect(toasts(page)).toHaveCount(0);
    await expect(page.getByTestId("toast-leaving")).toHaveCount(0);
  });

  test("a refused write is an error toast, and nothing else changes", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, "writeText", { value: () => Promise.reject(new DOMException("denied", "NotAllowedError")) });
    });
    const ref = await openPanel(page);
    await ref.click();
    await expect(toasts(page)).toHaveText(`Couldn't copy ${g.b.reference} to the clipboard.`);
    await expect(toasts(page)).toHaveAttribute("data-type", "error");
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${g.b.number}(&|$)`));
  });

  test("no clipboard at all is an error toast too", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined });
    });
    const ref = await openPanel(page);
    await ref.click();
    await expect(toasts(page)).toHaveText(`Couldn't copy ${g.b.reference} to the clipboard.`);
    await expect(toasts(page)).toHaveAttribute("data-type", "error");
  });

  // The toast's focus handoff (console#129's audit, N11), through its
  // first user.
  test("from the keyboard, dismissing each toast in turn hands focus on, and after the last back to the reference", async ({ page }) => {
    const ref = await openPanel(page);
    await ref.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
    await expect(toasts(page)).toHaveCount(3);
    // Into the stack from the keyboard: a key press (that moves nothing) sets
    // the keyboard modality, so the X's focus is :focus-visible, as after Tab.
    await page.keyboard.press("Shift");
    await toasts(page).first().getByRole("button", { name: "Dismiss notification" }).focus();
    expect(await focused(page)).toBe("toast 0");
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Enter");
      await page.clock.runFor(200);
      await expect(toasts(page)).toHaveCount(2 - i);
      seen.push(await focused(page));
    }
    expect(seen, "the next toast's X, then the next, then back where focus came from").toEqual(["toast 0", "toast 0", "node-reference"]);
  });

  test("a click on a toast's X lets focus go, rather than moving it into another toast", async ({ page }) => {
    const ref = await openPanel(page);
    await ref.click();
    await ref.click();
    await expect(toasts(page)).toHaveCount(2);
    await toasts(page).first().getByRole("button", { name: "Dismiss notification" }).click();
    await page.clock.runFor(200);
    await expect(toasts(page)).toHaveCount(1);
    expect(await focused(page)).toBe("body");
  });

  test("a keyboard-focused toast pushed out by newer ones hands focus to a live toast's X", async ({ page }) => {
    const ref = await openPanel(page);
    for (let i = 0; i < 3; i++) await ref.click();
    await expect(toasts(page)).toHaveCount(3);
    await page.keyboard.press("Shift");
    await toasts(page).first().getByRole("button", { name: "Dismiss notification" }).focus();
    // Copy twice more without moving focus: the two oldest are pushed out,
    // the focused one among them (in one render or two, as the writes
    // resolve).
    await ref.evaluate((el: HTMLElement) => {
      el.click();
      el.click();
    });
    await page.clock.runFor(200);
    await expect(toasts(page)).toHaveCount(3);
    expect(await focused(page)).toMatch(/^toast [0-2]$/);
  });
});

// console#93: "unconnected" means related to nothing drawn, and being part
// of an epic is a relationship: with "show unconnected" off, an epic's
// edgeless child is drawn (and so is the epic), and a lone node is not.
test.describe("an epic's children are never unconnected", () => {
  const up = `${slug}-membership`;
  let epic: Filed;
  let kid: Filed;
  let lone: Filed;
  test.beforeAll(() => {
    skift(["project", "create", up, "--slug", up]);
    epic = create("an epic with no edges", undefined, up);
    kid = create("its child, with no edges either", epic, up);
    lone = create("a lone node, related to nothing", undefined, up);
  });

  for (const [label, view] of [
    ["grouping on", ""],
    ["grouping off", "&flat=1"],
  ] as const) {
    test(`with "show unconnected" off and ${label}, the epic's edgeless child is drawn, and the lone node is not`, async ({ page }) => {
      // "Show unconnected" is off unless the address says otherwise.
      await page.goto(`${state.baseURL}/projects/${up}${view ? `?${view.slice(1)}` : ""}`);
      await expect(card(page, kid)).toBeVisible();
      await expect(card(page, epic)).toBeVisible();
      await expect(card(page, lone)).toHaveCount(0);
    });
  }
});

// console#59: an epic box's title is the epic's popover, as a card is; the
// rest of the box opens nothing. A box drawn on its own names its epic's
// parent, as a card does.
test.describe("an epic box's title popover", () => {
  const ep = `${slug}-box-popover`;
  let outer: Filed;
  let epic: Filed;
  let first: Filed;
  test.beforeAll(() => {
    skift(["project", "create", ep, "--slug", ep]);
    outer = create("the outer epic", undefined, ep);
    epic = create("the inner epic", outer, ep);
    first = create("its first child", epic, ep);
    const second = create("its second child", epic, ep);
    // The second waits on the first: blocked.
    skift(["link", first.reference, second.reference, "-p", ep]);
    const gone = create("its finished child", epic, ep);
    skift(["complete", gone.reference, "--result", "done, for project-graph.spec.ts", "-p", ep]);
  });

  const title = (page: Page) => card(page, epic).getByTestId("box-title");

  test("Hovering an epic's title: with grouping on, resting the pointer on it opens the epic's popover, and its Open focuses the epic", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${ep}`);
    await expect(card(page, first)).toBeVisible();
    const popover = page.getByTestId("node-popover");

    await title(page).hover();
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("node-popover-reference")).toHaveAccessibleName(epic.reference);
    await expect(popover.getByTestId("node-popover-title")).toHaveText("the inner epic");
    // Its children by state: every state, each an icon and a count, in the
    // whole project summary's order, zeros included.
    const counts = popover.getByTestId("node-popover-children");
    await expect(counts).toContainText("3 children");
    const states = counts.getByTestId("node-popover-children-state");
    expect(
      await states.evaluateAll((els) => els.map((el) => [el.getAttribute("data-state"), el.textContent])),
      "each state an icon and a count, no state word",
    ).toEqual([
      ["ready", "1"],
      ["claimed", "0"],
      ["held", "0"],
      ["blocked", "1"],
      ["open", "0"],
      ["done", "1"],
      ["dropped", "0"],
    ]);
    await expect(states.first().locator('[aria-label="ready"]'), "the icon names its state").toHaveCount(1);
    await page.getByTestId("node-popover-open").click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${epic.number}(&|$)`));
  });

  test("Hovering inside an epic: resting on the box's empty space opens no popover, and a child card opens its own", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${ep}`);
    await expect(card(page, first)).toBeVisible();
    const popover = page.getByTestId("node-popover");

    const spot = await boxEmptySpot(page, epic);
    await page.mouse.move(spot.x, spot.y);
    await page.waitForTimeout(700);
    await expect(popover, "the box's empty space opens nothing").toHaveCount(0);

    await card(page, first).hover();
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("node-popover-title"), "the child's popover is the child's").toHaveText("its first child");
  });

  // console#104: the focused node has no popover (console#75), so its
  // panel keeps the counts, in its header above the description.
  test("A focused epic keeps its child counts: its panel shows, above the description, its children counted by state, every state shown", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${ep}?focus=${epic.number}`);
    const counts = panel(page).getByTestId("node-children-counts");
    await expect(counts).toBeVisible();
    await expect(counts).toContainText("3 children");
    const states = counts.getByTestId("node-children-counts-state");
    expect(
      await states.evaluateAll((els) => els.map((el) => [el.getAttribute("data-state"), el.textContent])),
      "every state an icon and a count, in the whole project summary's order, zeros included",
    ).toEqual([
      ["ready", "1"],
      ["claimed", "0"],
      ["held", "0"],
      ["blocked", "1"],
      ["open", "0"],
      ["done", "1"],
      ["dropped", "0"],
    ]);
    await expect(states.first().locator('[aria-label="ready"]'), "the icon names its state").toHaveCount(1);
    // The states have a line of their own, below "N children", and all
    // seven stay on it.
    const tops = await states.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size, "all seven states on one line").toBe(1);
    const total = await counts.getByText("3 children").boundingBox();
    expect(total!.y + total!.height, "below N children").toBeLessThanOrEqual(tops[0]);
    expect(await within(counts, panel(page).getByTestId("node-detail-more")), "in the panel's header").toBe(true);
    const description = panel(page).getByTestId("node-body");
    await expect(description).toBeVisible();
    const [c, d] = await Promise.all([counts.boundingBox(), description.boundingBox()]);
    expect(c!.y + c!.height, "above the description").toBeLessThanOrEqual(d!.y);
  });

  test("focusing a node without children shows no child counts in its panel", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${ep}?focus=${first.number}`);
    await expect(panel(page).getByTestId("node-title")).toHaveText("its first child");
    await expect(panel(page).getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(panel(page).getByTestId("node-children-counts")).toHaveCount(0);
  });

  test("clicking the title still focuses the epic", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${ep}`);
    await title(page).click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${epic.number}(&|$)`));
  });

  test("a box drawn on its own names its epic's parent; inside the parent's box it doesn't repeat it", async ({ page }) => {
    // Grouping off, the epic focused: drawn as a box with its parent left out.
    await page.goto(`${state.baseURL}/projects/${ep}?focus=${epic.number}&flat=1`);
    await expect(card(page, first)).toBeVisible();
    await expect(card(page, outer)).toHaveCount(0);
    // box-epic is display: contents, so its parts are what show.
    const named = card(page, epic).getByTestId("box-epic");
    await expect(named.getByTestId("box-epic-reference")).toBeVisible();
    await expect(named).toContainText(`#${outer.number}`);
    await expect(named.getByTestId("box-epic-title")).toBeVisible();
    await expect(named).toContainText("the outer epic");
    await expectNoHorizontalOverflow(card(page, epic).getByTestId("box-header"), "box header");

    // Grouping on: the epic's box sits in its parent's, which says it.
    await page.goto(`${state.baseURL}/projects/${ep}`);
    await expect(card(page, first)).toBeVisible();
    expect(await within(card(page, epic), card(page, outer)), "the epic's box is inside its parent's").toBe(true);
    await expect(card(page, epic).getByTestId("box-epic")).toHaveCount(0);
    await expect(card(page, outer).getByTestId("box-epic"), "a root epic names no parent").toHaveCount(0);
  });
});

// console#59, from its audit: in a box as narrow as its one child, the
// parent line gives way before the epic's own title, down to "in #N",
// and nothing overflows the header. The focused epic opens no popover:
// its panel shows it all (console#75).
test.describe("a narrow epic box naming its parent", () => {
  const np = `${slug}-narrow-parent`;
  let outer: Filed;
  let epic: Filed;
  let child: Filed;
  test.beforeAll(() => {
    skift(["project", "create", np, "--slug", np]);
    outer = create("an outer epic whose title is also far too long to fit in any narrow box header", undefined, np);
    epic = create("an inner epic whose title is far too long to fit in a box as narrow as its one child", outer, np);
    child = create("its one child", epic, np);
  });

  test("the parent line gives way before the title, down to in #N, with no overflow; the focused epic opens no popover", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${np}?focus=${epic.number}&flat=1`);
    await expect(card(page, child)).toBeVisible();
    const box = card(page, epic);
    const title = box.getByTestId("box-title");
    await expect(title).toBeVisible();
    const t = await title.evaluate((el) => ({ width: el.getBoundingClientRect().width, cut: el.scrollWidth > el.clientWidth }));
    test.info().annotations.push({ type: "title", description: JSON.stringify(t) });
    expect(t.width, "the epic's own title keeps room").toBeGreaterThan(40);
    expect(t.cut, "and is cut, not the whole of it").toBe(true);
    const reference = box.getByTestId("box-epic-reference");
    await expect(reference, "in #N stays").toBeVisible();
    expect(await reference.evaluate((el) => el.scrollWidth <= el.clientWidth), "whole").toBe(true);
    await expect(reference).toContainText(`#${outer.number}`);
    const parentTitle = await box.getByTestId("box-epic-title").evaluate((el) => el.getBoundingClientRect().width);
    expect(parentTitle, "the parent's title gave way first").toBeLessThan(t.width);
    await expectNoHorizontalOverflow(box.getByTestId("box-header"), "box header");

    // Focused: its panel already shows what the popover would.
    await title.hover();
    await page.waitForTimeout(700);
    await expect(page.getByTestId("node-popover")).toHaveCount(0);
  });
});

// console#40: the minimap draws a card in its state's color, and an epic's
// box translucent with a stroke, below the cards inside it and above the
// box it sits in.
test.describe("minimap colors", () => {
  const mp = `${slug}-minimap`;
  let outer: Filed;
  let inner: Filed;
  let inInner: Filed;
  let inOuter: Filed;
  test.beforeAll(() => {
    skift(["project", "create", mp, "--slug", mp]);
    outer = create("the outer epic", undefined, mp);
    inner = create("the inner epic", outer, mp);
    inInner = create("a card in the inner epic", inner, mp);
    inOuter = create("a card in the outer epic", outer, mp);
  });

  const rect = (page: Page, n: Filed) => page.locator(`.react-flow__minimap .graph-minimap-${n.id}`);

  // What a CSS color resolves to on this page, as computed style reports
  // it, so a token compares with a rectangle's fill.
  const resolve = (page: Page, color: string) =>
    page.evaluate((c) => {
      const probe = document.createElement("span");
      probe.style.color = c;
      document.body.append(probe);
      const out = getComputedStyle(probe).color;
      probe.remove();
      return out;
    }, color);
  const paint = (l: Locator) => l.evaluate((el) => ({ fill: getComputedStyle(el).fill, stroke: getComputedStyle(el).stroke, strokeWidth: getComputedStyle(el).strokeWidth }));
  // The alpha of a computed color: rgba(), color(srgb … / a), or opaque.
  const alpha = (c: string) => {
    const m = c.match(/\/\s*([\d.]+)\s*\)$/) ?? c.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/);
    return m ? Number(m[1]) : 1;
  };
  // Where a rectangle is in the minimap's drawing order: later is on top.
  const order = (page: Page, n: Filed) =>
    page.locator(".react-flow__minimap-node").evaluateAll((els, id) => els.findIndex((el) => el.classList.contains(`graph-minimap-${id}`)), n.id);

  test("a card's rectangle has its state's color, for each state in the fixture", async ({ page }) => {
    // The main fixture: a and e ready, b and c blocked, d held, f dropped.
    await page.goto(`${state.baseURL}/projects/${slug}?closed=1&isolated=1&flat=1`);
    await expect(card(page, g.f)).toBeVisible();
    const cases: [Filed, string][] = [
      [g.a, "ready"],
      [g.b, "blocked"],
      [g.d, "held"],
      [g.f, "dropped"],
    ];
    for (const [n, s] of cases) {
      const r = rect(page, n);
      await expect(r, `${s} card ${n.reference} on the minimap`).toHaveCount(1);
      expect((await paint(r)).fill, `${s} card's fill`).toBe(await resolve(page, `var(--color-state-${s})`));
    }
  });

  test("an epic's rectangle is translucent with a stroke, under the cards inside it and over the epic it sits in", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${mp}`);
    await expect(card(page, inInner)).toBeVisible();
    for (const epic of [outer, inner]) {
      const r = rect(page, epic);
      await expect(r).toHaveCount(1);
      await expect(r).toHaveClass(/graph-minimap-box/);
      const p = await paint(r);
      test.info().annotations.push({ type: epic.reference, description: JSON.stringify(p) });
      expect(alpha(p.fill), "the box's fill is translucent").toBeLessThan(0.3);
      expect(alpha(p.fill), "but there").toBeGreaterThan(0);
      expect(p.stroke, "with a stroke").not.toBe("none");
      expect(alpha(p.stroke), "a visible one").toBeGreaterThan(0.5);
      expect(Number.parseFloat(p.strokeWidth)).toBeGreaterThan(0);
    }
    const [o, i, c1, c2] = await Promise.all([order(page, outer), order(page, inner), order(page, inInner), order(page, inOuter)]);
    expect(o, "the outer epic is drawn").toBeGreaterThanOrEqual(0);
    expect(i, "the nested epic is drawn over its parent").toBeGreaterThan(o);
    expect(c1, "a card in the inner epic over that epic").toBeGreaterThan(i);
    expect(c2, "a card in the outer epic over that epic").toBeGreaterThan(o);
    // A card keeps its state's color inside a box.
    expect((await paint(rect(page, inInner))).fill).toBe(await resolve(page, "var(--color-state-ready)"));
  });

  test("with grouping off there are no box rectangles, and cards keep their state colors", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${mp}?flat=1`);
    await expect(card(page, inInner)).toBeVisible();
    await expect(page.locator(".react-flow__minimap .graph-minimap-box")).toHaveCount(0);
    await expect(rect(page, inner), "the inner epic is a card").toHaveClass(/graph-minimap-card/);
    expect((await paint(rect(page, inInner))).fill).toBe(await resolve(page, "var(--color-state-ready)"));
    expect((await paint(rect(page, inner))).fill, "an epic drawn as a card has its state's color too").toBe(
      await resolve(page, `var(--color-state-${await card(page, inner).getByTestId("state-bar").getAttribute("data-state")})`),
    );
  });
});

// console#109: "Waits on" and "Waited on by" list everything open on either
// side, at any depth, walking only through open nodes; the header's count
// and "Holding up the most" follow the same rule.
test.describe("dependency lists at any depth", () => {
  const project = `${slug}-held`;
  const n = {} as Record<"up2" | "up2b" | "up1a" | "up1b" | "mid" | "down1" | "down2a" | "down2b" | "p" | "q" | "r", Filed>;
  const rows = (page: Page, id: string) => page.locator(`#panel-section-${id} button`);

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    // {up2, up2b} → up1a → mid ← up1b; mid → down1 → {down2a, down2b}
    n.up2 = create("up two", undefined, project);
    n.up2b = create("up two b", undefined, project);
    n.up1a = create("up one a", undefined, project);
    n.up1b = create("up one b", undefined, project);
    n.mid = create("the middle", undefined, project);
    n.down1 = create("down one", undefined, project);
    n.down2a = create("down two a", undefined, project);
    n.down2b = create("down two b", undefined, project);
    for (const [a, b] of [
      [n.up2, n.up1a],
      [n.up2b, n.up1a],
      [n.up1a, n.mid],
      [n.up1b, n.mid],
      [n.mid, n.down1],
      [n.down1, n.down2a],
      [n.down1, n.down2b],
    ])
      skift(["link", a.reference, b.reference, "-p", project]);
    // p → q(done) → r: q no longer holds r up, so neither does p. q is
    // completed before it is linked, while nothing blocks it.
    n.p = create("p, before a done node", undefined, project);
    n.q = create("q, done", undefined, project);
    n.r = create("r, after a done node", undefined, project);
    skift(["complete", n.q.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
    skift(["link", n.p.reference, n.q.reference, "-p", project]);
    skift(["link", n.q.reference, n.r.reference, "-p", project]);
  });

  test("everything on either side is listed, nearest first, with the far ones marked", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.mid.number}&nodeTab=dependency`);
    const waits = rows(page, "waits-on");
    // Two blockers two hops up, behind one of the two direct ones.
    await expect(waits).toHaveCount(4);
    await expect(waits.nth(0)).toContainText("up one a");
    await expect(waits.nth(1)).toContainText("up one b");
    await expect(waits.nth(2)).toContainText("up two");
    await expect(waits.nth(3)).toContainText("up two b");
    await expect(waits.nth(0).getByTestId("hops")).toHaveCount(0);
    await expect(waits.nth(1).getByTestId("hops")).toHaveCount(0);
    await expect(waits.nth(2).getByTestId("hops")).toHaveText("2 hops");
    await expect(waits.nth(3).getByTestId("hops")).toHaveText("2 hops");

    const waited = rows(page, "waited-on-by");
    await expect(waited).toHaveCount(3);
    await expect(waited.nth(0)).toContainText("down one");
    await expect(waited.nth(1)).toContainText("down two a");
    await expect(waited.nth(2)).toContainText("down two b");
    await expect(waited.nth(0).getByTestId("hops")).toHaveCount(0);
    await expect(waited.nth(1).getByTestId("hops")).toHaveText("2 hops");
    await expect(waited.nth(2).getByTestId("hops")).toHaveText("2 hops");

    // Finishing it unblocks only what it alone holds up.
    await expect(rows(page, "unblocks")).toHaveCount(1);
    await expect(rows(page, "unblocks").first()).toContainText("down one");
  });

  test("the header's count is the Waited on by count", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.up2.number}&nodeTab=dependency`);
    await expect(page.locator('[data-section="waited-on-by"]').getByTestId("section-toggle")).toHaveText("Waited on by · 5");
    await expect(page.getByTestId("node-detail-more")).toContainText("5 open nodes wait on this, transitively");
  });

  test("a done node in between breaks the chain", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.p.number}&nodeTab=dependency`);
    await expect(rows(page, "waited-on-by")).toHaveCount(0);
    await expect(page.locator("#panel-section-waited-on-by")).toContainText("Nothing open waits on it.");
    await expect(page.getByTestId("node-detail-more")).toContainText("0 open nodes wait on this, transitively");
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.r.number}&nodeTab=dependency`);
    await expect(rows(page, "waits-on")).toHaveCount(0);
    await expect(page.locator("#panel-section-waits-on")).toContainText("Nothing open: no blocker stands in its way.");
  });

  test("Holding up the most counts nothing beyond a done node", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    const holding = rows(page, "holding-up");
    // up2 and up2b tie at 5 behind; the lower number leads. "up two" alone
    // matches both, so the second row pins the order.
    await expect(holding.first()).toContainText("up two");
    await expect(holding.first()).toContainText("5 behind");
    await expect(holding.nth(1)).toContainText("up two b");
    await expect(holding.nth(1)).toContainText("5 behind");
    await expect(holding.filter({ hasText: "p, before a done node" })).toHaveCount(0);
  });
});

// console#110: hovering a node row in the side panel's lists, or reaching
// one by keyboard, previews its card on the canvas, as a filter result does.
test.describe("panel rows preview their card", () => {
  const project = `${slug}-rowpv`;
  const n = {} as Record<"a" | "b" | "c" | "epic" | "k1" | "k2" | "kDone", Filed>;
  // Children are a tab of their own (console#108), not a section.
  const rowsIn = (page: Page, section: string) =>
    page.locator(section === "children" ? '[data-testid="node-children"] [data-testid="node-link"]' : `#panel-section-${section} [data-testid="node-link"]`);
  const cardOf = (page: Page, f: Filed) => card(page, f).locator("[data-card]");
  const anyPreview = (page: Page) => page.locator("[data-preview]");
  // Somewhere in the panel that is no row.
  const offRows = (page: Page) => page.getByTestId("graph-panel").locator("h2").first().hover();

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    // a → b → c; an epic with two open children and a done one.
    n.a = create("row a", undefined, project);
    n.b = create("row b", undefined, project);
    n.c = create("row c", undefined, project);
    skift(["link", n.a.reference, n.b.reference, "-p", project]);
    skift(["link", n.b.reference, n.c.reference, "-p", project]);
    n.epic = create("row epic", undefined, project);
    n.k1 = create("row kid one", n.epic, project);
    n.k2 = create("row kid two", n.epic, project);
    n.kDone = create("row kid done", n.epic, project);
    skift(["complete", n.kDone.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
  });

  test("hovering a Waits on row previews its card, and moving off lets it go", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.b.number}&nodeTab=dependency`);
    await expect(cardOf(page, n.a)).toBeVisible();
    await rowsIn(page, "waits-on").filter({ hasText: "row a" }).hover();
    await expect(cardOf(page, n.a)).toHaveAttribute("data-preview", "true");
    // Grown and ringed.
    expect(await cardOf(page, n.a).evaluate((el) => el.getAnimations().map((a) => (a as CSSAnimation).animationName))).toContain("graph-jump");
    await expect(cardOf(page, n.a)).toHaveCSS("outline-style", "solid");
    await expect(anyPreview(page)).toHaveCount(1);
    // Only a preview: the focus stays.
    await expect(page).toHaveURL(new RegExp(`focus=${n.b.number}`));
    await offRows(page);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("hovering an epic's Children row previews the child's card", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.epic.number}&nodeTab=children`);
    await expect(cardOf(page, n.k2)).toBeVisible();
    await rowsIn(page, "children").filter({ hasText: "row kid two" }).hover();
    await expect(cardOf(page, n.k2)).toHaveAttribute("data-preview", "true");
    await offRows(page);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("hovering a Holding up the most row previews its card with nothing focused", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await expect(cardOf(page, n.a)).toBeVisible();
    const first = rowsIn(page, "holding-up").first();
    await expect(first).toContainText("row a");
    await first.hover();
    await expect(cardOf(page, n.a)).toHaveAttribute("data-preview", "true");
    await offRows(page);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("a row reached by Tab previews its card until focus moves on", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.b.number}&nodeTab=dependency`);
    await expect(cardOf(page, n.c)).toBeVisible();
    // Tab from the section's heading onto its first row.
    await page.locator('[data-section="unblocks"]').getByTestId("section-toggle").focus();
    await page.keyboard.press("Tab");
    const row = rowsIn(page, "unblocks").first();
    await expect(row).toBeFocused();
    await expect(cardOf(page, n.c)).toHaveAttribute("data-preview", "true");
    // Keyboard focus holds it wherever the pointer is...
    await offRows(page);
    await expect(cardOf(page, n.c)).toHaveAttribute("data-preview", "true");
    // ...and focus moving on lets it go.
    await page.locator('[data-section="unblocks"]').getByTestId("section-toggle").focus();
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("a row focused by the mouse, not the keyboard, leaves no preview once the pointer leaves", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.b.number}&nodeTab=dependency`);
    await expect(cardOf(page, n.c)).toBeVisible();
    // Pressed but not released on the row: the mouse focuses it (no
    // :focus-visible) without clicking, so the focus doesn't change.
    const row = rowsIn(page, "unblocks").first();
    await row.hover();
    await page.mouse.down();
    await expect(row).toBeFocused();
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
    await page.mouse.up();
    await expect(row).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`focus=${n.b.number}`));
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("a hovered row that leaves its list while its card stays drawn lets the card go", async ({ page }) => {
    // Its own nodes, since it links a new blocker mid-test.
    const { project: p, n: m } = await cameraProject("row-gone", ["gone b", "gone c", "gone x"], [[0, 1]]);
    await page.goto(`${state.baseURL}/projects/${p}?focus=${m[0].number}&nodeTab=dependency`);
    await expect(cardOf(page, m[1])).toBeVisible();
    await rowsIn(page, "unblocks").filter({ hasText: "gone c" }).hover();
    await expect(cardOf(page, m[1])).toHaveAttribute("data-preview", "true");
    // A second blocker: finishing b no longer unblocks c, so c's row goes
    // from under the pointer (no leave event), but c is still b's dependent
    // and its card stays drawn.
    skift(["link", m[2].reference, m[1].reference, "-p", p]);
    await refetch(page);
    await expect(rowsIn(page, "unblocks")).toHaveCount(0);
    await expect(cardOf(page, m[1])).toBeVisible();
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("clicking a row focuses its node and leaves no card previewed", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.b.number}&nodeTab=dependency`);
    await expect(cardOf(page, n.a)).toBeVisible();
    await rowsIn(page, "waits-on").filter({ hasText: "row a" }).click();
    await expect(page).toHaveURL(new RegExp(`focus=${n.a.number}`));
    await expect(page.getByTestId("node-title")).toHaveText("row a");
    // The row went with b's panel, so no leave event came; the pointer
    // moving off must still find nothing previewed.
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("a hovered row whose node leaves the canvas is forgotten, so it doesn't come back previewed", async ({ page }) => {
    // Its own nodes, since it closes and reopens one mid-test.
    const { project: p, n: m } = await cameraProject("row-stale", ["stale a", "stale b"], [[0, 1]]);
    await page.goto(`${state.baseURL}/projects/${p}?focus=${m[1].number}&nodeTab=dependency`);
    await expect(cardOf(page, m[0])).toBeVisible();
    await rowsIn(page, "waits-on").filter({ hasText: "stale a" }).hover();
    await expect(cardOf(page, m[0])).toHaveAttribute("data-preview", "true");
    // Done, a no longer waits in front of b: its row goes from under the
    // pointer (no leave event) and, with Show done off, its card too.
    skift(["complete", m[0].reference, "--result", "done, for project-graph.spec.ts", "-p", p]);
    await refetch(page);
    await expect(card(page, m[0])).toHaveCount(0);
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
    // Reopened, it is drawn again, and nothing points at it.
    execFileSync("skift", ["patch", "apply", "-", "--socket", state.skiftSocket, "-o", "json"], {
      input: JSON.stringify({ project: p, ops: [{ reopen_node: { node: m[0].reference, reason: "for project-graph.spec.ts" } }] }),
    });
    await refetch(page);
    await expect(cardOf(page, m[0])).toBeVisible();
    await expect(rowsIn(page, "waits-on").filter({ hasText: "stale a" })).toHaveCount(1);
    await page.waitForTimeout(300);
    await expect(anyPreview(page)).toHaveCount(0);
  });

  test("hovering a row whose node isn't drawn previews nothing", async ({ page }) => {
    // Show done is off, so the done child is listed but not drawn.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.epic.number}&nodeTab=children`);
    await expect(cardOf(page, n.k1)).toBeVisible();
    await expect(card(page, n.kDone)).toHaveCount(0);
    const row = rowsIn(page, "children").filter({ hasText: "row kid done" });
    await row.hover();
    await page.waitForTimeout(300);
    await expect(anyPreview(page)).toHaveCount(0);
    // A drawn sibling still previews: the hover itself works here.
    await rowsIn(page, "children").filter({ hasText: "row kid one" }).hover();
    await expect(cardOf(page, n.k1)).toHaveAttribute("data-preview", "true");
  });
});

// console#108: the focused node's panel is split into tabs (Body, Result,
// Children, Dependency, Comments); which one shows is ?nodeTab=.
test.describe("panel tabs", () => {
  const project = `${slug}-tabs`;
  const n = {} as Record<"leaf" | "b1" | "b2" | "b3" | "done" | "epic" | "kid1" | "kid2" | "talked" | "yak" | "doneEpic" | "walrus", Filed>;
  const tabsShown = (page: Page) => page.getByRole("tab").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tab));
  const tab = (page: Page, t: string) => page.locator(`[role="tab"][data-tab="${t}"]`);
  const tabPanel = (page: Page) => page.getByTestId("panel-tabpanel");
  const longBody = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long body, for project-graph.spec.ts.`).join("\n\n");

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    // A leaf with a long body and three open blockers, and no comments.
    n.leaf = create("tabs leaf", undefined, project);
    skift(["update", n.leaf.reference, "--body", longBody, "-p", project]);
    n.b1 = create("tabs blocker one", undefined, project);
    n.b2 = create("tabs blocker two", undefined, project);
    n.b3 = create("tabs blocker three", undefined, project);
    for (const b of [n.b1, n.b2, n.b3]) skift(["link", b.reference, n.leaf.reference, "-p", project]);
    // A done node with a result.
    n.done = create("tabs done", undefined, project);
    skift(["complete", n.done.reference, "--result", "the result of tabs done, for project-graph.spec.ts", "-p", project]);
    // An epic with two children.
    n.epic = create("tabs epic", undefined, project);
    n.kid1 = create("tabs kid one", n.epic, project);
    n.kid2 = create("tabs kid two", n.epic, project);
    // A node whose only match for "zebra" is in a comment, under a long body.
    n.talked = create("tabs talked", undefined, project);
    skift(["update", n.talked.reference, "--body", longBody, "-p", project]);
    skift(["comment", n.talked.reference, "a zebra in a comment, for project-graph.spec.ts", "-p", project]);
    // "yak" in its title, deep in its body, and in a comment.
    n.yak = create("tabs yak", undefined, project);
    const filler = (from: number) => Array.from({ length: 30 }, (_, i) => `Filler paragraph ${from + i}.`);
    skift(["update", n.yak.reference, "--body", [...filler(1), "Then, a yak in the body.", ...filler(31)].join("\n\n"), "-p", project]);
    skift(["comment", n.yak.reference, "A yak in a comment, for project-graph.spec.ts", "-p", project]);
    // A done epic with children and comments: all five tabs, with counts.
    n.doneEpic = create("tabs done epic", undefined, project);
    for (let i = 1; i <= 3; i++) {
      const kid = create(`tabs done kid ${i}`, n.doneEpic, project);
      skift(["complete", kid.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
    }
    skift(["complete", n.doneEpic.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
    for (let i = 1; i <= 12; i++) skift(["comment", n.doneEpic.reference, `note ${i}, for project-graph.spec.ts`, "-p", project]);
    // A done node whose only "walrus" is in its result (console#123).
    n.walrus = create("tabs finished", undefined, project);
    skift(["complete", n.walrus.reference, "--result", "Shipped; a walrus in the result, for project-graph.spec.ts", "-p", project]);
  });

  // Whether the first search mark inside the given part of the panel is on
  // view: inside the panel, and the topmost thing at its middle.
  const markOnViewIn = (page: Page, testId: string) =>
    page.evaluate((id) => {
      const r = [...(CSS.highlights.get("panel-search") ?? [])].find((x) => (x as Range).startContainer.parentElement?.closest(`[data-testid="${id}"]`)) as Range | undefined;
      if (!r) return "no highlight";
      const box = r.getBoundingClientRect();
      const p = document.querySelector("[data-graph-panel]")!.getBoundingClientRect();
      if (box.height === 0 || box.top < p.top || box.bottom > p.bottom) return "outside the panel";
      const hit = document.elementFromPoint(box.left + 1, box.top + box.height / 2);
      return hit && r.startContainer.parentElement?.contains(hit) ? "on view" : "covered";
    }, testId);
  const yakResult = (page: Page) => page.getByTestId("filter-result").filter({ hasText: "tabs yak" });
  const searchYak = async (page: Page, extra = "") => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=yak&qComments=true&isolated=1${extra}`);
    await expect(yakResult(page).locator('[data-where="comments"]')).toBeVisible();
  };

  // console#123: Result in the Include row searches each done node's result.
  const walrusResult = (page: Page) => page.getByTestId("filter-result").filter({ hasText: "tabs finished" });
  const searchWalrus = (page: Page, extra = "") =>
    page.goto(`${state.baseURL}/projects/${project}?filter=1&q=walrus&closed=1&isolated=1${extra}`);

  test("with Result included, a word only in a done node's result matches it, and its Result line opens the Result tab at the match", async ({ page }) => {
    await searchWalrus(page);
    await expect(page.getByTestId("filter-text-result")).not.toBeChecked();
    await page.getByTestId("filter-text-result").check();
    await expect(page).toHaveURL(/[?&]qResult=true(&|$)/);
    await expect(page.getByTestId("filter-result")).toHaveCount(1);
    const line = walrusResult(page).locator('[data-where="result"]');
    await expect(line).toBeVisible();
    await expect(line.locator("mark")).toHaveText("walrus");
    await line.dblclick();
    await expect(page).toHaveURL(new RegExp(`focus=${n.walrus.number}`));
    await expect(page).toHaveURL(/hlIn=result/);
    await expect(tab(page, "result")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("node-result")).toContainText("a walrus in the result");
    await expect.poll(() => markOnViewIn(page, "node-result")).toBe("on view");
  });

  test("with Result off, a word only in a result matches nothing", async ({ page }) => {
    await searchWalrus(page);
    await expect(page.getByTestId("filter-text-result")).not.toBeChecked();
    await expect(page.getByTestId("filter-count")).toHaveText(/^0 of \d+ drawn match$/);
    await expect(page.getByTestId("filter-result")).toHaveCount(0);
  });

  test("Result alone reads only done nodes, and a read that fails says results couldn't be read", async ({ page }) => {
    const read: string[] = [];
    let failing = false;
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (req?.view !== View.FULL) return route.continue();
      read.push(req.node);
      return failing ? route.abort() : route.continue();
    });
    await searchWalrus(page, "&qResult=true");
    await expect(walrusResult(page).locator('[data-where="result"]')).toBeVisible();
    // Open nodes have no result, so none of them is read in full for it.
    expect(read).toContain(n.walrus.reference);
    expect(read).toContain(n.done.reference);
    for (const open of [n.leaf, n.b1, n.epic, n.kid1, n.talked, n.yak]) expect(read).not.toContain(open.reference);

    failing = true;
    await page.getByTestId("filter-text-result").uncheck();
    await page.getByTestId("filter-text-result").check();
    const count = page.getByTestId("filter-count");
    await expect(count).toHaveAttribute("data-texts", "failed", { timeout: 15_000 });
    await expect(count).toHaveText(/^Results couldn't be read: 0 of \d+ drawn match without them$/);
  });

  test("double-clicking a result's body line opens the Body tab at the body's match, past a title match", async ({ page }) => {
    await searchYak(page, "&nodeTab=dependency");
    await yakResult(page).locator('[data-where="body"]').dblclick();
    await expect(page).toHaveURL(new RegExp(`focus=${n.yak.number}`));
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => markOnViewIn(page, "node-body")).toBe("on view");
    expect(await page.getByTestId("graph-panel").evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  });

  test("double-clicking a result's comment line opens the Comments tab at the comment's match, though the body matches too", async ({ page }) => {
    await searchYak(page);
    await yakResult(page).locator('[data-where="comments"]').dblclick();
    await expect(page).toHaveURL(new RegExp(`focus=${n.yak.number}`));
    await expect(tab(page, "comments")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => markOnViewIn(page, "comment-body")).toBe("on view");
    await expect(page).toHaveURL(/nodeTab=comments/);
  });

  test("double-clicking a result's title opens no tab, so the node opens on Body, whatever tab the address carried", async ({ page }) => {
    // An address carrying a tab into filter mode with no focus.
    await searchYak(page, "&nodeTab=comments");
    await yakResult(page).getByText("tabs yak").dblclick();
    await expect(page).toHaveURL(new RegExp(`focus=${n.yak.number}`));
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    await page.waitForTimeout(300);
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    await expect(page).not.toHaveURL(/nodeTab=/);
    await expect(page).not.toHaveURL(/hlIn=/);
    expect(await page.getByTestId("graph-panel").evaluate((el) => el.scrollTop)).toBe(0);
  });

  test("opening filter mode from a focus keeps the focus's tab (console#132), and closing it keeps the tab too", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}&nodeTab=dependency`);
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
    await page.locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(page).toHaveURL(/nodeTab=dependency/);
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
    // Escape in the text box (where "/" put the cursor) closes the search.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await expect(page).toHaveURL(/nodeTab=dependency/);
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
  });

  test("closing filter mode keeps a focused node's tab, and drops a tab with no focus", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&focus=${n.leaf.number}&nodeTab=comments`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await expect(tab(page, "comments")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("filter-close").click();
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await expect(page).toHaveURL(/nodeTab=comments/);
    await expect(tab(page, "comments")).toHaveAttribute("aria-selected", "true");
    // An address carrying a tab into filter mode with no focus.
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&nodeTab=comments`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await page.getByTestId("filter-close").click();
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
    await expect(page).not.toHaveURL(/nodeTab=/);
  });

  test("a failed refresh keeps the Result tab of a node whose details were read", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.done.number}&nodeTab=result`);
    await expect(page.getByTestId("node-result")).toContainText("the result of tabs done");
    const isFull = (body: Buffer | null) => !!body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL;
    let failed = 0;
    await page.route("**/skift.v1.GraphService/GetNode", (route) => {
      if (!isFull(route.request().postDataBuffer())) return route.continue();
      failed++;
      return route.abort();
    });
    await refetch(page);
    // The read's first try and its three retries all fail: the query is in
    // error then, its last good data kept.
    await expect.poll(() => failed, { timeout: 30000 }).toBeGreaterThanOrEqual(4);
    await page.waitForTimeout(500);
    expect(await tabsShown(page)).toEqual(["body", "result", "dependency", "comments"]);
    await expect(tab(page, "result")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("node-result")).toContainText("the result of tabs done");
  });

  test("the tab strip doesn't scroll on its own axis, and the selected tab's underline is whole", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.doneEpic.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    const list = page.getByTestId("panel-tabs");
    expect(await list.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    const l = (await list.boundingBox())!;
    const t = (await tab(page, "body").boundingBox())!;
    // The selected tab's underline ends on the list's bottom, where the
    // line is drawn: it covers the line, neither clipped nor short of it.
    expect(Math.abs(t.y + t.height - (l.y + l.height))).toBeLessThan(0.5);
    await list.hover();
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(200);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test("a tab switch drops an hlSeen the address carries without a search", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}&hlSeen=true`);
    await tab(page, "dependency").click();
    await expect(page).toHaveURL(/nodeTab=dependency/);
    await expect(page).not.toHaveURL(/hlSeen=/);
  });

  test("switching tabs replaces the history entry: Back goes to the node before, on the tab last left there", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await tab(page, "dependency").click();
    await page.locator('#panel-section-waits-on [data-testid="node-link"]').filter({ hasText: "tabs blocker one" }).click();
    await expect(page.getByTestId("node-title")).toHaveText("tabs blocker one");
    await tab(page, "comments").click();
    await tab(page, "body").click();
    await tab(page, "dependency").click();
    await page.goBack();
    await expect(page.getByTestId("node-title")).toHaveText("tabs leaf");
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(page.getByTestId("node-title")).toHaveText("tabs blocker one");
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
  });

  test("an open leaf has Body, Dependency and Comments; a done node adds Result; an epic adds Children with its count", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    expect(await tabsShown(page)).toEqual(["body", "dependency", "comments"]);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.done.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    expect(await tabsShown(page)).toEqual(["body", "result", "dependency", "comments"]);
    await tab(page, "result").click();
    await expect(page.getByTestId("node-result")).toContainText("the result of tabs done");
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.epic.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    expect(await tabsShown(page)).toEqual(["body", "children", "dependency", "comments"]);
    await expect(tab(page, "children").getByTestId("tab-count")).toHaveText("2");
    await expect(tab(page, "children")).toHaveAccessibleName("Children, 2");
  });

  test("tabs show icons only at the panel's default width, each named for assistive tech and in a tooltip", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await expect(tab(page, "body")).toBeVisible();
    for (const [t, name] of [["body", "Body"], ["dependency", "Dependency"], ["comments", "Comments"]] as const) {
      await expect(tab(page, t).getByTestId("tab-name")).toBeHidden();
      await expect(tab(page, t)).toHaveAttribute("title", name);
    }
    await expect(tab(page, "body")).toHaveAccessibleName("Body");
  });

  test("all five tabs with their names fit once the panel is wide enough, and the panel never scrolls sideways", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.doneEpic.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    expect(await tabsShown(page)).toEqual(["body", "result", "children", "dependency", "comments"]);
    await expect(tab(page, "comments").getByTestId("tab-count")).toHaveText("12");
    const fits = (sel: string) => page.locator(sel).first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    const widen = (w: string) => page.getByTestId("graph-panel").evaluate((el, width) => ((el as HTMLElement).style.width = width), w);
    // Just short of the width the names need: icons only.
    await widen("31rem");
    await expect(tab(page, "body").getByTestId("tab-name")).toBeHidden();
    expect(await fits('[data-testid="graph-panel"]')).toBe(true);
    // Past it: every name shows, and the strip and the panel still fit.
    await widen("33rem");
    for (const t of ["body", "result", "children", "dependency", "comments"]) await expect(tab(page, t).getByTestId("tab-name")).toBeVisible();
    expect(await fits('[data-testid="panel-tabs"]')).toBe(true);
    expect(await fits('[data-testid="graph-panel"]')).toBe(true);
  });

  test("a failed read of the node's details says so: Body from the graph's own read, no Result tab, Comments can't be read", async ({ page }) => {
    const isFull = (body: Buffer | null) => !!body && fromBinary(GetNodeRequestSchema, new Uint8Array(body)).view === View.FULL;
    await page.route("**/skift.v1.GraphService/GetNode", (route) => (isFull(route.request().postDataBuffer()) ? route.abort() : route.continue()));
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.done.number}`);
    await expect(page.getByTestId("node-title")).toHaveText("tabs done");
    await expect.poll(() => tabsShown(page), { timeout: 30000 }).toEqual(["body", "dependency", "comments"]);
    await expect(page.getByTestId("node-body")).toContainText("tabs done, for project-graph.spec.ts");
    await tab(page, "comments").click();
    await expect(tabPanel(page)).toHaveText("Couldn't read the details.");
  });

  test("a node with no comments shows the Comments tab with 0, and selecting it says so", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await expect(tab(page, "comments").getByTestId("tab-count")).toHaveText("0");
    await tab(page, "comments").click();
    await expect(tabPanel(page)).toHaveText("No comments yet.");
  });

  test("Body is the default, and no panel text says Description", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("node-body")).toContainText("Paragraph 1 of a long body");
    await expect(page).not.toHaveURL(/nodeTab=/);
    await expect(page.getByTestId("graph-panel")).not.toContainText("Description");
  });

  test("a long body no longer pushes the dependencies down", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await tab(page, "dependency").click();
    const rows = page.locator('#panel-section-waits-on [data-testid="node-link"]');
    await expect(rows).toHaveCount(3);
    for (let i = 0; i < 3; i++) await expect(rows.nth(i)).toBeInViewport();
    await expect(page.getByTestId("graph-panel")).toHaveJSProperty("scrollTop", 0);
  });

  test("the Dependency tab is in the address, survives a reload, and its four sections still fold", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}`);
    await tab(page, "dependency").click();
    await expect(page).toHaveURL(/nodeTab=dependency/);
    await page.reload();
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
    for (const id of ["waits-on", "unblocks", "waited-on-by", "chain"]) {
      const toggle = page.locator(`[data-section="${id}"]`).getByTestId("section-toggle");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator(`#panel-section-${id}`)).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
    }
  });

  test("the tab follows the reader across nodes", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}&nodeTab=dependency`);
    await page.locator('#panel-section-waits-on [data-testid="node-link"]').filter({ hasText: "tabs blocker one" }).click();
    await expect(page).toHaveURL(new RegExp(`focus=${n.b1.number}`));
    await expect(page.getByTestId("node-title")).toHaveText("tabs blocker one");
    await expect(tab(page, "dependency")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/nodeTab=dependency/);
    await expect(page.locator('#panel-section-unblocks [data-testid="node-link"]')).toHaveCount(0);
  });

  test("a tab the node lacks shows Body, and the address keeps it for the next node", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}&nodeTab=children`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    await expect(tabPanel(page)).toHaveAttribute("data-tab", "body");
    await expect(page.getByTestId("node-body")).toBeVisible();
    await expect(page).toHaveURL(/nodeTab=children/);
    // The next node has children: the tab comes back.
    await page.getByPlaceholder("focus #…").fill(String(n.epic.number));
    await page.getByPlaceholder("focus #…").press("Enter");
    await expect(page.getByTestId("node-title")).toHaveText("tabs epic");
    await expect(tab(page, "children")).toHaveAttribute("aria-selected", "true");
  });

  test("clearing the focus drops the tab from the address", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.leaf.number}&nodeTab=dependency`);
    await page.getByText("clear focus ✕").click();
    await expect(page.getByTestId("project-summary")).toBeVisible();
    await expect(page).not.toHaveURL(/nodeTab=/);
  });

  test("focusing a search hit whose first match is in a comment opens the Comments tab at the match", async ({ page }) => {
    // It has no edges: drawn only with Show unconnected on.
    await page.goto(`${state.baseURL}/projects/${project}?filter=1&q=zebra&qComments=true&isolated=1`);
    const row = page.getByTestId("filter-result").filter({ hasText: "tabs talked" });
    await expect(row).toHaveCount(1);
    // On the title, not the comment line: the first match decides.
    await row.getByText("tabs talked").dblclick();
    await expect(page).not.toHaveURL(/hlIn=/);
    await expect(page).toHaveURL(new RegExp(`focus=${n.talked.number}`));
    await expect(tab(page, "comments")).toHaveAttribute("aria-selected", "true");
    const comment = page.getByTestId("comment-body").filter({ hasText: "zebra" });
    await expect(comment).toBeInViewport();
    // Kept as the reader's own: the address says so, replacing the entry.
    await expect(page).toHaveURL(/nodeTab=comments/);
  });

  test("the tabs are reachable by keyboard, and arrow keys, Home and End move between them", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.done.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    // One tab in the Tab order: the selected one.
    await expect(page.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await page.getByText("clear focus ✕").focus();
    await page.keyboard.press("Tab");
    await expect(tab(page, "body")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "result")).toBeFocused();
    await expect(tab(page, "result")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("node-result")).toBeVisible();
    await page.keyboard.press("End");
    await expect(tab(page, "comments")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "body")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(tab(page, "comments")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(tab(page, "body")).toBeFocused();
    await expect(tab(page, "body")).toHaveAttribute("aria-selected", "true");
    // The tab panel is labelled by its tab, controlled by it alone, and
    // next in the Tab order, though its body has nothing else to stop on.
    await expect(tabPanel(page)).toHaveAttribute("aria-labelledby", "panel-tab-body");
    await expect(tab(page, "body")).toHaveAttribute("aria-controls", "panel-tabpanel-body");
    await expect(tab(page, "result")).not.toHaveAttribute("aria-controls");
    await page.keyboard.press("Tab");
    await expect(tabPanel(page)).toBeFocused();
  });
});

// console#111: a satisfied node (done, or dropped and not a gate) holds
// nothing up and waits on nothing; a dropped gate still blocks, keeps its
// lists, and is walked through.
test.describe("satisfied nodes hold nothing up", () => {
  const project = `${slug}-satisfied`;
  const n = {} as Record<"x" | "done" | "b" | "x2" | "drop" | "b2" | "x3" | "gate" | "c3" | "x4" | "endGate" | "asked" | "ran", Filed>;
  const heading = (page: Page, id: string) => page.locator(`[data-section="${id}"]`).getByTestId("section-toggle");
  const body = (page: Page, id: string) => page.locator(`#panel-section-${id}`);
  const rows = (page: Page, id: string) => page.locator(`#panel-section-${id} [data-testid="node-link"]`);
  const focusOn = async (page: Page, f: Filed) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${f.number}&nodeTab=dependency&closed=1`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  };

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    // x → done → b: done was completed while b still waits.
    n.x = create("sat x", undefined, project);
    n.done = create("sat done", undefined, project);
    n.b = create("sat b", undefined, project);
    // x2 → drop → b2: a plain dropped node.
    n.x2 = create("sat x2", undefined, project);
    n.drop = create("sat dropped", undefined, project);
    n.b2 = create("sat b2", undefined, project);
    // x3 → gate → c3: a dropped gate, which still blocks.
    n.x3 = create("sat x3", undefined, project);
    n.gate = create("sat gate", undefined, project);
    n.c3 = create("sat c3", undefined, project);
    for (const [a, b] of [[n.x, n.done], [n.done, n.b], [n.x2, n.drop], [n.drop, n.b2], [n.x3, n.gate], [n.gate, n.c3]] as const)
      skift(["link", a.reference, b.reference, "-p", project]);
    skift(["complete", n.done.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
    skift(["drop", n.drop.reference, "--reason", "no_longer_relevant", "-p", project]);
    skift(["update", n.gate.reference, "--assignee-kind", "user", "-p", project]);
    skift(["drop", n.gate.reference, "--reason", "no_longer_relevant", "-p", project]);
    // x4 → endGate: a dropped gate at the end of a chain.
    n.x4 = create("sat x4", undefined, project);
    n.endGate = create("sat end gate", undefined, project);
    skift(["link", n.x4.reference, n.endGate.reference, "-p", project]);
    skift(["update", n.endGate.reference, "--assignee-kind", "user", "-p", project]);
    skift(["drop", n.endGate.reference, "--reason", "no_longer_relevant", "-p", project]);
    // asked → ran: mill's denial. A gate blocks the run's node; the denial
    // drops the gate, and the run completes the node anyway.
    n.asked = create("sat asked", undefined, project);
    n.ran = create("sat ran", undefined, project);
    skift(["link", n.asked.reference, n.ran.reference, "-p", project]);
    skift(["update", n.asked.reference, "--assignee-kind", "user", "-p", project]);
    skift(["drop", n.asked.reference, "--reason", "no_longer_relevant", "-p", project]);
    skift(["complete", n.ran.reference, "--result", "done, for project-graph.spec.ts", "-p", project]);
  });

  test("a done node holds nothing up and waits on nothing: every list is empty and says so, and the header counts nothing", async ({ page }) => {
    await focusOn(page, n.done);
    await expect(heading(page, "unblocks")).toHaveText("Finishing it unblocks · 0");
    await expect(body(page, "unblocks")).toHaveText("Done: it holds nothing up.");
    await expect(heading(page, "waited-on-by")).toHaveText("Waited on by · 0");
    await expect(body(page, "waited-on-by")).toHaveText("Done: it holds nothing up.");
    await expect(heading(page, "waits-on")).toHaveText("Waits on · 0");
    await expect(body(page, "waits-on")).toHaveText("Done: it waits on nothing.");
    await expect(body(page, "chain")).toHaveText("Done: nothing has to finish before it.");
    await expect(page.getByTestId("node-behind")).toHaveCount(0);
    await expect(page.getByTestId("node-detail-more")).not.toContainText("wait on this");
  });

  test("the done node's open dependent works as before", async ({ page }) => {
    await focusOn(page, n.b);
    // Its done blocker no longer blocks it.
    await expect(body(page, "waits-on")).toHaveText("Nothing open: no blocker stands in its way.");
    await expect(page.getByTestId("node-behind")).toHaveText("0 open nodes wait on this, transitively");
    // And the done node's own blocker, x: the done node in between holds
    // nothing up, so nothing open waits on x.
    await focusOn(page, n.x);
    await expect(body(page, "waited-on-by")).toHaveText("Nothing open waits on it.");
  });

  test("a dropped node is treated as a done one, saying Dropped", async ({ page }) => {
    await focusOn(page, n.drop);
    await expect(body(page, "unblocks")).toHaveText("Dropped: it holds nothing up.");
    await expect(body(page, "waited-on-by")).toHaveText("Dropped: it holds nothing up.");
    await expect(body(page, "waits-on")).toHaveText("Dropped: it waits on nothing.");
    await expect(body(page, "chain")).toHaveText("Dropped: nothing has to finish before it.");
    await expect(page.getByTestId("node-behind")).toHaveCount(0);
  });

  test("a dropped gate still blocks: it keeps its lists and its header count, but finishing it unblocks nothing", async ({ page }) => {
    await focusOn(page, n.gate);
    await expect(rows(page, "unblocks")).toHaveCount(0);
    await expect(body(page, "unblocks")).toHaveText("A dropped gate can't be finished: what waits on it stays blocked unless it's reopened.");
    await expect(rows(page, "waited-on-by")).toHaveCount(1);
    await expect(rows(page, "waited-on-by").first()).toContainText("sat c3");
    await expect(rows(page, "waits-on").first()).toContainText("sat x3");
    await expect(page.getByTestId("node-behind")).toHaveText("1 open node waits on this, transitively");
  });

  test("the walk goes through a dropped gate in between, counting what is beyond it but not the gate, and Holding up the most counts through it", async ({ page }) => {
    await focusOn(page, n.x3);
    const waited = rows(page, "waited-on-by");
    // Not the gate: dropped, it waits on nothing itself.
    await expect(waited).toHaveCount(1);
    await expect(waited.nth(0)).toContainText("sat c3");
    await expect(waited.nth(0).getByTestId("hops")).toHaveText("2 hops");
    await expect(page.getByTestId("node-behind")).toHaveText("1 open node waits on this, transitively");
    await page.goto(`${state.baseURL}/projects/${project}?closed=1`);
    const holding = page.locator('#panel-section-holding-up [data-testid="node-link"]');
    await expect(holding.filter({ hasText: "sat x3" })).toContainText("1 behind");
    // The gate ranks: it does block c3.
    await expect(holding.filter({ hasText: "sat gate" })).toContainText("1 behind");
    // A plain dropped node in between cuts the chain: x2 holds nothing up.
    await expect(holding.filter({ hasText: "sat x2" })).toHaveCount(0);
  });

  test("a dropped gate at the end of a chain waits on nothing: its blocker counts nothing waiting on it", async ({ page }) => {
    await focusOn(page, n.x4);
    await expect(rows(page, "waited-on-by")).toHaveCount(0);
    await expect(body(page, "waited-on-by")).toHaveText("Nothing open waits on it.");
    await expect(page.getByTestId("node-behind")).toHaveText("0 open nodes wait on this, transitively");
    // The gate itself: nothing open waits on it, so nothing stays blocked.
    await focusOn(page, n.endGate);
    await expect(body(page, "unblocks")).toHaveText("A dropped gate can't be finished.");
    await expect(body(page, "waited-on-by")).toHaveText("Nothing open waits on it.");
    await page.goto(`${state.baseURL}/projects/${project}?closed=1`);
    await expect(page.locator('#panel-section-holding-up [data-testid="node-link"]').filter({ hasText: "sat x4" })).toHaveCount(0);
  });

  test("a node completed past a dropped gate shows no hidden blocker on its card, as its panel says it waits on nothing", async ({ page }) => {
    // The default view: done and dropped nodes not drawn, but the focus is.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.ran.number}&nodeTab=dependency`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    await expect(card(page, n.asked)).toHaveCount(0);
    await expect(card(page, n.ran)).toBeVisible();
    await expect(card(page, n.ran)).not.toContainText("hidden");
    await expect(body(page, "waits-on")).toHaveText("Done: it waits on nothing.");
    // And the denied gate: the run it would have blocked got done, so
    // nothing stays blocked behind it.
    await focusOn(page, n.asked);
    await expect(body(page, "unblocks")).toHaveText("A dropped gate can't be finished.");
  });
});

// console#112: a long "Waits on" or "Waited on by" list shows its direct
// neighbors and farther rows up to ten in all, and folds the rest behind
// "show N more". Unfolding lasts for the current focus only.
test.describe("long dependency lists fold their far end", () => {
  const project = `${slug}-held-fold`;
  const n = {} as Record<"root" | "wide" | "up", Filed>;
  const direct: Filed[] = [];
  const rows = (page: Page, id: string) => page.locator(`#panel-section-${id} button:not([data-testid="held-more"])`);
  const more = (page: Page, id: string) => page.locator(`#panel-section-${id}`).getByTestId("held-more");

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    const link = (a: Filed, b: Filed) => skift(["link", a.reference, b.reference, "-p", project]);
    // root → d1, d2, d3 (direct); d1 → f1 … f27 (two hops): 30 wait on root.
    n.root = create("the root of a long tail", undefined, project);
    for (let i = 1; i <= 3; i++) {
      const d = create(`direct ${i}`, undefined, project);
      direct.push(d);
      link(n.root, d);
    }
    for (let i = 1; i <= 27; i++) link(direct[0], create(`far ${String(i).padStart(2, "0")}`, undefined, project));
    // wide → w1 … w12 (direct); w1 → x1, x2, x3 (two hops).
    n.wide = create("a node with many direct dependents", undefined, project);
    const ws: Filed[] = [];
    for (let i = 1; i <= 12; i++) {
      const w = create(`wide direct ${String(i).padStart(2, "0")}`, undefined, project);
      ws.push(w);
      link(n.wide, w);
    }
    for (let i = 1; i <= 3; i++) link(ws[0], create(`wide far ${i}`, undefined, project));
    // up → root: 31 wait on up, only the root directly.
    n.up = create("upstream of the root", undefined, project);
    link(n.up, n.root);
  });

  test("A long tail is folded: the direct dependents and rows up to ten show, a button offers the rest, and pressing it lists all 30", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.root.number}&nodeTab=dependency`);
    await expect(page.locator('[data-section="waited-on-by"]').getByTestId("section-toggle"), "the count is every row").toHaveText("Waited on by · 30");
    const waited = rows(page, "waited-on-by");
    await expect(waited).toHaveCount(10);
    for (let i = 0; i < 3; i++) {
      await expect(waited.nth(i), "the direct dependents first").toContainText(`direct ${i + 1}`);
      await expect(waited.nth(i).getByTestId("hops")).toHaveCount(0);
    }
    await expect(waited.nth(3).getByTestId("hops")).toHaveText("2 hops");
    const button = more(page, "waited-on-by");
    await expect(button).toHaveText("show 20 more");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button, "its name says which list").toHaveAccessibleName("Waited on by: show 20 more");

    await button.click();
    await expect(waited).toHaveCount(30);
    await expect(waited.nth(29)).toContainText("far 27");
    await expect(button).toHaveText("show fewer");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-section="waited-on-by"]').getByTestId("section-toggle")).toHaveText("Waited on by · 30");

    await expect(button).toHaveAccessibleName("Waited on by: show fewer");

    // "show fewer" from the bottom of the unfolded list leaves the button
    // in view, not the reader far below the list. Chromium's scroll
    // anchoring would hold it there anyway; Safari has none, so it is
    // switched off here to test what the panel does itself. The tab panel
    // is padded so the panel can scroll past the list, as it would with a
    // taller one.
    await page.locator("[data-graph-panel]").evaluate((el) => (el.style.overflowAnchor = "none"));
    await page.getByTestId("panel-tabpanel").evaluate((el) => (el.style.paddingBottom = "200vh"));
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await expect(waited).toHaveCount(10);
    await expect(button).toHaveText("show 20 more");
    const inView = await button.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const p = el.closest("[data-graph-panel]")!.getBoundingClientRect();
      // In the panel, and not under its sticky header, tabs or heading.
      return b.top >= p.top && b.bottom <= p.bottom && document.elementFromPoint(b.left + 5, b.top + 2) === el;
    });
    expect(inView, "the button is still in view after folding").toBe(true);
  });

  test("a node with more direct dependents than ten shows them all and folds only rows past one hop", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.wide.number}&nodeTab=dependency`);
    await expect(page.locator('[data-section="waited-on-by"]').getByTestId("section-toggle")).toHaveText("Waited on by · 15");
    const waited = rows(page, "waited-on-by");
    await expect(waited).toHaveCount(12);
    for (let i = 0; i < 12; i++) await expect(waited.nth(i).getByTestId("hops")).toHaveCount(0);
    await expect(more(page, "waited-on-by")).toHaveText("show 3 more");
  });

  test("focusing another node starts folded again", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.root.number}&nodeTab=dependency`);
    await more(page, "waited-on-by").click();
    await expect(rows(page, "waited-on-by")).toHaveCount(30);
    // To the node upstream, from the root's "Waits on": its own long tail
    // starts folded.
    await rows(page, "waits-on").first().click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${n.up.number}(&|$)`));
    await expect(page.locator('[data-section="waited-on-by"]').getByTestId("section-toggle")).toHaveText("Waited on by · 31");
    await expect(rows(page, "waited-on-by"), "folded").toHaveCount(10);
    await expect(more(page, "waited-on-by")).toHaveText("show 21 more");
    // And back to the root from that list: folded again, though it was
    // unfolded before.
    await rows(page, "waited-on-by").first().click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${n.root.number}(&|$)`));
    await expect(rows(page, "waited-on-by"), "folded again").toHaveCount(10);
    await expect(more(page, "waited-on-by")).toHaveText("show 20 more");
  });

  test("the button is reachable and operable by keyboard", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.root.number}&nodeTab=dependency`);
    const button = more(page, "waited-on-by");
    await expect(button).toBeVisible();
    // Tab from the last row shown lands on the button.
    await rows(page, "waited-on-by").nth(9).focus();
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows(page, "waited-on-by")).toHaveCount(30);
    await expect(button).toBeFocused();
    await page.keyboard.press("Space");
    await expect(rows(page, "waited-on-by")).toHaveCount(10);
  });
});

// console#112, from its audit: unfolding belongs to one focused node of one
// project (numbers repeat across projects), and a live update that takes
// the fold away folds it.
test.describe("a folded dependency list's state", () => {
  const projects = [`${slug}-fold-a`, `${slug}-fold-b`, `${slug}-fold-live`];
  const far: Record<string, Filed[]> = {};
  const mid: Record<string, Filed> = {};
  const rows = (page: Page) => page.locator('#panel-section-waited-on-by button:not([data-testid="held-more"])');
  const more = (page: Page) => page.locator("#panel-section-waited-on-by").getByTestId("held-more");

  test.beforeAll(() => {
    // In each: root (#1) → mid → 11 far nodes. 12 wait on the root, so 10
    // show and 2 fold.
    for (const p of projects) {
      skift(["project", "create", p, "--slug", p]);
      const root = create("the root", undefined, p);
      mid[p] = create("the middle", undefined, p);
      skift(["link", root.reference, mid[p].reference, "-p", p]);
      far[p] = [];
      for (let i = 1; i <= 11; i++) {
        const f = create(`far ${String(i).padStart(2, "0")}`, undefined, p);
        far[p].push(f);
        skift(["link", mid[p].reference, f.reference, "-p", p]);
      }
    }
  });

  test("unfolding #1 in one project leaves #1 of another folded", async ({ page }) => {
    const [a, b] = projects;
    // B first, so its graph is cached when the reader comes back to it.
    await page.goto(`${state.baseURL}/projects/${b}?focus=1&nodeTab=dependency`);
    await expect(rows(page)).toHaveCount(10);
    // To A's #1 in the app, not a reload.
    await page.evaluate((to) => {
      history.pushState(history.state, "", to);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    }, `/projects/${a}?focus=1&nodeTab=dependency`);
    await expect(page).toHaveURL(new RegExp(`/projects/${a}\\?focus=1`));
    await expect(more(page)).toHaveText("show 2 more");
    await more(page).click();
    await expect(rows(page)).toHaveCount(12);
    // Back to B's #1: the same number, another node.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/projects/${b}\\?focus=1`));
    await expect(rows(page), "folded").toHaveCount(10);
    await expect(more(page)).toHaveText("show 2 more");
  });

  test("a live update that leaves nothing to fold folds the list, so growing again shows it folded", async ({ page }) => {
    const p = projects[2];
    await page.goto(`${state.baseURL}/projects/${p}?focus=1&nodeTab=dependency`);
    await more(page).click();
    await expect(rows(page)).toHaveCount(12);
    // Two far nodes dropped: 10 left, nothing to fold, no button.
    for (const f of far[p].slice(9)) skift(["drop", f.reference, "--reason", "no_longer_relevant", "-p", p]);
    await expect(rows(page)).toHaveCount(10);
    await expect(more(page)).toHaveCount(0);
    // Two more: 12 again, and folded.
    for (const t of ["new far a", "new far b"]) {
      const f = create(t, undefined, p);
      skift(["link", mid[p].reference, f.reference, "-p", p]);
    }
    await expect(more(page)).toHaveText("show 2 more");
    await expect(rows(page)).toHaveCount(10);
  });
});

// console#36: the side panel is resized by dragging its left border (or
// with the arrow keys), and a tab at its top-left edge snaps between the
// default width and the dragged one. Both, and the width, are kept per
// device.
test.describe("panel width", () => {
  const project = `${slug}-panel-width`;
  let node: Filed;
  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    node = create("a node whose panel is resized", undefined, project);
    // A body long enough that the panel scrolls.
    const long = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} of a long body.`).join("\n\n");
    skift(["update", node.reference, "--body", long, "-p", project]);
  });

  const frame = (page: Page) => page.getByTestId("graph-panel-frame");
  const handle = (page: Page) => page.getByTestId("panel-resize");
  const snap = (page: Page) => page.getByTestId("panel-snap");
  const width = async (page: Page) => Math.round((await frame(page).boundingBox())!.width);
  const viewportTransform = (page: Page) => page.locator(".react-flow__viewport").getAttribute("style");
  // Drags the handle by dx pixels (negative is left, which widens).
  async function drag(page: Page, dx: number) {
    const b = (await handle(page).boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
  }
  const open = (page: Page) => page.goto(`${state.baseURL}/projects/${project}?focus=${node.number}`);

  test("Resize the panel: dragging its border 120px left makes it 120px wider, a reload keeps it, and the clamp holds at both ends", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("node-title")).toBeVisible();
    expect(await width(page), "the default width").toBe(320);
    await drag(page, -120);
    await expect.poll(() => width(page)).toBe(440);
    await page.reload();
    await expect(page.getByTestId("node-title")).toBeVisible();
    expect(await width(page), "kept across a reload").toBe(440);

    const half = Math.floor(page.viewportSize()!.width / 2);
    await drag(page, -2000);
    await expect.poll(() => width(page), "no wider than half the viewport").toBe(half);
    await drag(page, 2000);
    await expect.poll(() => width(page), "no narrower than 280px").toBe(280);
  });

  test("Snap to the default width and back: the tab appears after a drag, snaps to the default and back, and a reload keeps either", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("node-title")).toBeVisible();
    await expect(snap(page), "nothing to snap between before a drag").toHaveCount(0);
    await drag(page, -120);
    await expect(snap(page)).toBeVisible();
    await expect(snap(page)).toHaveAttribute("aria-pressed", "true");
    await expect(snap(page)).toHaveAccessibleName("Your panel width");

    await snap(page).click();
    await expect.poll(() => width(page), "the default width").toBe(320);
    await expect(snap(page)).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await expect(page.getByTestId("node-title")).toBeVisible();
    expect(await width(page), "still snapped after a reload").toBe(320);
    await expect(snap(page)).toHaveAttribute("aria-pressed", "false");

    await snap(page).click();
    await expect.poll(() => width(page), "back to the dragged width").toBe(440);
    await page.reload();
    await expect(page.getByTestId("node-title")).toBeVisible();
    expect(await width(page)).toBe(440);
    await expect(snap(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("double-clicking the border snaps the same way as the tab", async ({ page }) => {
    await open(page);
    await drag(page, -120);
    await expect.poll(() => width(page)).toBe(440);
    await handle(page).dblclick();
    await expect.poll(() => width(page)).toBe(320);
    await expect(snap(page)).toHaveAttribute("aria-pressed", "false");
    await handle(page).dblclick();
    await expect.poll(() => width(page)).toBe(440);
    await expect(snap(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("the border is a focusable separator: arrow keys resize, aria-valuenow follows, and the width persists", async ({ page }) => {
    await open(page);
    const sep = page.getByRole("separator", { name: "Panel width" });
    await expect(sep).toHaveAttribute("aria-orientation", "vertical");
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await expect(sep).toHaveAttribute("aria-valuemin", "280");
    await sep.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(sep).toHaveAttribute("aria-valuenow", "336");
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(sep).toHaveAttribute("aria-valuenow", "400");
    await page.keyboard.press("ArrowRight");
    await expect(sep).toHaveAttribute("aria-valuenow", "384");
    expect(await width(page)).toBe(384);
    await page.reload();
    await expect(page.getByRole("separator", { name: "Panel width" })).toHaveAttribute("aria-valuenow", "384");
    expect(await width(page)).toBe(384);
  });

  test("the snap tab stays at the panel's top-left edge while the panel scrolls", async ({ page }) => {
    await open(page);
    await drag(page, -120);
    await expect(snap(page)).toBeVisible();
    const at = async () => {
      const [t, p] = await Promise.all([snap(page).boundingBox(), page.getByTestId("graph-panel").boundingBox()]);
      return { right: Math.round(t!.x + t!.width), top: Math.round(t!.y - p!.y), left: Math.round(p!.x) };
    };
    const before = await at();
    expect(before.right, "flush with the panel's left edge, outside it").toBe(before.left);
    expect(before.top, "near the top").toBeLessThan(40);
    const panel = page.getByTestId("graph-panel");
    await panel.evaluate((el) => (el.scrollTop = 600));
    expect(await panel.evaluate((el) => el.scrollTop), "the panel did scroll").toBeGreaterThan(0);
    expect(await at(), "the tab didn't move").toEqual(before);
    await expect(snap(page), "and isn't clipped").toBeVisible();
  });

  // From the user's preview: a press on the border sometimes also started
  // Chrome's own drag and drop (a globe icon followed the pointer, and the
  // panel didn't resize). The press is the resize's alone: no native drag,
  // and no text selected as the pointer sweeps over the panel.
  test("dragging the border starts no native drag and selects no text", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("node-body")).toBeVisible();
    // A native drag that starts on the handle anyway is refused.
    const refused = await handle(page).evaluate((el) => {
      const e = new DragEvent("dragstart", { bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(refused, "a native drag from the handle is cancelled").toBe(true);
    // The press's default is cancelled, so the browser gets no mouse press
    // to start a selection or a drag and drop from.
    await page.evaluate(() => {
      (window as unknown as { presses: number }).presses = 0;
      document.addEventListener("mousedown", () => (window as unknown as { presses: number }).presses++, { capture: true });
    });
    // Sweep from the handle right, across the panel's text, and back a bit.
    const b = (await handle(page).boundingBox())!;
    const body = (await page.getByTestId("node-body").boundingBox())!;
    const y = body.y + 10;
    await page.mouse.move(b.x + b.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(b.x + 30, y + 40, { steps: 6 });
    expect(await page.evaluate(() => document.documentElement.classList.contains("panel-resizing")), "the page is marked resizing").toBe(true);
    await page.mouse.move(b.x + 20, y + 80, { steps: 6 });
    await page.mouse.up();
    expect(await page.evaluate(() => (window as unknown as { presses: number }).presses), "no mouse press reached the page").toBe(0);
    expect(await page.evaluate(() => getSelection()?.toString() ?? ""), "no text was selected").toBe("");
    expect(await page.evaluate(() => document.documentElement.classList.contains("panel-resizing")), "and no longer once released").toBe(false);
    // It ended 20px right of the handle's left edge, having started at its
    // middle: that much narrower.
    await expect.poll(() => width(page), "the panel resized").toBe(Math.round(320 - (20 - b.width / 2)));
    await expect(handle(page), "the handle has focus, as a press would give it").toBeFocused();
  });

  test("resizing or snapping the panel doesn't refit or move the canvas's view", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("node-title")).toBeVisible();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    // Let the first fit settle: the view holds still across a pause.
    let before = await viewportTransform(page);
    await expect
      .poll(async () => {
        await page.waitForTimeout(300);
        const now = await viewportTransform(page);
        const still = now === before;
        before = now;
        return still;
      })
      .toBe(true);
    await drag(page, -120);
    await expect.poll(() => width(page)).toBe(440);
    await page.waitForTimeout(600);
    expect(await viewportTransform(page), "after a drag").toBe(before);
    await snap(page).click();
    await expect.poll(() => width(page)).toBe(320);
    await page.waitForTimeout(600);
    expect(await viewportTransform(page), "after a snap").toBe(before);
  });
});

// console#113: each comment shows who wrote it, when, and when it was last
// edited, and folds on its own.
test.describe("comment dates and folds", () => {
  const project = `${slug}-comments`;
  const n = {} as Record<"talky" | "found" | "codeOnly", Filed>;
  const words = Array.from({ length: 50 }, (_, i) => `word${i}`).join(" ");
  type Shown = { id: string; body: string; author: string; revisions?: { created_at: string }[] };
  // A wire time in milliseconds as the panel reads it (toMs: microseconds
  // rounded to the millisecond), not as Date.parse does (truncated).
  const wireMs = (t: string) => {
    const [whole, frac = ""] = t.replace(/Z$/, "").split(".");
    // Integer arithmetic on the nanoseconds, as timestampMs does: a float
    // product misrounds at exactly half a millisecond.
    return Date.parse(`${whole}Z`) + Math.round(Number(frac.padEnd(9, "0")) / 1e6);
  };
  const commentsOf = (f: Filed): Shown[] => {
    const shown = skift(["node", "show", f.reference, "-p", project]) as { comments?: Shown[] };
    return shown.comments ?? [];
  };
  const items = (page: Page) => page.getByTestId("comment");
  const open = async (page: Page, f: Filed) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${f.number}&nodeTab=comments&isolated=1`);
    await expect(page.getByTestId("node-comments")).toBeVisible();
  };

  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    // Two long comments; the first edited once.
    n.talky = create("talky", undefined, project);
    skift(["comment", n.talky.reference, `First line of the first comment.\n\n${words}\n\n${words}`, "-p", project]);
    skift(["comment", n.talky.reference, `First line of the second comment.\n\n${words}\n\n${words}`, "-p", project]);
    // Edited twice, a moment apart: the last edit's time is the newest
    // revision's, not the oldest's.
    const [firstComment] = commentsOf(n.talky);
    const editTo = (body: string) =>
      execFileSync("skift", ["patch", "apply", "-", "--socket", state.skiftSocket, "-o", "json"], {
        input: JSON.stringify({ project, ops: [{ edit_comment: { comment_id: firstComment.id, body } }] }),
      });
    editTo(`First line of the first comment, edited once.\n\n${words}`);
    execFileSync("sleep", ["0.3"]);
    editTo(`First line of the first comment, edited.\n\n${words}\n\n${words}`);
    // A comment holding a word to search for, past its first line.
    n.found = create("found", undefined, project);
    skift(["comment", n.found.reference, `An opening line.\n\n${words} a kestrel ${words}`, "-p", project]);
    // A comment with no text to preview: only an empty code block.
    n.codeOnly = create("code only", undefined, project);
    skift(["comment", n.codeOnly.reference, "```\n```", "-p", project]);
  });

  // skift serves no creation time for a comment: it is read from its id, a
  // ULID. The last edit's time is its newest revision's: when that body was
  // replaced (console#113; who edited is asked of skift as console#115).
  // The exact times are worked out in the browser, as the panel does.
  const exact = (page: Page, ms: number) => page.evaluate((t) => new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }), ms);
  const ulid = (id: string) => [...id.slice(0, 10)].reduce((ms, ch) => ms * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(ch), 0);

  test("When a comment was written and changed: who wrote it, when, and when it was last edited", async ({ page }) => {
    const [c1, c2] = commentsOf(n.talky);
    await open(page, n.talky);
    const [first, second] = [items(page).nth(0), items(page).nth(1)];
    await expect(items(page)).toHaveCount(2);
    // The author, by id (shown short, whole in its tooltip).
    await expect(first.locator(`[title="${c1.author}"]`)).toBeVisible();
    // The creation time, from the comment's id, with the exact time on hover.
    await expect(first.getByTestId("comment-created")).toHaveText("just now");
    await expect(first.getByTestId("comment-created")).toHaveAttribute("title", await exact(page, ulid(c1.id)));
    // To the millisecond: the time is the id's, not when the panel drew it.
    await expect(first.getByTestId("comment-created")).toHaveAttribute("datetime", new Date(ulid(c1.id)).toISOString());
    // Edited twice: when, from its newest revision.
    const newest = wireMs(c1.revisions!.at(-1)!.created_at);
    expect(c1.revisions).toHaveLength(2);
    expect(newest).not.toBe(wireMs(c1.revisions![0].created_at));
    await expect(first.getByTestId("comment-edited")).toHaveText("· edited just now");
    await expect(first.getByTestId("comment-edited-at")).toHaveAttribute("title", await exact(page, newest));
    await expect(first.getByTestId("comment-edited-at")).toHaveAttribute("datetime", new Date(newest).toISOString());
    await expect(first.getByTestId("comment-body")).toContainText("First line of the first comment, edited.");
    // Never edited: no edit time.
    await expect(second.getByTestId("comment-created")).toHaveAttribute("datetime", new Date(ulid(c2.id)).toISOString());
    await expect(second.getByTestId("comment-edited")).toHaveCount(0);
    // Each fold toggle says which comment it folds.
    await expect(first.getByTestId("comment-fold")).toHaveAccessibleName("Fold comment 1 of 2");
    await expect(second.getByTestId("comment-fold")).toHaveAccessibleName("Fold comment 2 of 2");
  });

  test("Fold a long comment: only its first line shows, the other is unchanged, and the fold survives a reload", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await page.evaluate(() => localStorage.removeItem("steading.graph.foldedComments"));
    await open(page, n.talky);
    const [first, second] = [items(page).nth(0), items(page).nth(1)];
    await first.getByTestId("comment-fold").click();
    await expect(first).toHaveAttribute("data-folded", "true");
    await expect(first.getByTestId("comment-fold")).toHaveAttribute("aria-expanded", "false");
    await expect(first.getByTestId("comment-preview")).toHaveText("First line of the first comment, edited.");
    await expect(first.getByTestId("comment-body")).toBeHidden();
    // Its header stays.
    await expect(first.getByTestId("comment-created")).toBeVisible();
    // One line: the preview is no taller than a line of its text.
    const lineHeight = await first.getByTestId("comment-preview").evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect((await first.getByTestId("comment-preview").boundingBox())!.height).toBeLessThanOrEqual(lineHeight + 1);
    // The second is unchanged.
    await expect(second).toHaveAttribute("data-folded", "false");
    await expect(second.getByTestId("comment-body")).toBeVisible();
    await expect(second.getByTestId("comment-preview")).toHaveCount(0);
    await page.reload();
    await expect(items(page).nth(0)).toHaveAttribute("data-folded", "true");
    await expect(items(page).nth(1)).toHaveAttribute("data-folded", "false");
    // And unfolds again.
    await items(page).nth(0).getByTestId("comment-fold").click();
    await expect(items(page).nth(0).getByTestId("comment-body")).toBeVisible();
    await expect(items(page).nth(0).getByTestId("comment-preview")).toHaveCount(0);
  });

  test("a search hit whose match is in a folded comment opens the Comments tab with it unfolded and the match in view", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    const [c] = commentsOf(n.found);
    await page.evaluate((id) => localStorage.setItem("steading.graph.foldedComments", JSON.stringify([id])), c.id);
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.found.number}&filter=1&q=kestrel&qComments=1&isolated=1`);
    await expect(page.locator('[role="tab"][data-tab="comments"]')).toHaveAttribute("aria-selected", "true");
    await expect(items(page).first()).toHaveAttribute("data-folded", "false");
    await expect(items(page).first().getByTestId("comment-body")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const r = [...(CSS.highlights.get("panel-search") ?? [])][0] as Range | undefined;
          if (!r) return "no highlight";
          const box = r.getBoundingClientRect();
          const p = document.querySelector("[data-graph-panel]")!.getBoundingClientRect();
          return box.height > 0 && box.top >= p.top && box.bottom <= p.bottom ? "in view" : "out of view";
        }),
      )
      .toBe("in view");
    // Unfolded for good, as the browser's find-in-page leaves a section.
    expect(await page.evaluate(() => localStorage.getItem("steading.graph.foldedComments"))).toBe("[]");
  });

  test("a folded comment stays findable: the browser's find-in-page match unfolds it", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    const [c] = commentsOf(n.found);
    await page.evaluate((id) => localStorage.setItem("steading.graph.foldedComments", JSON.stringify([id])), c.id);
    await open(page, n.found);
    const body = items(page).first().getByTestId("comment-body");
    await expect(body).toHaveAttribute("hidden", "until-found");
    // What the browser fires on a find-in-page match inside it.
    await body.evaluate((el) => el.dispatchEvent(new Event("beforematch")));
    await expect(items(page).first()).toHaveAttribute("data-folded", "false");
    await expect(body).toBeVisible();
  });

  test("a comment with no text to preview folds to its header alone", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await page.evaluate(() => localStorage.removeItem("steading.graph.foldedComments"));
    await open(page, n.codeOnly);
    const item = items(page).first();
    await item.getByTestId("comment-fold").click();
    await expect(item).toHaveAttribute("data-folded", "true");
    await expect(item.getByTestId("comment-preview")).toHaveCount(0);
    await expect(item.getByTestId("comment-body")).toBeHidden();
    await expect(item.getByTestId("comment-created")).toBeVisible();
  });
});

// console#118: the panel's "read …, live" footer is always at the panel's
// bottom: the content scrolls under it, and a short panel doesn't lift it.
test.describe("panel footer", () => {
  const project = `${slug}-footer`;
  let long: Filed;
  let bare: Filed;
  test.beforeAll(() => {
    skift(["project", "create", project, "--slug", project]);
    long = create("a node with a long body", undefined, project);
    skift(["update", long.reference, "--body", Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} of a long body.`).join("\n\n"), "-p", project]);
    bare = create("a node with almost nothing to show", undefined, project);
    skift(["update", bare.reference, "--body", "", "-p", project]);
  });

  const panelEl = (page: Page) => page.getByTestId("graph-panel");
  const footerEl = (page: Page) => page.getByTestId("graph-footer");
  // Where the footer is: its bottom against the panel's, and whether it is
  // what shows at its own middle (nothing drawn over it).
  const placed = (page: Page) =>
    footerEl(page).evaluate((f) => {
      const r = f.getBoundingClientRect();
      const p = f.closest("[data-graph-panel]")!.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { gap: Math.round(p.bottom - r.bottom), shown: !!hit && (hit === f || f.contains(hit)) };
    });

  test("The footer stays in view: with a body longer than the panel, it is at the panel's bottom before and after scrolling to the end", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${long.number}`);
    await expect(page.getByTestId("node-body")).toContainText("Paragraph 80");
    await expect(footerEl(page)).toContainText(/^read .+, live$/);
    expect(await panelEl(page).evaluate((el) => el.scrollHeight > el.clientHeight), "the panel scrolls").toBe(true);
    expect(await placed(page), "before scrolling").toEqual({ gap: 0, shown: true });
    await panelEl(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await panelEl(page).evaluate((el) => el.scrollTop), "scrolled").toBeGreaterThan(0);
    expect(await placed(page), "at the end").toEqual({ gap: 0, shown: true });
    await expect(page.getByText("Paragraph 80")).toBeInViewport();
    // On another tab too: the footer doesn't belong to any one of them.
    await page.goto(`${state.baseURL}/projects/${project}?focus=${long.number}&nodeTab=comments`);
    await expect(page.getByTestId("panel-tabpanel")).toHaveAttribute("data-tab", "comments");
    expect(await placed(page), "on the Comments tab").toEqual({ gap: 0, shown: true });
    // One line, whatever it says, with the whole as its tooltip.
    const line = await footerEl(page).evaluate((f) => ({
      oneLine: f.getBoundingClientRect().height <= parseFloat(getComputedStyle(f).lineHeight) + parseFloat(getComputedStyle(f).paddingTop) + parseFloat(getComputedStyle(f).paddingBottom) + 2,
      wraps: getComputedStyle(f).whiteSpace !== "nowrap",
      tooltip: f.getAttribute("title"),
    }));
    expect(line.oneLine, "the footer is one line").toBe(true);
    expect(line.wraps, "and never wraps").toBe(false);
    expect(line.tooltip).toMatch(/^read .+, live$/);
  });

  test("The footer sits at the bottom: with almost nothing to show, it is at the panel's bottom, not under the content", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${bare.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    expect(await panelEl(page).evaluate((el) => el.scrollHeight <= el.clientHeight), "nothing to scroll").toBe(true);
    expect(await placed(page)).toEqual({ gap: 0, shown: true });
  });

  test("the same in the whole-project summary and in filter mode", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${project}`);
    await expect(page.getByTestId("project-summary")).toBeVisible();
    // Soft, so filter mode is checked whether or not the summary holds.
    expect.soft(await placed(page), "summary").toEqual({ gap: 0, shown: true });
    await page.getByTestId("filter-toggle").click();
    await expect(page.getByTestId("filter-toggle")).toHaveAttribute("aria-pressed", "true");
    expect(await placed(page), "filter mode").toEqual({ gap: 0, shown: true });
  });
});

// console#141: the node references in a focused node's title, body, result
// and comments are links to the node each names. A project of its own,
// and a second one for a reference across projects:
//   src: titled "follows #t1"; its body names t2 in full, t1 bare, x1 in
//        the other project, and things that aren't node references (code,
//        a GitHub PR, "PR #t3", a number the graph doesn't hold); a
//        comment names t2, and src itself.
//   done: done, its result "Merged as PR #t3, fixing #t2."
test.describe("node references link to their node (console#141)", () => {
  const rp = `${slug}-refs`;
  const rx = `${slug}-refs-x`;
  const r = {} as Record<"t1" | "t2" | "t3" | "src" | "done" | "held" | "x1", Filed>;
  // A number no node in rp has: the project holds six.
  const missing = 9999;
  test.beforeAll(() => {
    skift(["project", "create", rp, "--slug", rp]);
    skift(["project", "create", rx, "--slug", rx]);
    r.t1 = create("the first target", undefined, rp);
    r.t2 = create("the second target", undefined, rp);
    r.t3 = create("a node a PR number matches", undefined, rp);
    r.src = create("the source", undefined, rp);
    r.done = create("a finished node", undefined, rp);
    r.x1 = create("a node in the other project", undefined, rx);
    skift(["update", r.src.reference, "--title", `follows #${r.t1.number}`, "-p", rp]);
    const body = [
      `Waits on ${r.t2.reference}, and see #${r.t1.number}.`,
      `Elsewhere: ${r.x1.reference}.`,
      `Not links: \`skift show #${r.t1.number}\`, steading-ai/console#116, PR #${r.t3.number}, and #${missing}.`,
      // Escaped, as the writer's "literal" (decoded in the browser, as the
      // page decodes it).
      `Escaped: &amp; \\#${r.t2.number} and &fjlig; \\#${r.t1.number}.`,
    ].join("\n\n");
    skift(["update", r.src.reference, "--body", body, "-p", rp]);
    skift(["comment", r.src.reference, `see #${r.t2.number} for the rest; this is #${r.src.number} itself`, "-p", rp]);
    skift(["complete", r.done.reference, "--result", `Merged as PR #${r.t3.number}, fixing #${r.t2.number}.`, "-p", rp]);
    r.held = create("a held node", undefined, rp);
    skift(["hold", r.held.reference, "--reason", `parked until #${r.t1.number} lands`, "-p", rp]);
  });

  const focus = async (page: Page, n: Filed, extra = "", project = rp) => {
    await page.goto(`${state.baseURL}/projects/${project}?focus=${n.number}${extra}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  };
  const links = (where: Locator) => where.getByTestId("node-ref-link");
  const link = (where: Locator, text: string) => links(where).filter({ hasText: new RegExp(`^${text}$`) });
  const focusedIs = async (page: Page, n: Filed, title: string, project = rp) => {
    await expect(page).toHaveURL(new RegExp(`/projects/${project}\\?(.*&)?focus=${n.number}(&|$)`));
    await expect(page.getByTestId("node-title")).toHaveText(title);
  };
  // Clicks a reference, checks it focused `to`, and that Back returns.
  const follow = async (page: Page, ref: Locator, to: Filed, title: string, back: { n: Filed; title: string }) => {
    await ref.click();
    await focusedIs(page, to, title);
    await page.goBack();
    await focusedIs(page, back.n, back.title);
  };

  test("Follow a reference in a node's body: the full reference focuses its node, and Back returns", async ({ page }) => {
    await focus(page, r.src);
    const body = page.getByTestId("node-body");
    await follow(page, link(body, r.t2.reference), r.t2, "the second target", { n: r.src, title: `follows #${r.t1.number}` });
    await follow(page, link(body, `#${r.t1.number}`), r.t1, "the first target", { n: r.src, title: `follows #${r.t1.number}` });
  });

  test("Follow a reference in a result", async ({ page }) => {
    await focus(page, r.done, "&nodeTab=result");
    await follow(page, link(page.getByTestId("node-result"), `#${r.t2.number}`), r.t2, "the second target", { n: r.done, title: "a finished node" });
  });

  test("Follow a reference in a comment; one naming the focused node itself changes nothing", async ({ page }) => {
    await focus(page, r.src, "&nodeTab=comments");
    const comment = page.getByTestId("comment-body");
    const self = link(comment, `#${r.src.number}`);
    await expect(self).toHaveAttribute("aria-current", "page");
    const before = await page.evaluate(() => [location.href, history.length]);
    await self.click();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => [location.href, history.length])).toEqual(before);
    await follow(page, link(comment, `#${r.t2.number}`), r.t2, "the second target", { n: r.src, title: `follows #${r.t1.number}` });
  });

  test("Follow a reference in a title", async ({ page }) => {
    await focus(page, r.src);
    await follow(page, link(page.getByTestId("node-title"), `#${r.t1.number}`), r.t1, "the first target", { n: r.src, title: `follows #${r.t1.number}` });
  });

  test("a reference to another project's node opens that project's page with it focused", async ({ page }) => {
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), r.x1.reference).click();
    await focusedIs(page, r.x1, "a node in the other project", rx);
  });

  test("Code and foreign references stay text: only the references to nodes link, each to its focus's address, with no tooltip beside its popover", async ({ page }) => {
    await focus(page, r.src);
    const body = page.getByTestId("node-body");
    const found = await links(body).evaluateAll((as) =>
      as.map((a) => {
        const url = new URL((a as HTMLAnchorElement).href);
        return { text: a.textContent, path: url.pathname, focus: url.searchParams.get("focus"), title: a.getAttribute("title"), target: a.getAttribute("target") };
      }),
    );
    expect(found).toEqual([
      // Each has the node's popover (console#143), so an empty title: no
      // tooltip of its own, and none of a parent's showing through.
      { text: r.t2.reference, path: `/projects/${rp}`, focus: String(r.t2.number), title: "", target: null },
      { text: `#${r.t1.number}`, path: `/projects/${rp}`, focus: String(r.t1.number), title: "", target: null },
      { text: r.x1.reference, path: `/projects/${rx}`, focus: String(r.x1.number), title: "", target: null },
    ]);
    // What didn't link is still there, as text.
    await expect(body).toContainText(`skift show #${r.t1.number}`);
    await expect(body).toContainText("steading-ai/console#116");
    await expect(body).toContainText(`PR #${r.t3.number}`);
    await expect(body).toContainText(`#${missing}`);
    await expect(body).toContainText(`Escaped: & #${r.t2.number} and fj #${r.t1.number}.`);
  });

  test("A pull request number is not a node reference, even when the graph holds that number", async ({ page }) => {
    await focus(page, r.done, "&nodeTab=result");
    const result = page.getByTestId("node-result");
    await expect(result).toHaveText(`Merged as PR #${r.t3.number}, fixing #${r.t2.number}.`);
    expect(await links(result).allTextContents()).toEqual([`#${r.t2.number}`]);
    const href = await link(result, `#${r.t2.number}`).evaluate((a) => new URL((a as HTMLAnchorElement).href));
    expect([href.pathname, href.searchParams.get("focus")]).toEqual([`/projects/${rp}`, String(r.t2.number)]);
  });

  test("a hold's reason links its references too", async ({ page }) => {
    await focus(page, r.held);
    await follow(page, link(page.getByTestId("node-hold"), `#${r.t1.number}`), r.t1, "the first target", { n: r.held, title: "a held node" });
  });

  test("in filter mode, a reference's href is the address its click goes to, the search kept, one history entry on", async ({ page }) => {
    await focus(page, r.src, "&filter=1&q=follows");
    const ref = link(page.getByTestId("node-body"), `#${r.t1.number}`);
    const href = await ref.evaluate((a) => (a as HTMLAnchorElement).href);
    expect(new URL(href).searchParams.get("q")).toBe("follows");
    expect(new URL(href).searchParams.get("filter")).toBe("true");
    const before = await page.evaluate(() => history.length);
    await ref.click();
    await focusedIs(page, r.t1, "the first target");
    expect(page.url()).toBe(href);
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
  });

  test("text typed into the search just before a click to another project is kept for Back", async ({ page }) => {
    await focus(page, r.src, "&filter=1&q=follow");
    // With a node focused, the search's controls are folded under its toggle.
    await page.getByTestId("filter-panel").getByRole("button", { name: "Find", exact: true }).click();
    await page.getByTestId("filter-text").fill("follows");
    await link(page.getByTestId("node-body"), r.x1.reference).click();
    await focusedIs(page, r.x1, "a node in the other project", rx);
    await page.goBack();
    await focusedIs(page, r.src, `follows #${r.t1.number}`);
    await expect(page).toHaveURL(/[?&]q=follows(&|$)/);
    await expect(page.getByTestId("filter-text")).toHaveValue("follows");
  });

  test("a Cmd/Ctrl-click opens the reference in a new tab and leaves this one where it was", async ({ page, context }) => {
    await focus(page, r.src);
    const opened = context.waitForEvent("page");
    await link(page.getByTestId("node-body"), `#${r.t1.number}`).click({ modifiers: ["ControlOrMeta"] });
    const tab = await opened;
    await tab.waitForLoadState();
    expect(new URL(tab.url()).searchParams.get("focus")).toBe(String(r.t1.number));
    await focusedIs(page, r.src, `follows #${r.t1.number}`);
    await tab.close();
  });

  test("a search term inside a title's reference is still marked inside the link", async ({ page }) => {
    await focus(page, r.src, `&filter=1&q=${encodeURIComponent(`#${r.t1.number}`)}&qBody=false`);
    const marks = () =>
      page.evaluate(() =>
        [...(CSS.highlights.get("panel-search") ?? [])].map((x) => ({
          text: x.toString(),
          in: (x as Range).startContainer.parentElement?.closest("[data-testid]")?.getAttribute("data-testid"),
          title: !!(x as Range).startContainer.parentElement?.closest('[data-testid="node-title"]'),
        })),
      );
    await expect(link(page.getByTestId("node-title"), `#${r.t1.number}`)).toBeVisible();
    await expect.poll(marks).toContainEqual({ text: `#${r.t1.number}`, in: "node-ref-link", title: true });
  });
});

// console#142: Markdown's element overrides are made once, so a re-render
// updates a node's body in place. A graph refresh (a watch event for the
// project re-renders the side panel) used to replace every code block and
// table in it, losing the reader's scroll position, and a test measuring
// one between locating and reading it read a detached element.
test.describe("a graph refresh leaves a node's body in place (console#142)", () => {
  const mp = `${slug}-md-stable`;
  let n: Filed;
  test.beforeAll(() => {
    skift(["project", "create", mp, "--slug", mp]);
    n = create("a body with a code block and a table", undefined, mp);
    const body = [
      "Before the code.",
      "```",
      `a command long enough to scroll sideways in the panel: ${"--flag ".repeat(30)}`,
      "```",
      "| a | b |\n|---|---|\n| 1 | 2 |",
    ].join("\n\n");
    skift(["update", n.reference, "--body", body, "-p", mp]);
  });

  test("A graph refresh leaves a node's body in place: the same code block and table, the code block still scrolled", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${mp}?focus=${n.number}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
    const body = page.getByTestId("node-body");
    await expect(body.locator("pre")).toBeVisible();
    await expect(body.locator("table")).toBeVisible();
    // Scrolled sideways, and both elements kept to compare after.
    const scrolled = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="node-body"]')!;
      const pre = root.querySelector("pre")!;
      pre.scrollLeft = 60;
      Object.assign(window, { __pre: pre, __table: root.querySelector("table") });
      return pre.scrollLeft;
    });
    expect(scrolled, "the code block scrolls").toBeGreaterThan(0);

    // Another node filed in the project, waiting on this one: the graph
    // refreshes, and its card in the neighborhood says it has.
    const other = create("filed while the body is open", undefined, mp);
    skift(["link", n.reference, other.reference, "-p", mp]);
    await expect(card(page, other)).toBeVisible();

    const after = await page.evaluate(() => {
      const w = window as unknown as { __pre: HTMLElement; __table: HTMLElement };
      const root = document.querySelector('[data-testid="node-body"]')!;
      return {
        preConnected: w.__pre.isConnected,
        tableConnected: w.__table.isConnected,
        samePre: root.querySelector("pre") === w.__pre,
        sameTable: root.querySelector("table") === w.__table,
        scrollLeft: w.__pre.scrollLeft,
      };
    });
    expect(after).toEqual({ preConnected: true, tableConnected: true, samePre: true, sameTable: true, scrollLeft: scrolled });
  });
});

// console#143: a node reference's link in the side panel shows the node's
// hover popover, as its card on the canvas does: the same NodeSummary in
// the same HoverCard, after the same pause. One of this project's nodes
// comes from the graph's own read; another project's is read once its
// popover opens.
//   src: titled "see #t1"; its body names t1 and x1 (in the other
//        project); a comment names t1 and src itself.
//   done: done, its result "fixed #t1".
test.describe("a node reference's link shows the node's popover (console#143)", () => {
  const pp = `${slug}-refpop`;
  const px = `${slug}-refpop-x`;
  const r = {} as Record<"t1" | "src" | "done" | "x1" | "epic" | "kid" | "a" | "b" | "tall", Filed>;
  // A number no node in the other project has.
  const missing = 999;
  test.beforeAll(() => {
    skift(["project", "create", pp, "--slug", pp]);
    skift(["project", "create", px, "--slug", px]);
    r.t1 = create("the popover's target", undefined, pp);
    r.src = create("the source", undefined, pp);
    r.done = create("a finished node", undefined, pp);
    r.x1 = create("a node in the other project", undefined, px);
    r.epic = create("an epic with a child", undefined, pp);
    r.kid = create("the epic's child", r.epic, pp);
    skift(["update", r.src.reference, "--title", `see #${r.t1.number}`, "-p", pp]);
    skift(["update", r.src.reference, "--body", `Names #${r.t1.number}.\n\nAnd elsewhere, ${r.x1.reference}, and missing there, ${px}#${missing}.\n\nAn epic: #${r.epic.number}.`, "-p", pp]);
    // The target's own body names a node: its popover's excerpt links nothing.
    skift(["update", r.t1.reference, "--body", `Its excerpt mentions #${r.src.number}.`, "-p", pp]);
    // Two nodes whose bodies name each other in the same place: following
    // one's link leaves the same link slot in the other's body (M1).
    r.a = create("node a", undefined, pp);
    r.b = create("node b", undefined, pp);
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    skift(["update", r.a.reference, "--body", `Names #${r.b.number} here.\n\n${long}`, "-p", pp]);
    skift(["update", r.b.reference, "--body", `Names #${r.a.number} here.`, "-p", pp]);
    // A title long enough to clamp in a short window, naming a node.
    r.tall = create(`follows #${r.t1.number}: ${"a title long enough to need its two lines and more, ".repeat(4)}`, undefined, pp);
    skift(["comment", r.src.reference, `see #${r.t1.number}; this is #${r.src.number} itself`, "-p", pp]);
    skift(["complete", r.done.reference, "--result", `fixed #${r.t1.number}`, "-p", pp]);
  });

  const focus = async (page: Page, n: Filed, extra = "") => {
    await page.goto(`${state.baseURL}/projects/${pp}?focus=${n.number}${extra}`);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
  };
  const link = (where: Locator, text: string) => where.getByTestId("node-ref-link").filter({ hasText: new RegExp(`^${text}$`) });
  const popover = (page: Page) => page.getByTestId("node-popover");
  // The popover names the node it shows.
  const shows = async (page: Page, n: Filed, title: string) => {
    await expect(popover(page)).toHaveCount(1);
    await expect(popover(page).getByTestId("node-popover-title")).toHaveText(title);
    await expect(popover(page).getByTestId("node-popover-reference")).toContainText(n.reference);
  };
  const closed = async (page: Page) => {
    await page.waitForTimeout(600);
    await expect(popover(page)).toHaveCount(0);
  };
  // GetNode reads in full, by the reference each asked for.
  const readsOf = (page: Page) => {
    const refs: string[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/skift.v1.GraphService/GetNode")) return;
      const body = request.postDataBuffer();
      if (body) refs.push(fromBinary(GetNodeRequestSchema, new Uint8Array(body)).node);
    });
    return refs;
  };

  test("Preview a reference before following it: hovering a link in the body opens the node's popover, and Open focuses it", async ({ page }) => {
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    // Its state, as its card shows it.
    await expect(popover(page)).toContainText("ready");
    await popover(page).getByTestId("node-popover-open").click();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${r.t1.number}(&|$)`));
    await expect(page.getByTestId("node-title")).toHaveText("the popover's target");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${r.src.number}(&|$)`));
    await expect(page.getByTestId("node-title")).toHaveText(`see #${r.t1.number}`);
  });

  // Round 1 of console#143's audit, L5.
  test("a same-project popover reads nothing, links nothing in its excerpt, and counts an epic's children", async ({ page }) => {
    const reads = readsOf(page);
    await focus(page, r.src);
    const before = reads.length;
    await link(page.getByTestId("node-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    await expect(popover(page).getByTestId("node-popover-excerpt")).toContainText(`#${r.src.number}`);
    await page.waitForTimeout(300);
    expect(reads.slice(before), "no read for the hover").toEqual([]);
    expect(await popover(page).locator("a").count(), "no link inside the popover").toBe(0);
    await page.mouse.move(0, 0);
    await expect(popover(page)).toHaveCount(0);
    await link(page.getByTestId("node-body"), `#${r.epic.number}`).hover();
    await shows(page, r.epic, "an epic with a child");
    await expect(popover(page).getByTestId("node-popover-children")).toBeVisible();
  });

  // M1: following a link closes its popover, even where the next node's
  // text puts a link in the same place, and nothing reopens under a
  // resting pointer.
  // The click case closes in headless Chromium even without the fix (the
  // text under the pointer changes width); the tap test below is the one
  // that fails without it.
  for (const how of ["Open", "a click on the link"] as const) {
    test(`following a link by ${how} closes its popover, though the next node's link sits in the same place`, async ({ page }) => {
      await focus(page, r.a);
      const ref = link(page.getByTestId("node-body"), `#${r.b.number}`);
      await ref.hover();
      await shows(page, r.b, "node b");
      if (how === "Open") await popover(page).getByTestId("node-popover-open").click();
      else await ref.click();
      await expect(page.getByTestId("node-title")).toHaveText("node b");
      await closed(page);
    });
  }

  // Round 2 of the audit, M3: into another project's node with the same
  // number, its graph already read, so React keeps the panel and the link
  // in the same place. Two projects whose first nodes are both #1:
  //   qa#1 "qa one, see qb#1"; qb#1 "qb one, see #2", its body back to qa#1.
  test.describe("into another project's node of the same number", () => {
    const qa = `${slug}-refpop-qa`;
    const qb = `${slug}-refpop-qb`;
    const q = {} as Record<"a1" | "b1" | "b2", Filed>;
    test.beforeAll(() => {
      skift(["project", "create", qa, "--slug", qa]);
      skift(["project", "create", qb, "--slug", qb]);
      q.a1 = create("qa one", undefined, qa);
      q.b1 = create("qb one", undefined, qb);
      q.b2 = create("qb two", undefined, qb);
      skift(["update", q.a1.reference, "--title", `qa one, see ${q.b1.reference}`, "-p", qa]);
      skift(["update", q.b1.reference, "--title", `qb one, see #${q.b2.number}`, "--body", `Back to ${q.a1.reference}.`, "-p", qb]);
    });

    test("following by Open closes the popover", async ({ page }) => {
      expect(q.a1.number).toBe(q.b1.number);
      await page.goto(`${state.baseURL}/projects/${qb}?focus=${q.b1.number}`);
      await expect(page.getByTestId("node-detail")).toHaveAttribute("data-loaded", "true");
      // To qa in the page, so qb's graph stays read.
      await link(page.getByTestId("node-body"), q.a1.reference).click();
      await expect(page.getByTestId("node-title")).toHaveText(`qa one, see ${q.b1.reference}`);
      await link(page.getByTestId("node-title"), q.b1.reference).hover();
      await shows(page, q.b1, `qb one, see #${q.b2.number}`);
      await popover(page).getByTestId("node-popover-open").click();
      await expect(page).toHaveURL(new RegExp(`/projects/${qb}\\?(.*&)?focus=${q.b1.number}(&|$)`));
      await expect(page.getByTestId("node-title")).toHaveText(`qb one, see #${q.b2.number}`);
      await closed(page);
    });
  });

  // M1 on a touch screen: a tap on a link follows it, and no popover is
  // left open over the panel (a touch has no mouseleave to close one).
  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 1280, height: 800 } });
    test("a tap on a link follows it and leaves no popover open", async ({ page }) => {
      await focus(page, r.a);
      await link(page.getByTestId("node-body"), `#${r.b.number}`).tap();
      await expect(page.getByTestId("node-title")).toHaveText("node b");
      await page.waitForTimeout(1000);
      await expect(popover(page)).toHaveCount(0);
    });
  });

  // M2: a clamped title carries a tooltip of its own; a link in it with a
  // popover carries an empty one, so the heading's doesn't show through.
  test("in a clamped title, a link's popover shows without the heading's tooltip", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await focus(page, r.tall);
    await expect(page.getByTestId("node-detail")).toHaveAttribute("data-tall", "true");
    const ref = link(page.getByTestId("node-title"), `#${r.t1.number}`);
    expect(await ref.evaluate((el) => ({ own: el.closest("[title]") === el, title: el.getAttribute("title") }))).toEqual({ own: true, title: "" });
    await ref.hover();
    await shows(page, r.t1, "the popover's target");
  });

  // L1: a popover opened by keyboard focus closes when the panel scrolls.
  test("a popover closes when the panel scrolls", async ({ page }) => {
    await focus(page, r.a);
    await link(page.getByTestId("node-body"), `#${r.b.number}`).focus();
    await shows(page, r.b, "node b");
    await page.getByTestId("graph-panel").evaluate((panel) => {
      const scroller = [panel, ...panel.querySelectorAll<HTMLElement>("*")].find((el) => el.scrollHeight > el.clientHeight + 100 && getComputedStyle(el).overflowY !== "visible")!;
      scroller.scrollTop += 300;
    });
    await expect(popover(page)).toHaveCount(0);
  });

  // L3: Escape closes a popover, however it opened, and goes no further.
  test("Escape closes a link's popover, opened by hover or by keyboard focus", async ({ page }) => {
    await focus(page, r.src);
    const ref = link(page.getByTestId("node-body"), `#${r.t1.number}`);
    await ref.hover();
    await shows(page, r.t1, "the popover's target");
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await ref.focus();
    await shows(page, r.t1, "the popover's target");
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    // Still the same focus: the Escape went no further.
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${r.src.number}(&|$)`));
  });

  test("Escape closes a card's popover on the canvas too, and only the popover: the search stays open", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${pp}?filter=1&isolated=1`);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    await card(page, r.t1).hover();
    await shows(page, r.t1, "the popover's target");
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
    // With nothing open, Escape is the page's again: it closes the search.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("filter-panel")).toHaveCount(0);
  });

  // Round 3, M4: a disclosure toggle is expanded too, but has no Escape of
  // its own: with focus on one, Escape still closes the popover, and goes
  // no further.
  // Clicks a toggle until it is expanded, then puts keyboard focus on it.
  const expandAndFocus = async (toggle: Locator) => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.focus();
    await expect(toggle).toBeFocused();
  };
  test("with focus on an expanded section toggle of the search, Escape closes a card's popover and leaves the search open", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${pp}?filter=1&isolated=1`);
    await expandAndFocus(page.getByTestId("filter-panel").getByTestId("filter-facets-toggle"));
    await card(page, r.t1).hover();
    await shows(page, r.t1, "the popover's target");
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    await expect(page.getByTestId("filter-panel")).toBeVisible();
  });

  test("with focus on an unfolded comment's fold toggle, Escape closes a link's popover in it", async ({ page }) => {
    await focus(page, r.src, "&nodeTab=comments");
    await expandAndFocus(page.getByTestId("comment-fold"));
    await link(page.getByTestId("comment-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
  });

  // Round 3, L10 and L11: an IME composition's Escape leaves the popover
  // open, whether it says so (isComposing) or only by keyCode 229 (WebKit).
  test("an Escape that ends an IME composition leaves the popover open; the next Escape closes it", async ({ page }) => {
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      await page.evaluate((i) => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...i })), init);
      await page.waitForTimeout(100);
      await expect(popover(page), JSON.stringify(init)).toHaveCount(1);
    }
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
  });

  // Round 4, L12: an open nav flyout takes Escape first too, with focus in
  // its panel or on its item.
  for (const where of ["in its panel", "on its item"] as const) {
    test(`with a card's popover open, Escape with focus ${where} closes the nav flyout first, then the popover`, async ({ page }) => {
      await page.goto(`${state.baseURL}/projects/${pp}?isolated=1`);
      await card(page, r.t1).hover();
      await shows(page, r.t1, "the popover's target");
      const item = page.getByTestId("sidebar").getByRole("link", { name: "Projects", exact: true });
      const flyout = page.getByTestId("nav-flyout");
      await item.focus();
      await page.keyboard.press("ArrowRight");
      await expect(flyout).toBeVisible();
      // Focus in the panel: its first link once the project list is drawn,
      // or the panel itself while the list is still loading (a busy machine).
      await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="nav-flyout"]'))).toBe(true);
      if (where === "on its item") {
        // Straight to the item, the flyout still open (focus stays inside
        // NavItem's wrapper): Shift+Tab from the panel depends on where in
        // it focus landed, which varies with how fast the list draws.
        await item.focus();
        await expect(item).toBeFocused();
        await expect(flyout).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(flyout).toHaveCount(0);
      await expect(popover(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(popover(page)).toHaveCount(0);
    });
  }

  // Round 2, L6: an open control with focus takes Escape first.
  test("with a card's popover open, Escape in the open project switcher closes the switcher first, then the popover", async ({ page }) => {
    await page.goto(`${state.baseURL}/projects/${pp}?isolated=1`);
    await card(page, r.t1).hover();
    await shows(page, r.t1, "the popover's target");
    // The mouse stays on the card; the keyboard opens the switcher.
    await page.getByRole("heading", { level: 1 }).getByRole("button").focus();
    await page.keyboard.press("Enter");
    const box = page.getByRole("combobox", { name: "Switch project" });
    await expect(box).toBeFocused();
    await page.keyboard.type("x");
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect(popover(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
  });

  test("the same from a link in the title, the result and a comment", async ({ page }) => {
    await focus(page, r.src);
    await link(page.getByTestId("node-title"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    await page.mouse.move(0, 0);
    await expect(popover(page)).toHaveCount(0);

    await focus(page, r.src, "&nodeTab=comments");
    await link(page.getByTestId("comment-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
    await page.mouse.move(0, 0);

    await focus(page, r.done, "&nodeTab=result");
    await link(page.getByTestId("node-result"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
  });

  test("keyboard focus on a link opens its popover too", async ({ page }) => {
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), `#${r.t1.number}`).focus();
    await shows(page, r.t1, "the popover's target");
  });

  test("Preview a node in another project: read when its popover opens, never before, and Open goes to its project", async ({ page }) => {
    const reads = readsOf(page);
    await focus(page, r.src);
    const ref = link(page.getByTestId("node-body"), r.x1.reference);
    await expect(ref).toBeVisible();
    // Drawn, and given time: nothing read for it.
    await page.waitForTimeout(500);
    expect(reads).not.toContain(r.x1.reference);
    await ref.hover();
    await shows(page, r.x1, "a node in the other project");
    expect(reads.filter((x) => x === r.x1.reference).length).toBeGreaterThanOrEqual(1);
    await popover(page).getByTestId("node-popover-open").click();
    await expect(page).toHaveURL(new RegExp(`/projects/${px}\\?(.*&)?focus=${r.x1.number}(&|$)`));
    await expect(page.getByTestId("node-title")).toHaveText("a node in the other project");
  });

  test("another project's popover says it is reading while it reads, and that it couldn't when the read fails", async ({ page }) => {
    const reads = readsOf(page);
    // The read of x1 is held, then failed, every time it is asked.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/skift.v1.GraphService/GetNode", async (route) => {
      const body = route.request().postDataBuffer();
      const req = body ? fromBinary(GetNodeRequestSchema, new Uint8Array(body)) : undefined;
      if (req?.node !== r.x1.reference) return route.continue();
      await held;
      return route.abort();
    });
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), r.x1.reference).hover();
    await expect(popover(page).getByTestId("node-popover-status")).toHaveText(`Reading ${r.x1.reference}…`);
    // Open is offered while it reads.
    await expect(popover(page).getByTestId("node-popover-open")).toBeVisible();
    release();
    // After the read's one retry.
    await expect(popover(page).getByTestId("node-popover-status")).toHaveText(`Couldn't read ${r.x1.reference}.`, { timeout: 10_000 });
    await expect(popover(page).getByTestId("node-popover-open")).toBeVisible();
    // Round 2, L9: one read and its one retry, no more.
    await page.waitForTimeout(500);
    expect(reads.filter((x) => x === r.x1.reference)).toHaveLength(2);
  });

  // Round 1 of console#143's audit, L2: a node that doesn't exist isn't
  // retried.
  test("another project's missing node says it couldn't be read at once, not after retries", async ({ page }) => {
    const reads = readsOf(page);
    await focus(page, r.src);
    await link(page.getByTestId("node-body"), `${px}#${missing}`).hover();
    await expect(popover(page).getByTestId("node-popover-status")).toHaveText(`Couldn't read ${px}#${missing}.`, { timeout: 3_000 });
    expect(reads.filter((x) => x === `${px}#${missing}`)).toHaveLength(1);
  });

  test("No popover for the node already focused", async ({ page }) => {
    await focus(page, r.src, "&nodeTab=comments");
    const self = link(page.getByTestId("comment-body"), `#${r.src.number}`);
    await expect(self).toHaveAttribute("aria-current", "page");
    await self.hover();
    await page.waitForTimeout(800);
    await expect(popover(page)).toHaveCount(0);
    // The other link in the same comment does open one.
    await link(page.getByTestId("comment-body"), `#${r.t1.number}`).hover();
    await shows(page, r.t1, "the popover's target");
  });

  test("a quick pass of the pointer over a link opens nothing", async ({ page }) => {
    await focus(page, r.src);
    const box = (await link(page.getByTestId("node-body"), `#${r.t1.number}`).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(100);
    // Away to the page's corner, over no link: a spot just below this one
    // may hold another link, whose own popover would open.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    await expect(popover(page)).toHaveCount(0);
    // Resting on it for the pause does.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await shows(page, r.t1, "the popover's target");
  });
});

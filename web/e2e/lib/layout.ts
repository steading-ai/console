// Layout assertions for the browser suite: text cut off with no visible
// sign, content wider than its box, a line box too short for its glyphs,
// one element drawn over another. Each takes a locator that may match many
// elements, checks every match, and fails listing every offender. With
// `{ soft: true }` a failure is recorded and the test goes on, so a sweep
// reports all of a page's problems rather than stopping at the first (a
// squeezed title must not hide a squeezed line below it). A locator
// matching nothing always fails at once: a sweep over nothing proves
// nothing.
//
// These measure geometry, not pixels. Screenshot comparison would catch
// more (colors, a glyph drawn wrong), but font rasterization differs
// between macOS and CI's Linux, so it is left out (console#32).
import { expect, type Locator } from "@playwright/test";

export interface CheckOptions {
  soft?: boolean;
}

const verdict = (soft?: boolean) => (soft ? expect.soft : expect);

async function expectSome(locator: Locator, what: string): Promise<void> {
  expect(await locator.count(), `${what}: the locator matched no element`).toBeGreaterThan(0);
}

// Catches: an element whose content is wider than it, so it scrolls
// sideways or spills. Names the widest descendant, which is usually the
// culprit (a long unbreakable word, a table, a pre that grew instead of
// scrolling). Descendants inside a box that clips or scrolls its own
// overflow are skipped: that box is the one doing the spilling.
// Cannot catch: content wider than the element but hidden by an ancestor
// with overflow: hidden; check that ancestor instead.
export async function expectNoHorizontalOverflow(locator: Locator, what = "element", { soft }: CheckOptions = {}): Promise<void> {
  await expectSome(locator, what);
  const problems = await locator.evaluateAll((els) =>
    els.flatMap((el) => {
      if (el.scrollWidth <= el.clientWidth + 1) return [];
      const clipsInside = (d: Element): boolean => {
        for (let a = d.parentElement; a && a !== el; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") return true;
        return false;
      };
      let widest: Element | undefined;
      let most = el.getBoundingClientRect().right;
      for (const d of el.querySelectorAll("*")) {
        if (clipsInside(d)) continue;
        const r = d.getBoundingClientRect().right;
        if (r > most + 0.5) [widest, most] = [d, r];
      }
      const culprit = widest ? ` (widest: <${widest.tagName.toLowerCase()}> "${(widest.textContent ?? "").trim().slice(0, 60)}")` : "";
      return [`scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}${culprit}`];
    }),
  );
  verdict(soft)(problems, `${what} overflows horizontally`).toEqual([]);
}

// Catches: text cut off with no sign that it was. A cut is allowed only
// where it shows: an ellipsis on one line (text-overflow: ellipsis with
// nowrap), or a line clamp that shows its full number of lines. A box
// squeezed below its clamp, which shows part of a line, fails.
// Cannot catch: ink outside the line box (descenders), which is not part of
// scrollHeight; expectFullLineHeight catches that. Nor text covered by a
// sibling; expectNoOverlap catches that.
export async function expectNotClipped(locator: Locator, what = "element", { soft }: CheckOptions = {}): Promise<void> {
  await expectSome(locator, what);
  const problems = await locator.evaluateAll((els) =>
    els.flatMap((el) => {
      const cs = getComputedStyle(el);
      const fontSize = parseFloat(cs.fontSize);
      const lineHeight = cs.lineHeight === "normal" ? fontSize * 1.2 : parseFloat(cs.lineHeight);
      const clamp = parseInt(cs.getPropertyValue("-webkit-line-clamp"), 10);
      const text = `"${(el.textContent ?? "").trim().slice(0, 50)}"`;
      const out: string[] = [];
      if (el.scrollWidth > el.clientWidth + 1) {
        const ellipsis = cs.textOverflow === "ellipsis" && /nowrap|pre/.test(cs.whiteSpace);
        if (!ellipsis) out.push(`${text}: cut horizontally with no ellipsis (scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`);
      }
      if (el.scrollHeight > el.clientHeight + 1) {
        const shownLines = el.clientHeight / lineHeight;
        if (!(clamp > 0)) {
          out.push(`${text}: cut vertically with no line clamp (scrollHeight ${el.scrollHeight} > clientHeight ${el.clientHeight})`);
        } else if (shownLines < clamp - 0.05) {
          out.push(`${text}: clamped to ${clamp} lines but only ${shownLines.toFixed(2)} lines tall, so a line is cut through`);
        }
      }
      return out;
    }),
  );
  verdict(soft)(problems, `${what} is cut off silently`).toEqual([]);
}

// Catches: a line of text in a box shorter than its line height, or a line
// height too tight for the font, either of which cuts off descenders (g, y,
// p) when the box clips its overflow. Only elements whose overflow is not
// visible are checked; a visible overflow cannot clip.
// Cannot catch: a glyph clipped by an ancestor's box; point it at that
// ancestor too.
export async function expectFullLineHeight(locator: Locator, what = "element", { soft }: CheckOptions = {}): Promise<void> {
  await expectSome(locator, what);
  const problems = await locator.evaluateAll((els) =>
    els.flatMap((el) => {
      const cs = getComputedStyle(el);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") return [];
      const fontSize = parseFloat(cs.fontSize);
      const lineHeight = cs.lineHeight === "normal" ? fontSize * 1.2 : parseFloat(cs.lineHeight);
      const text = `"${(el.textContent ?? "").trim().slice(0, 50)}"`;
      const out: string[] = [];
      if (lineHeight < fontSize * 1.15 - 0.01) out.push(`${text}: line height ${lineHeight}px is under 1.15 × font size ${fontSize}px`);
      if (el.clientHeight < Math.floor(lineHeight)) out.push(`${text}: ${el.clientHeight}px tall, under its ${lineHeight}px line height`);
      return out;
    }),
  );
  verdict(soft)(problems, `${what} is too short for its text`).toEqual([]);
}

// Catches: any element matched by `a` drawn over any element matched by
// `b`, by their on-screen boxes. An element matched by both is not
// compared with itself.
// Cannot catch: overlap inside an element's own box, or overlap by
// transparent padding that hides nothing; boxes are a proxy for ink.
export async function expectNoOverlap(a: Locator, b: Locator, what = "elements", { soft }: CheckOptions = {}): Promise<void> {
  await expectSome(a, `${what} (first set)`);
  await expectSome(b, `${what} (second set)`);
  const boxes = (l: Locator) =>
    l.evaluateAll((els) =>
      els.map((el, i) => {
        const r = el.getBoundingClientRect();
        const id = el.closest("[data-id]")?.getAttribute("data-id") ?? el.getAttribute("data-testid") ?? `#${i}`;
        return { el: id + ":" + (el.textContent ?? "").trim().slice(0, 30), x: r.left, y: r.top, r: r.right, b: r.bottom };
      }),
    );
  const [as, bs] = await Promise.all([boxes(a), boxes(b)]);
  const problems: string[] = [];
  for (const p of as)
    for (const q of bs) {
      if (p.el === q.el) continue;
      const w = Math.min(p.r, q.r) - Math.max(p.x, q.x);
      const h = Math.min(p.b, q.b) - Math.max(p.y, q.y);
      if (w > 0.5 && h > 0.5) problems.push(`${p.el} overlaps ${q.el} by ${w.toFixed(1)}×${h.toFixed(1)}px`);
    }
  verdict(soft)(problems, `${what} overlap`).toEqual([]);
}

// Catches: an element that pokes out of its container, the closest
// ancestor matching `container`, so whatever clips that container (or
// draws over its edge) cuts it: the usual way descenders vanish when a
// fixed-height card holds more text than fits.
// Cannot catch: overflow inside the element itself; see expectNotClipped.
export async function expectWithin(locator: Locator, container: string, what = "element", { soft }: CheckOptions = {}): Promise<void> {
  await expectSome(locator, what);
  const problems = await locator.evaluateAll(
    (els, sel) =>
      els.flatMap((el) => {
        const box = el.parentElement?.closest(sel);
        if (!box) return [`"${(el.textContent ?? "").trim().slice(0, 50)}": no ancestor matches ${sel}`];
        const r = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        const out = Math.max(b.top - r.top, r.bottom - b.bottom, b.left - r.left, r.right - b.right);
        return out > 0.5 ? [`"${(el.textContent ?? "").trim().slice(0, 50)}": extends ${out.toFixed(1)}px outside its ${sel}`] : [];
      }),
    container,
  );
  verdict(soft)(problems, `${what} pokes out of its container`).toEqual([]);
}

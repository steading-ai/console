import { describe, expect, it } from "vitest";
import { FIT_MARGIN, fitPadding } from "./fit";

const canvas = { top: 100, bottom: 900 };

describe("fitPadding", () => {
  it("pads every side by the margin when nothing is drawn over the canvas", () => {
    const m = `${FIT_MARGIN}px`;
    expect(fitPadding(canvas, [])).toEqual({ top: m, right: m, bottom: m, left: m });
  });

  it("clears an overlay hugging the top, sized from where it ends", () => {
    // A legend 12px down, wrapped onto two lines.
    expect(fitPadding(canvas, [{ top: 112, bottom: 166 }]).top).toBe(`${66 + FIT_MARGIN}px`);
  });

  it("clears the tallest of the overlays hugging the bottom", () => {
    const minimap = { top: 795, bottom: 885 };
    const controls = { top: 800, bottom: 885 };
    const p = fitPadding(canvas, [minimap, controls]);
    expect(p.bottom).toBe(`${105 + FIT_MARGIN}px`);
    expect(p.top).toBe(`${FIT_MARGIN}px`);
  });

  it("ignores an overlay that is not laid out", () => {
    expect(fitPadding(canvas, [{ top: 0, bottom: 0 }]).top).toBe(`${FIT_MARGIN}px`);
  });

  it("rounds a fractional measurement up to whole pixels", () => {
    expect(fitPadding(canvas, [{ top: 112, bottom: 140.4 }]).top).toBe(`${41 + FIT_MARGIN}px`);
  });
});

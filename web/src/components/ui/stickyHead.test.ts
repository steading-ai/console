import { describe, expect, it } from "vitest";
import { HEAD_MARGIN, headLayout } from "./stickyHead";

const flat = { tall: false, compact: false };

describe("headLayout", () => {
  it("clamps a header that would take more than a third of the panel", () => {
    expect(headLayout(flat, { name: 150, rest: 100, hidden: 0, panel: 600 })).toEqual({ tall: true, compact: false });
    expect(headLayout(flat, { name: 100, rest: 80, hidden: 0, panel: 600 })).toEqual(flat);
  });

  it("counts what the clamp hides, so clamping doesn't undo itself", () => {
    // Clamped it shows 180px, but 70px are hidden: in full it is 250 > 200.
    expect(headLayout({ tall: true, compact: false }, { name: 100, rest: 80, hidden: 70, panel: 600 }).tall).toBe(true);
  });

  it("settles at the threshold instead of flipping every frame (the audit's measurements)", () => {
    // A third of the panel: 251.67px. Unclamped the header measured
    // 251.75px; clamped, its rebuilt full height came to 251.5px.
    const panel = 755;
    const unclamped = { name: 120, rest: 131.75, hidden: 0, panel };
    const clamped = { name: 100, rest: 116.5, hidden: 35, panel };
    const first = headLayout(flat, unclamped);
    expect(first.tall).toBe(false);
    expect(headLayout(first, unclamped)).toEqual(first);
    // Already clamped, the half-pixel shortfall doesn't unclamp it.
    expect(headLayout({ tall: true, compact: false }, clamped).tall).toBe(true);
    expect(headLayout({ tall: true, compact: false }, { ...clamped, hidden: 35 - HEAD_MARGIN - 1 }).tall).toBe(false);
  });

  it("goes compact only when even the clamped header would take more than half the panel", () => {
    const clamped = { tall: true, compact: false };
    expect(headLayout(clamped, { name: 60, rest: 200, hidden: 40, panel: 400 })).toEqual({ tall: true, compact: true });
    expect(headLayout(clamped, { name: 60, rest: 100, hidden: 40, panel: 400 })).toEqual({ tall: true, compact: false });
    // With margin either way at the half.
    expect(headLayout({ tall: true, compact: true }, { name: 60, rest: 139, hidden: 0, panel: 400 }).compact).toBe(true);
    expect(headLayout({ tall: true, compact: false }, { name: 60, rest: 141, hidden: 0, panel: 400 }).compact).toBe(false);
  });

  it("decides compact only once the clamp has rendered, never on the full height", () => {
    // Unclamped, 300px of a 400px panel; clamped it might well fit in half.
    const first = headLayout(flat, { name: 100, rest: 200, hidden: 0, panel: 400 });
    expect(first).toEqual({ tall: true, compact: false });
    // The next measurement sees the clamped height, and decides on that.
    expect(headLayout(first, { name: 60, rest: 120, hidden: 120, panel: 400 }).compact).toBe(false);
    expect(headLayout(first, { name: 60, rest: 160, hidden: 80, panel: 400 }).compact).toBe(true);
  });
});

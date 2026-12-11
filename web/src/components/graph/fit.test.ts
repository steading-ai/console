import { describe, expect, it } from "vitest";
import { FIT_MARGIN, absolutePositions, anchoredViewport, chooseAnchor, fitPadding, hitsBounds, locateCenter, readingOrder, sameViewport } from "./fit";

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

describe("keeping the user's place across a relayout", () => {
  const size = () => ({ width: 100, height: 50 });

  it("tells an untouched camera from a moved one", () => {
    expect(sameViewport({ x: 10, y: 20, zoom: 1 }, { x: 10.2, y: 19.9, zoom: 1 })).toBe(true);
    expect(sameViewport({ x: 10, y: 20, zoom: 1 }, { x: 14, y: 20, zoom: 1 })).toBe(false);
    expect(sameViewport({ x: 10, y: 20, zoom: 1 }, { x: 10, y: 20, zoom: 1.2 })).toBe(false);
  });

  it("adds up the boxes a node sits in", () => {
    const abs = absolutePositions(
      { epic: { x: 100, y: 50, width: 400, height: 300 }, inner: { x: 20, y: 40, width: 200, height: 150 }, card: { x: 5, y: 7 }, loose: { x: 1, y: 2 } },
      new Map([
        ["inner", "epic"],
        ["card", "inner"],
      ]),
    );
    expect(abs.get("card")).toEqual({ x: 125, y: 97 });
    expect(abs.get("inner")).toEqual({ x: 120, y: 90 });
    expect(abs.get("loose")).toEqual({ x: 1, y: 2 });
  });

  it("anchors on the focus when it is drawn before and after", () => {
    const before = new Map([["f", { x: 900, y: 900 }], ["near", { x: 0, y: 0 }]]);
    const after = new Map([["f", { x: 0, y: 0 }], ["near", { x: 0, y: 0 }]]);
    expect(chooseAnchor(before, after, ["f", "near"], { x: 50, y: 25 }, size, "f")).toBe("f");
  });

  it("otherwise anchors on the card nearest the middle of the view, drawn before and after", () => {
    const before = new Map([
      ["far", { x: 1000, y: 1000 }],
      ["near", { x: 0, y: 0 }],
      ["gone", { x: 10, y: 10 }],
    ]);
    const after = new Map([
      ["far", { x: 0, y: 0 }],
      ["near", { x: 500, y: 500 }],
    ]);
    // "gone" is nearest, but it isn't drawn after the relayout.
    expect(chooseAnchor(before, after, ["far", "near", "gone"], { x: 60, y: 35 }, size)).toBe("near");
    // A focus that isn't drawn after falls back to the nearest card.
    expect(chooseAnchor(before, after, ["far", "near"], { x: 60, y: 35 }, size, "gone")).toBe("near");
    expect(chooseAnchor(before, new Map(), ["far", "near"], { x: 60, y: 35 }, size)).toBeUndefined();
  });

  it("moves the camera with the anchor, so it stays put on screen", () => {
    const viewport = { x: 30, y: -40, zoom: 2 };
    const before = { x: 100, y: 100 };
    const after = { x: 160, y: 70 };
    const next = anchoredViewport(viewport, before, after);
    // Screen position = canvas position × zoom + viewport offset.
    expect(after.x * next.zoom + next.x).toBe(before.x * viewport.zoom + viewport.x);
    expect(after.y * next.zoom + next.y).toBe(before.y * viewport.zoom + viewport.y);
    expect(next.zoom).toBe(2);
  });
});

describe("readingOrder", () => {
  it("reads rows top to bottom, each left to right", () => {
    const at = new Map([
      ["c", { x: 300, y: 0 }],
      ["a", { x: 0, y: 5 }],
      ["d", { x: 0, y: 100 }],
      ["b", { x: 150, y: -10 }],
    ]);
    expect(readingOrder(at, 34)).toEqual(["a", "b", "c", "d"]);
  });

  it("starts a new row once a node is a row height below the row's first", () => {
    const at = new Map([
      ["a", { x: 100, y: 0 }],
      ["b", { x: 0, y: 30 }],
      ["c", { x: 50, y: 60 }],
    ]);
    // b is within 34 of a; c is 60 below a, so it starts the next row.
    expect(readingOrder(at, 34)).toEqual(["b", "a", "c"]);
  });

  it("is stable for nodes at the same place", () => {
    const at = new Map([
      ["y", { x: 0, y: 0 }],
      ["x", { x: 0, y: 0 }],
    ]);
    expect(readingOrder(at, 34)).toEqual(["x", "y"]);
  });
});

describe("locateCenter", () => {
  const view = { width: 800, height: 600 };

  it("centers a node that fits", () => {
    expect(locateCenter({ x: 100, y: 200 }, { width: 248, height: 68 }, view, 1, 48)).toEqual({ x: 224, y: 234 });
  });

  it("keeps the start of a node too big for the view in from its edge", () => {
    // 2000 wide at zoom 1 can't fit in 800: its left edge sits 48px in, so
    // the view's center is 400 - 48 = 352 canvas units right of it.
    expect(locateCenter({ x: 0, y: 0 }, { width: 2000, height: 100 }, view, 1, 48)).toEqual({ x: 352, y: 50 });
    // At zoom 2 the same 352 screen pixels are 176 canvas units.
    expect(locateCenter({ x: 0, y: 0 }, { width: 248, height: 1000 }, view, 2, 48)).toEqual({ x: 124, y: (300 - 48) / 2 });
  });
});

describe("hitsBounds", () => {
  // A box at (100, 50), 600 wide, holding a and b; c outside it. Inside a
  // box, positions are the box's own.
  const positions = {
    box: { x: 100, y: 50, width: 600, height: 400 },
    a: { x: 14, y: 34 },
    b: { x: 300, y: 300 },
    c: { x: 900, y: 0 },
  };
  const inBox = new Map([
    ["a", "box"],
    ["b", "box"],
  ]);
  const abs = absolutePositions(positions, inBox);
  const size = (id: string) => (id === "box" ? { width: 600, height: 400 } : { width: 248, height: 68 });

  it("stretches a hit in a box up to the box's top, over the hit's own width only", () => {
    // b sits at (400, 350), far right of the box's left edge (100).
    expect(hitsBounds(["b"], abs, size, inBox)).toEqual({ x: 400, y: 50, width: 248, height: 300 + 68 });
  });

  it("frames a hit in no box as itself", () => {
    expect(hitsBounds(["c"], abs, size, inBox)).toEqual({ x: 900, y: 0, width: 248, height: 68 });
  });

  it("spans every hit, each stretched up to its own box", () => {
    expect(hitsBounds(["a", "b", "c"], abs, size, inBox)).toEqual({ x: 114, y: 0, width: 900 + 248 - 114, height: 350 + 68 });
  });

  it("takes in only the nearest box, not the ones around it", () => {
    const nested = { outer: { x: 0, y: 0, width: 800, height: 600 }, inner: { x: 20, y: 200, width: 400, height: 300 }, d: { x: 14, y: 34 } };
    const nestedIn = new Map([
      ["inner", "outer"],
      ["d", "inner"],
    ]);
    const nestedAbs = absolutePositions(nested, nestedIn);
    const nestedSize = (id: string) => (id === "outer" ? { width: 800, height: 600 } : id === "inner" ? { width: 400, height: 300 } : { width: 248, height: 68 });
    // d at (34, 234); inner's top at 200, outer's at 0 (left out).
    expect(hitsBounds(["d"], nestedAbs, nestedSize, nestedIn)).toEqual({ x: 34, y: 200, width: 248, height: 34 + 68 });
  });

  it("skips a box that isn't drawn, for the next one out", () => {
    const partialIn = new Map([
      ["e", "hidden"],
      ["hidden", "outer"],
    ]);
    const partialAbs = new Map([
      ["outer", { x: 0, y: 0 }],
      ["e", { x: 100, y: 300 }],
    ]);
    expect(hitsBounds(["e"], partialAbs, () => ({ width: 248, height: 68 }), partialIn)).toEqual({ x: 100, y: 0, width: 248, height: 368 });
  });

  it("without the stretch, frames the hits alone", () => {
    expect(hitsBounds(["b"], abs, size, inBox, false)).toEqual({ x: 400, y: 350, width: 248, height: 68 });
  });

  it("is undefined with nothing placed", () => {
    expect(hitsBounds(["nowhere"], abs, size, inBox)).toBeUndefined();
  });
});

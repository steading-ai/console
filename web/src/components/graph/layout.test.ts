import { describe, expect, it } from "vitest";
import { routedPath } from "./layout";

describe("routedPath", () => {
  it("draws a straight route as one line", () => {
    expect(routedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }])).toBe("M0,0 L100,0");
  });

  it("rounds a bend with the given radius", () => {
    expect(routedPath([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }], 6)).toBe("M0,0 L44,0 Q50,0 50,6 L50,40");
  });

  it("keeps a short jog's corners within half of each segment", () => {
    expect(routedPath([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 10 }], 6)).toBe("M0,0 L2,0 Q4,0 4,2 L4,10");
  });

  it("draws nothing for fewer than two points", () => {
    expect(routedPath([{ x: 1, y: 1 }])).toBe("");
  });
});

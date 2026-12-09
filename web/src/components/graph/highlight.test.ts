import { describe, expect, it } from "vitest";
import { highlightsNode } from "./highlight";

describe("highlightsNode", () => {
  it("highlights the filter's hits and nothing else", () => {
    const hits = new Set(["a"]);
    expect(highlightsNode(hits, "a")).toBe(true);
    expect(highlightsNode(hits, "b")).toBe(false);
  });

  it("highlights nothing when no filter applies", () => {
    expect(highlightsNode(undefined, "a")).toBe(false);
  });
});

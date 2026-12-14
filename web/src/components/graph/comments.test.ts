import { describe, expect, it } from "vitest";
import { MAX_FOLDED_COMMENTS, firstLine, foldComment } from "./comments";

describe("foldComment", () => {
  it("puts a folded comment last, once", () => {
    expect(foldComment(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(foldComment(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
  });

  it("forgets the oldest folds past the cap", () => {
    const ids = Array.from({ length: MAX_FOLDED_COMMENTS }, (_, i) => `c${i}`);
    const next = foldComment(ids, "new");
    expect(next).toHaveLength(MAX_FOLDED_COMMENTS);
    expect(next[0]).toBe("c1");
    expect(next.at(-1)).toBe("new");
  });
});

describe("firstLine", () => {
  it("is the first line with text, without Markdown's leading marks", () => {
    expect(firstLine("\n\nFirst line.\nSecond.")).toBe("First line.");
    expect(firstLine("## A heading\nbody")).toBe("A heading");
    expect(firstLine("- a list item")).toBe("a list item");
    expect(firstLine("> quoted")).toBe("quoted");
    expect(firstLine("3. third")).toBe("third");
    expect(firstLine("")).toBe("");
  });
});

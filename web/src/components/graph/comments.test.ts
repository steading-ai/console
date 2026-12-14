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

  it("reads past Markdown as a person would see it rendered", () => {
    expect(firstLine("```ts\nconst x = 1;\n```")).toBe("const x = 1;");
    expect(firstLine("**Bold** and [a link](http://example.com)")).toBe("Bold and a link");
    expect(firstLine("![an image](http://example.com/y.png) caption")).toBe("an image caption");
    expect(firstLine("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a b");
    expect(firstLine("1) paren item")).toBe("paren item");
    expect(firstLine("> - quoted list")).toBe("quoted list");
    expect(firstLine("*emphasis* and _more_ and `code` and ~~gone~~")).toBe("emphasis and more and code and gone");
    // Underscores and stars inside words stay.
    expect(firstLine("snake_case_name and 2*3*4")).toBe("snake_case_name and 2*3*4");
  });

  it("passes over thematic breaks", () => {
    expect(firstLine("***\ntext after")).toBe("text after");
    expect(firstLine("* * *\n___\n- - -\nafter the rules")).toBe("after the rules");
    expect(firstLine("***")).toBe("");
  });

  it("reads escapes, closing heading marks, reference links, autolinks, nested parentheses and task boxes", () => {
    expect(firstLine("\\*not emphasis\\*")).toBe("*not emphasis*");
    expect(firstLine("a \\_b\\_ c")).toBe("a _b_ c");
    expect(firstLine("## Heading ##")).toBe("Heading");
    expect(firstLine("[ref text][r]")).toBe("ref text");
    expect(firstLine("see <https://a.b/c>")).toBe("see https://a.b/c");
    expect(firstLine("[link](http://a.com/(paren)) after")).toBe("link after");
    expect(firstLine("- [ ] task item")).toBe("task item");
    expect(firstLine("- [x] done item")).toBe("done item");
  });

  it("strips emphasis only in matched pairs, leaving a word's own marks", () => {
    expect(firstLine("file_name_ here")).toBe("file_name_ here");
    expect(firstLine("under_score_")).toBe("under_score_");
    expect(firstLine("a lone * star and _ underscore")).toBe("a lone * star and _ underscore");
    expect(firstLine("**bold _and italic_**")).toBe("bold and italic");
  });

  it("is empty for a body with no text", () => {
    expect(firstLine("   \t\n\n  ")).toBe("");
  });
});

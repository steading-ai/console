import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as refs from "@/domain/nodeRefs";

// Round 3 of console#141's audit, L13: the Markdown transform hands the
// finder only the end of the text before each piece of a paragraph, not
// all of it, so a long paragraph of many pieces is read once. The finder
// is wrapped to record what it was given; it still does the finding.
const given: number[] = [];
vi.mock("@/domain/nodeRefs", async (actual) => {
  const real = await actual<typeof refs>();
  return {
    ...real,
    findNodeRefs: (...args: Parameters<typeof real.findNodeRefs>) => {
      given.push(args[2]?.before?.length ?? 0);
      return real.findNodeRefs(...args);
    },
  };
});

const { Markdown } = await import("./Markdown");

describe("Markdown's node references, over a long paragraph (console#141)", () => {
  it("gives the finder at most a bounded tail of the text before each piece", () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: "*a* #7 ".repeat(2_000),
        nodeRefs: { scope: { slug: "console" }, links: () => true, render: (_r, c) => createElement("ref", null, c) },
      }),
    );
    expect(html.match(/<ref>/g)).toHaveLength(2_000);
    expect(given.length).toBeGreaterThanOrEqual(2_000);
    expect(Math.max(...given)).toBeLessThanOrEqual(2 * refs.BEFORE_REACH);
  });
});

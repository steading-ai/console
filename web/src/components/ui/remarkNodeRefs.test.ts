import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, type MarkdownNodeRefs } from "./Markdown";

// Markdown with node references (console#141), rendered to HTML: no DOM
// needed. A reference's link renders as <ref to="slug#7">text</ref>, so
// the HTML shows exactly which text linked and where to.
const nodeRefs: MarkdownNodeRefs = {
  scope: { slug: "console", projects: new Set(["console", "musaic"]) },
  // Node 404 isn't in the graph: it stays text.
  links: (m) => !(m.slug === "console" && m.number === 404),
  render: (ref, children: ReactNode) => createElement("ref", { to: `${ref.slug}#${ref.number}` }, children),
};
// The HTML inside the prose wrapper, without the classes Markdown styles
// its elements with.
const html = (text: string, refs: MarkdownNodeRefs | null = nodeRefs) =>
  renderToStaticMarkup(createElement(Markdown, { text, nodeRefs: refs ?? undefined }))
    .replace(/^<div class="prose-run">/, "")
    .replace(/<\/div>$/, "")
    .replace(/<(pre|table|th|td) class="[^"]*"/g, "<$1");

describe("Markdown's node references (console#141)", () => {
  it("links references in prose, keeping their text as written", () => {
    expect(html("Blocked by #7 and console#8; see musaic#2.")).toBe(
      '<p>Blocked by <ref to="console#7">#7</ref> and <ref to="console#8">console#8</ref>; see <ref to="musaic#2">musaic#2</ref>.</p>',
    );
  });

  it("links them inside formatting, lists, headings and tables", () => {
    expect(html("**#7** and _console#8_")).toBe('<p><strong><ref to="console#7">#7</ref></strong> and <em><ref to="console#8">console#8</ref></em></p>');
    expect(html("- one #1\n- two #2")).toBe('<ul>\n<li>one <ref to="console#1">#1</ref></li>\n<li>two <ref to="console#2">#2</ref></li>\n</ul>');
    expect(html("## After #3")).toBe('<h2>After <ref to="console#3">#3</ref></h2>');
    expect(html("| a |\n|---|\n| #4 |")).toContain('<td><ref to="console#4">#4</ref></td>');
  });

  it("leaves fenced and indented code blocks alone", () => {
    expect(html("```\nskift show #7\n```")).toBe("<pre><code>skift show #7\n</code></pre>");
    expect(html("para\n\n    skift show console#7\n")).toBe("<p>para</p>\n<pre><code>skift show console#7\n</code></pre>");
  });

  it("links an inline code span only when it is one reference and nothing else", () => {
    expect(html("see `console#20`")).toBe('<p>see <ref to="console#20"><code>console#20</code></ref></p>');
    expect(html("see `#20`.")).toBe('<p>see <ref to="console#20"><code>#20</code></ref>.</p>');
    expect(html("run `skift show console#120`")).toBe("<p>run <code>skift show console#120</code></p>");
  });

  it("leaves an existing link's text and href alone", () => {
    expect(html("[see #7](https://example.com/x)")).toBe('<p><a href="https://example.com/x" target="_blank" rel="noreferrer" class="text-accent hover:underline">see #7</a></p>');
    // An autolinked URL whose path ends in a reference is the URL's.
    expect(html("https://example.com/console#7")).toBe('<p><a href="https://example.com/console#7" target="_blank" rel="noreferrer" class="text-accent hover:underline">https://example.com/console#7</a></p>');
  });

  it("leaves a reference the caller won't link, and a foreign one, as text", () => {
    expect(html("gone: #404")).toBe("<p>gone: #404</p>");
    expect(html("merged as steading-ai/console#116")).toBe("<p>merged as steading-ai/console#116</p>");
  });

  it("reads a pull request's number across the formatting that splits it", () => {
    expect(html("**PR** #117")).toBe("<p><strong>PR</strong> #117</p>");
    expect(html("PR `#117`")).toBe("<p>PR <code>#117</code></p>");
    expect(html("Merged as PR #117, fixing #118.")).toBe('<p>Merged as PR #117, fixing <ref to="console#118">#118</ref>.</p>');
    // A new paragraph starts afresh.
    expect(html("a PR\n\n#7")).toBe('<p>a PR</p>\n<p><ref to="console#7">#7</ref></p>');
  });

  it("leaves a reference whose # is escaped, or a character reference, as text", () => {
    expect(html("\\#7 is literal")).toBe("<p>#7 is literal</p>");
    expect(html("&#35;7 and &#x23;8 and &num;9")).toBe("<p>#7 and #8 and #9</p>");
    // An escape or reference elsewhere in the text doesn't stop one that isn't.
    expect(html("\\* then #7, &amp; #8, &#128512; #9")).toBe(
      '<p>* then <ref to="console#7">#7</ref>, &amp; <ref to="console#8">#8</ref>, 😀 <ref to="console#9">#9</ref></p>',
    );
    expect(html("\\#7 but #8")).toBe('<p>#7 but <ref to="console#8">#8</ref></p>');
  });

  // console#141's audit, M2: the source and the value still line up past
  // what the value drops or decodes.
  describe("an escape stays text wherever it falls in its text", () => {
    for (const [name, text] of [
      ["on a list item's continuation line", "- item\n  cont \\#1"],
      ["on a blockquote's continuation line", "> quote\n> line \\#1"],
      ["on a nested blockquote's", "> > quote\n> > line \\#1"],
      ["after a line's trailing space", "a \nb \\#7"],
      ["after &amp;", "&amp; then \\#1"],
      ["after &#38;", "&#38; then \\#1"],
      ["after a named reference of two units", "&Afr;&#35;7"],
      ["after a named reference of two characters", "&fjlig; \\#7"],
      ["after an out-of-range numeric reference", "&#1114112; \\#7"],
      ["after a literal &", "a & b \\#7"],
      ["after an & that names nothing", "&foo; \\#7"],
    ] as const)
      it(name, () => expect(html(text)).not.toContain("<ref"));

    it("and what isn't escaped there still links", () => {
      expect(html("- item\n  cont #1")).toContain('<ref to="console#1">#1</ref>');
      expect(html("> quote\n> line #1")).toContain('<ref to="console#1">#1</ref>');
      expect(html("&amp; then #1")).toContain('<ref to="console#1">#1</ref>');
      expect(html("&fjlig; \\#7 #8")).toContain('<ref to="console#8">#8</ref>');
    });

    it("after a line's trailing space before CRLF", () => expect(html("a \r\nb \\#7")).not.toContain("<ref"));
    // Round 4, L15: a bare CR ends a line as LF does.
    it("on a continuation line after a bare CR", () => {
      expect(html("- item\r  cont \\#1")).not.toContain("<ref");
      expect(html("> q\r> line \\#1")).not.toContain("<ref");
    });

    // Round 3, M3 and L12: the walk is one pass, whatever the text holds.
    it("over thousands of character references, without running out of stack", () => {
      expect(html(`${"&amp; ".repeat(10_000)}\\#7`)).not.toContain("<ref");
      expect(html(`${"&lt;b&gt; ".repeat(5_000)}#7`)).toContain('<ref to="console#7">#7</ref>');
    });

    it("over a long run of named references, quickly, lined up or not", () => {
      for (const text of [`${"&fjlig;".repeat(2_000)}\\#7`, `${"&nbsp;".repeat(2_000)}\\#7 a \r\nb`, `${"&copy;".repeat(2_000)}#7 x\r\n y`]) {
        const t0 = performance.now();
        html(text);
        // Milliseconds now, minutes before (round 4, N6: room for a busy
        // runner).
        expect(performance.now() - t0, text.slice(0, 12)).toBeLessThan(2_000);
      }
    });

    it("and an escaped reference opens no join for the next (L9)", () => {
      expect(html("\\#7-#9")).not.toContain("<ref");
    });
  });

  // console#141's audit, L11: each piece of a long paragraph is given only
  // the end of the text before it, and the rules that read it still hold.
  it("reads a long paragraph of many pieces the same way, cut to what each needs", () => {
    const filler = "*a* b ".repeat(200);
    expect(html(`${filler}**PR** #117 fixes #7`)).toContain('<strong>PR</strong> #117 fixes <ref to="console#7">#7</ref>');
    expect(html(`${filler}*PRs* #1, ${"#2, ".repeat(80)}#3`)).not.toContain("<ref");
    expect(html(`${filler}*SUPR* #10, ${"#100, ".repeat(40)}#7`).match(/<ref /g)).toHaveLength(42);
  });

  it("renders as before without nodeRefs", () => {
    expect(html("Blocked by #7, see `console#20`", null)).toBe("<p>Blocked by #7, see <code>console#20</code></p>");
  });
});

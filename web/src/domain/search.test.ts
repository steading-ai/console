import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { CommentSchema, NodeSchema, Status } from "@/gen/skift/v1/skift_pb";
import { findRanges, namesNode, searchTerms, snippet, SNIPPET_LENGTH, textMatches, type TextRange } from "./search";

const node = (number: number, title: string, body = "") =>
  create(NodeSchema, { id: `n${number}`, number: BigInt(number), reference: `console#${number}`, status: Status.OPEN, title, body });
const comment = (id: string, body: string) => create(CommentSchema, { id, body });

// The text a range covers, so assertions read as the words they mark.
const covered = (text: string, ranges: TextRange[]) => ranges.map(([s, e]) => text.slice(s, e));

const popover = node(7, "Fix the Popover flicker", "The hover card closes when the graph polls.");
const noBody = { body: false };

describe("terms", () => {
  it("splits on whitespace and keeps each term once, whatever its case", () => {
    expect(searchTerms("  pop  Over\tpop POP ")).toEqual(["pop", "Over"]);
    expect(searchTerms("   ")).toEqual([]);
  });
});

describe("matching", () => {
  it("is case-insensitive", () => {
    expect(textMatches(popover, "popover", noBody).hit).toBe(true);
    expect(textMatches(popover, "POPOVER", noBody).hit).toBe(true);
    expect(textMatches(popover, "fIx", noBody).hit).toBe(true);
  });

  it("requires every word, each found anywhere in the searched fields", () => {
    expect(textMatches(popover, "flicker popover", noBody).hit).toBe(true);
    expect(textMatches(popover, "popover layout", noBody).hit).toBe(false);
    // One word in the title, the other in the body.
    expect(textMatches(popover, "popover polls", { body: true }).hit).toBe(true);
  });

  it("ignores the body while its toggle is off", () => {
    expect(textMatches(popover, "polls", noBody)).toEqual({ hit: false, reference: false, fields: [] });
    expect(textMatches(popover, "polls", { body: true }).hit).toBe(true);
  });

  it("searches comments only when they are given", () => {
    const cs = [comment("c1", "Seen on Safari too.")];
    expect(textMatches(popover, "safari", noBody).hit).toBe(false);
    expect(textMatches(popover, "safari", { body: false, comments: cs }).hit).toBe(true);
  });

  it("searches a result only when it is given, and returns it with a snippet (console#123)", () => {
    const result = "Merged in PR 42; the quince fix lives in HoverCard.tsx.";
    expect(textMatches(popover, "quince", noBody).hit).toBe(false);
    expect(textMatches(popover, "quince", { body: true, result: undefined }).hit).toBe(false);
    const m = textMatches(popover, "quince", { body: false, result });
    expect(m.hit).toBe(true);
    expect(m.fields).toHaveLength(1);
    const [f] = m.fields;
    if (f.field !== "result") throw new Error(`expected a result match, got ${f.field}`);
    expect(covered(result, f.ranges)).toEqual(["quince"]);
    expect(covered(f.snippet.text, f.snippet.ranges)).toEqual(["quince"]);
  });

  it("lists a result after the body and before comments", () => {
    const m = textMatches(popover, "the", { body: true, result: "the fix", comments: [comment("c1", "the same again")] });
    expect(m.fields.map((f) => f.field)).toEqual(["title", "body", "result", "comment"]);
  });

  it("treats an empty query as a hit with nothing marked", () => {
    expect(textMatches(popover, " ", noBody)).toEqual({ hit: true, reference: false, fields: [] });
  });

  it("matches regex characters literally", () => {
    const n = node(3, "Handle a+b (and c?)");
    expect(textMatches(n, "a+b", noBody).hit).toBe(true);
    expect(textMatches(n, "(and", noBody).hit).toBe(true);
    expect(textMatches(n, ".*", noBody).hit).toBe(false);
  });
});

describe("the node's reference", () => {
  const twelve = node(12, "Search/filter mode");

  it("is matched by #12, 12 and console#12", () => {
    for (const q of ["#12", "12", "console#12", "CONSOLE#12", "steading-ai/console#12"]) {
      expect(textMatches(twelve, q, noBody), q).toMatchObject({ hit: true, reference: true });
    }
  });

  it("is not matched by part of the number, another number, another project, a leading zero or a deeper path", () => {
    for (const q of ["1", "#1", "120", "musaic#12", "#12a", "#012", "012", "console#012", "a/b/console#12", "/console#12"]) {
      expect(namesNode(twelve, q), q).toBe(false);
      expect(textMatches(twelve, q, noBody).hit, q).toBe(false);
    }
  });

  it("combines with words: every term still has to be found", () => {
    expect(textMatches(twelve, "#12 filter", noBody).hit).toBe(true);
    expect(textMatches(twelve, "#12 popover", noBody)).toMatchObject({ hit: false, reference: true });
  });

  it("does not stop a number from matching as text", () => {
    const n = node(40, "Bump to protobuf 12");
    expect(textMatches(n, "12", noBody)).toMatchObject({ hit: true, reference: false });
    // A bare number is text like any other, digits after it or not.
    expect(textMatches(node(41, "Bump to protobuf 120"), "12", noBody).hit).toBe(true);
  });

  it("as text, finds a reference-shaped term only where no digit follows", () => {
    const n = node(50, "Follow-up to #123 and console#120, see #12.");
    // "#12" names node 12 nowhere here and matches "#12." in the text, but not
    // the "#12" inside "#123"; "console#12" isn't in "console#120" at all.
    expect(covered(n.title, textMatches(n, "#12", noBody).fields[0].ranges)).toEqual(["#12"]);
    expect(textMatches(n, "console#12", noBody).hit).toBe(false);
    expect(textMatches(n, "#1", noBody).hit).toBe(false);
    expect(textMatches(n, "#123", noBody).hit).toBe(true);
    // Any run of non-space before the "#" makes it one, and a digit in any
    // script counts as a longer number.
    expect(textMatches(node(51, "see ##123"), "##12", noBody).hit).toBe(false);
    expect(textMatches(node(52, "see ##12"), "##12", noBody).hit).toBe(true);
    expect(textMatches(node(53, "see #12٣ and #1２"), "#12", noBody).hit).toBe(false);
    expect(textMatches(node(53, "see #12٣ and #1２"), "#1", noBody).hit).toBe(false);
  });
});

describe("ranges", () => {
  it("marks every occurrence of every term in the title, merged where they overlap", () => {
    const n = node(1, "Pop the popover, pop!");
    const [title] = textMatches(n, "pop popover", noBody).fields;
    expect(title.field).toBe("title");
    expect(covered(n.title, title.ranges)).toEqual(["Pop", "popover", "pop"]);
  });

  it("are offsets into the original text even where lowercasing changes its length", () => {
    // "İ".toLowerCase() is two code units; offsets taken from a lowercased
    // copy would land one character late.
    const text = "İstanbul popover";
    expect(covered(text, findRanges(text, ["popover"]))).toEqual(["popover"]);
  });

  it("are given, with a snippet, for a match in a comment", () => {
    const words = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor";
    const body = `${words}\nThe flicker is in HoverCard.\n${words} flicker again ${words}`;
    const n = node(5, "Popover");
    const m = textMatches(n, "flicker", { body: false, comments: [comment("c0", "unrelated"), comment("c9", body)] });
    expect(m.hit).toBe(true);
    expect(m.fields).toHaveLength(1);
    const [f] = m.fields;
    if (f.field !== "comment") throw new Error(`expected a comment match, got ${f.field}`);
    expect(f.commentId).toBe("c9");
    expect(covered(body, f.ranges)).toEqual(["flicker", "flicker"]);
    expect(f.ranges[0][0]).toBe(body.indexOf("flicker"));

    // About 80 characters around the first match, cut at both ends, the
    // newline read as a space, and the first match's range inside it.
    const s = f.snippet;
    expect(s.text.startsWith("…")).toBe(true);
    expect(s.text.endsWith("…")).toBe(true);
    expect(s.text).toContain("tempor The flicker is in HoverCard. Lorem");
    expect(s.text.length).toBeGreaterThanOrEqual(SNIPPET_LENGTH);
    expect(s.text.length).toBeLessThanOrEqual(SNIPPET_LENGTH + 15);
    expect(covered(s.text, s.ranges)).toEqual(["flicker"]);
  });

  it("are given, with a snippet, for a match in the body", () => {
    const [, body] = textMatches(popover, "the", { body: true }).fields;
    expect(body.field).toBe("body");
    if (body.field !== "body") return;
    expect(covered(popover.body, body.ranges)).toEqual(["The", "the"]);
    // The whole body fits: no ellipsis, and every range carried over.
    expect(body.snippet).toEqual({ text: popover.body, ranges: body.ranges });
  });
});

describe("snippet", () => {
  it("keeps a match longer than the window whole", () => {
    const long = "x".repeat(120);
    const text = `before ${long} after`;
    const s = snippet(text, findRanges(text, [long]));
    expect(covered(s.text, s.ranges)).toEqual([long]);
  });

  it("starts at the beginning when the match is near it", () => {
    const text = `flicker ${"word ".repeat(40)}`;
    const s = snippet(text, findRanges(text, ["flicker"]));
    expect(s.text.startsWith("flicker")).toBe(true);
    expect(s.ranges).toEqual([[0, 7]]);
  });

  it("never cuts a character in two", () => {
    // Emoji are two UTF-16 code units each; a window edge can fall between.
    const emoji = "😀".repeat(60);
    for (const text of [`${emoji} flicker ${emoji}`, `${emoji}flicker${emoji}`, `x${emoji}flicker${emoji}`]) {
      const s = snippet(text, findRanges(text, ["flicker"]));
      expect(s.text, text).not.toMatch(/^…?[\uDC00-\uDFFF]|[\uD800-\uDBFF]…?$/);
      expect(covered(s.text, s.ranges)).toEqual(["flicker"]);
    }
    expect(snippet(`x${emoji}`, []).text).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it("clips a range cut by the window's end", () => {
    const text = `${"a".repeat(10)}flicker${"b".repeat(60)}popover${"c".repeat(40)}`;
    const s = snippet(text, findRanges(text, ["flicker", "popover"]));
    expect(s.ranges.length).toBe(2);
    expect(covered(s.text, s.ranges)[0]).toBe("flicker");
    expect("popover".startsWith(covered(s.text, s.ranges)[1])).toBe(true);
  });
});

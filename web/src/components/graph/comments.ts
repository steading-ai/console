// Pure helpers for the Comments tab's folds (console#113), kept apart from
// the component so they test without rendering.

// How many folded comments a device remembers.
export const MAX_FOLDED_COMMENTS = 200;

// Folding a comment puts it last; past the cap, the oldest folds are
// forgotten (those comments simply show unfolded again).
export function foldComment(ids: string[], id: string): string[] {
  const rest = ids.filter((x) => x !== id);
  return [...rest, id].slice(-MAX_FOLDED_COMMENTS);
}

// A comment's first line of text, for its folded preview: read as a person
// would see it rendered, not as Markdown. Passed over: blank lines, code
// fences, thematic breaks (---, ***, ___) and a table's separator row.
// Dropped: leading heading, list, task-box and quote marks (nested ones
// too) and a heading's closing #s; emphasis, strike and code marks, in
// matched pairs only, so a word's own _ or * stays. Images, links (inline,
// with nested parentheses, and by reference) and autolinks show their
// text; a table row's cells are spaced; backslash escapes show the
// character. "" for a body with no text. Only a line's first 500
// characters are read.
const leading = /^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/;
const skip = [
  /^\s*$/,
  /^\s*(`{3,}|~{3,})/,
  /^\s*([-*_])(\s*\1){2,}\s*$/,
  /^\s*([-*+]|#{1,6})\s*$/,
  /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/,
];
// Escaped characters are set aside while marks are stripped, then put back.
const ESC = "";
export function firstLine(body: string): string {
  for (const whole of body.split("\n")) {
    // One line shows; a long one's tail can't, and needn't be read.
    const raw = whole.slice(0, 500);
    if (skip.some((r) => r.test(raw))) continue;
    const escaped: string[] = [];
    // CommonMark's escapable characters: all ASCII punctuation.
    let line = raw.replace(/\\([!-/:-@[-`{-~])/g, (_, ch: string) => `${ESC}${escaped.push(ch) - 1}${ESC}`);
    let heading = false;
    while (leading.test(line)) {
      heading ||= /^\s*#/.test(line);
      line = line.replace(leading, "");
    }
    if (heading) line = line.replace(/\s+#+\s*$/, "");
    line = line.replace(/^\[[ xX]\]\s+/, "");
    if (/^\s*\|/.test(line)) line = line.split("|").map((c) => c.trim()).filter(Boolean).join(" ");
    const target = String.raw`\((?:[^()]|\([^()]*\))*\)`;
    line = line
      .replace(new RegExp(String.raw`!\[([^\]]*)\]` + target, "g"), "$1")
      .replace(new RegExp(String.raw`\[([^\]]*)\]` + target, "g"), "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/~~(\S(?:.*?\S)??)~~/g, "$1")
      .replace(/\*\*(\S(?:.*?\S)??)\*\*/g, "$1")
      .replace(/(^|[^\w])__(\S(?:.*?\S)??)__(?!\w)/g, "$1$2")
      .replace(/(^|[^\w*])\*(\S(?:.*?\S)??)\*(?![\w*])/g, "$1$2")
      .replace(/(^|[^\w])_(\S(?:.*?\S)??)_(?!\w)/g, "$1$2")
      .replace(new RegExp(`${ESC}(\\d+)${ESC}`, "g"), (m: string, i: string) => escaped[Number(i)] ?? m)
      .trim();
    if (line !== "") return line;
  }
  return "";
}

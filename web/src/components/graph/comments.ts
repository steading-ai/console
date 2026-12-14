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
// would see it rendered, not as Markdown. Blank lines, code fences and a
// table's separator row are passed over; the leading heading, list and
// quote marks (nested ones too) dropped; images and links show their text;
// emphasis, strike and code marks go; a table row's cells are spaced. ""
// for a body with no text.
const leading = /^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/;
export function firstLine(body: string): string {
  for (const raw of body.split("\n")) {
    if (raw.trim() === "" || /^\s*(`{3,}|~{3,})/.test(raw) || /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(raw)) continue;
    let line = raw;
    while (leading.test(line)) line = line.replace(leading, "");
    if (/^\s*\|/.test(line)) line = line.split("|").map((c) => c.trim()).filter(Boolean).join(" ");
    line = line
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/(^|[^\w*])[*_](?=\S)/g, "$1")
      .replace(/(\S)[*_](?=[^\w*]|$)/g, "$1")
      .trim();
    if (line !== "") return line;
  }
  return "";
}

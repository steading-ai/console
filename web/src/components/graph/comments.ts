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

// A comment's first line of text, for its folded preview: Markdown's
// leading heading, list and quote marks dropped.
export function firstLine(body: string): string {
  const line = body.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/, "").trim();
}

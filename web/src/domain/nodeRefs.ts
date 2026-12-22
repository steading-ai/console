// Node references in a node's text (console#141): "#7" for a node in the
// project the text belongs to, "slug#7" for one in another project of the
// organization, and "org/slug#7" fully qualified. The grammar is skift's
// (skift.v1's references); this finds them in prose so the side panel can
// link each to the node it names.

// One reference found in a string: where it is (end exclusive), and what
// it names: slug is the project's, the scope's for a bare "#7".
export interface NodeRefMatch {
  start: number;
  end: number;
  slug: string;
  number: number;
}

// What a reference may name. A bare "#7" names a node in `slug`. A
// "slug#7" names one only in a project the console lists (`projects`), so
// "abc#7" or "step#2" is text unless a project is called that. An
// "org/slug#7" names one only in the console's own organization, `org`
// (the org's id, which is all a skift read carries), so a GitHub
// "steading-ai/console#116" is text.
export interface RefScope {
  slug: string;
  org?: string;
  projects?: ReadonlySet<string>;
}

// A reference token: an optional org and slug, then "#" and a number. The
// org is the ULID skift reads as an organization, or a name: any run of
// letters, digits and hyphens. A slug is skift's: lowercase letters,
// digits and hyphens.
const BODY = String.raw`(?:([A-Za-z0-9][A-Za-z0-9-]*)\/)?(?:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?))?#([0-9]+)`;
// A token starts only where nothing glues it to what comes before: not
// after a character that would make it part of a longer word, path, URL or
// entity ("abc#7" read as one word, "x/y#7", "&#39;", "a.b#7", "_#7"). The
// boundary is in the pattern itself, so a long word is tried once, from
// its start, rather than from every letter in it (console#141's audit, M1).
const TOKEN = new RegExp(String.raw`(?<![A-Za-z0-9_\-/.&#@:=?])` + BODY, "g");
// The one exception: a "-" or "/" right after a reference found, so
// "#7-#9", "#7/#8" and "console#7/console#8" name both. Tried, sticky,
// just past the joining character, and only there: after a "#7" that
// named nothing ("steading-ai/console#116-#117", "x/y#7/#8") the next
// number stays glued.
const JOINED = new RegExp(BODY, "y");
const JOINS = new Set(["-", "/"]);

// What may not come right after its number: more of a word ("#7a", "#7_"),
// or a decimal ("#1.5"). Sticky: tested at the token's end.
const GLUED_AFTER = /[A-Za-z0-9_]|\.[0-9]/y;

// A pull request's number is not a node's: a bare "#n" right after "PR"
// or "pull request", with or without a colon ("PR: #117"), or any number
// of a list right after them ("PRs #115, #116 and #117"), stays text.
// A list continues with commas, "and", "or", "&", "/" or a dash between
// numbers ("PRs #115–#116").
const SEPARATOR = String.raw`(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|[&/\-–—]\s*)`;
const PR_WORD = String.raw`(?:prs?|pull\s+requests?)\s*:?\s*(?:#[0-9]+\s*${SEPARATOR})*$`;
// Matched against the text before the "#", at most PR_REACH of it. A
// window that starts at the text's start may begin with the PR word; one
// cut from further in needs a character before the word that ends the one
// before it, so "SUPR" cut to "PR" is no PR.
const PR_AT_START = new RegExp(String.raw`(?:^|[^A-Za-z0-9_])` + PR_WORD, "i");
const PR_WITHIN = new RegExp(String.raw`[^A-Za-z0-9_]` + PR_WORD, "i");
// Between one PR's number and the next of its list, however long the list
// runs: a PR word further back than the window still holds.
const PR_NEXT = new RegExp(String.raw`^\s*${SEPARATOR}$`, "i");
// How far back the PR rule looks for its word: a PR word and a list of
// numbers fit well inside, and a long text isn't searched again for every
// reference in it.
const PR_REACH = 200;

// How much of the text before a string findNodeRefs reads: a caller
// feeding a long paragraph in pieces passes only this much of what came
// before each (console#141's audit, L11).
export const BEFORE_REACH = PR_REACH + 2;

export interface FindOptions {
  // The text that precedes `text` where it is read (the rest of a Markdown
  // paragraph, split by its formatting): it decides whether the first
  // reference is glued to a word, or follows "PR", and is never searched
  // itself. Its last BEFORE_REACH characters are all that count.
  before?: string;
  // Whether the caller takes a reference found (a number its graph holds,
  // a "#" not written as an escape). Only one taken lets a "-" or "/"
  // after it join the next ("#7-#9").
  accept?: (m: NodeRefMatch) => boolean;
}

// findNodeRefs lists the references in `text` that `scope` lets name a
// node and the caller accepts, in order.
export function findNodeRefs(text: string, scope: RefScope, { before = "", accept }: FindOptions = {}): NodeRefMatch[] {
  const out: NodeRefMatch[] = [];
  // Cut to what's read. A cut before is BEFORE_REACH long, so no reference
  // in text starts within PR_REACH of its start: only an uncut one can put
  // the window at the start of the text.
  const kept = before.slice(-BEFORE_REACH);
  const whole = kept + text;
  const offset = kept.length;
  let at = offset;
  // Where a token joined to the last one taken may start.
  let join = -1;
  // The end of the last bare number the PR rule kept as a PR's.
  let prEnd = -1;
  for (;;) {
    let m: RegExpExecArray | null = null;
    if (join >= 0) {
      JOINED.lastIndex = join;
      m = JOINED.exec(whole);
      join = -1;
    }
    if (!m) {
      TOKEN.lastIndex = at;
      m = TOKEN.exec(whole);
    }
    if (!m) break;
    const [token, org, slug, digits] = m;
    const start = m.index;
    const end = start + token.length;
    at = end;
    GLUED_AFTER.lastIndex = end;
    if (GLUED_AFTER.test(whole)) continue;
    const number = Number(digits);
    if (!Number.isSafeInteger(number) || number < 1) continue;
    // An org is compared exactly, as skift compares it. And whichever
    // form names a project, it must be one the console lists.
    if (org !== undefined && (!slug || org !== scope.org)) continue;
    if (slug !== undefined && slug !== scope.slug && !scope.projects?.has(slug)) continue;
    if (slug === undefined) {
      const from = Math.max(0, start - PR_REACH);
      const window = whole.slice(from, start);
      const pr =
        (prEnd >= 0 && PR_NEXT.test(whole.slice(prEnd, start))) ||
        (from === 0 ? PR_AT_START : PR_WITHIN).test(from === 0 ? window : whole.slice(from - 1, start));
      if (pr) {
        prEnd = end;
        continue;
      }
    }
    const found = { start: start - offset, end: end - offset, slug: slug ?? scope.slug, number };
    if (accept && !accept(found)) continue;
    out.push(found);
    if (JOINS.has(whole[end])) join = end + 1;
  }
  return out;
}

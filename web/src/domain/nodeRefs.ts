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
// It starts only where nothing glues it to what comes before: not after a
// character that would make it part of a longer word, path, URL or entity
// ("abc#7" read as one word, "x/y#7", "&#39;", "a.b#7", "_#7"). The one
// exception is a "-" or "/" right after another reference: "#7-#9",
// "#7/#8" and "console#7/console#8" name both. The boundary is in the
// pattern itself, so a long word is tried once, from its start, rather
// than from every letter in it (console#141's audit, M1).
const TOKEN =
  /(?:(?<![A-Za-z0-9_\-/.&#@:=?])|(?<=#[0-9]+[-/]))(?:([A-Za-z0-9][A-Za-z0-9-]*)\/)?(?:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?))?#([0-9]+)/g;

// What may not come right after its number: more of a word ("#7a", "#7_"),
// or a decimal ("#1.5"). Sticky: tested at the token's end.
const GLUED_AFTER = /[A-Za-z0-9_]|\.[0-9]/y;

// A pull request's number is not a node's: a bare "#n" right after "PR"
// or "pull request", with or without a colon ("PR: #117"), or any number
// of a list right after them ("PRs #115, #116 and #117"), stays text.
// Matched against the text before the "#". A list continues with commas,
// "and", "or", "&", "/" or a dash between numbers ("PRs #115–#116").
const PR_BEFORE = /(?:^|[^A-Za-z0-9_])(?:prs?|pull\s+requests?)\s*:?\s*(?:#[0-9]+\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|[&/\-–—]\s*))*$/i;
// How far back PR_BEFORE looks: a PR word and a list of numbers fit well
// inside, and a long text isn't searched again for every reference in it.
const PR_REACH = 200;

// findNodeRefs lists the references in `text` that `scope` lets name a
// node, in order. `before` is the text that precedes `text` where it is
// read (the rest of a Markdown paragraph, split by its formatting): it
// decides whether the first reference is glued to a word, or follows "PR",
// and is never searched itself.
export function findNodeRefs(text: string, scope: RefScope, before = ""): NodeRefMatch[] {
  const out: NodeRefMatch[] = [];
  const whole = before + text;
  const offset = before.length;
  TOKEN.lastIndex = offset;
  for (let m = TOKEN.exec(whole); m; m = TOKEN.exec(whole)) {
    const [token, org, slug, digits] = m;
    const start = m.index;
    const end = start + token.length;
    // "abc#7" when abc isn't a slug the scope lists is skipped whole
    // below: TOKEN's boundary keeps "#7" from being retried on its own.
    GLUED_AFTER.lastIndex = end;
    if (GLUED_AFTER.test(whole)) continue;
    const number = Number(digits);
    if (!Number.isSafeInteger(number) || number < 1) continue;
    // An org is compared exactly, as skift compares it. And whichever
    // form names a project, it must be one the console lists.
    if (org !== undefined && (!slug || org !== scope.org)) continue;
    if (slug !== undefined && slug !== scope.slug && !scope.projects?.has(slug)) continue;
    if (slug === undefined && PR_BEFORE.test(whole.slice(Math.max(0, start - PR_REACH), start))) continue;
    out.push({ start: start - offset, end: end - offset, slug: slug ?? scope.slug, number });
  }
  return out;
}

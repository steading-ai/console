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
const TOKEN = /(?:([A-Za-z0-9][A-Za-z0-9-]*)\/)?(?:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?))?#([0-9]+)/g;

// What may come right before a reference: anything but a character that
// would make it part of a longer word, path, URL or entity ("abc#7" read
// as one word, "x/y#7", "&#39;", "a.b#7", "_#7").
const GLUED_BEFORE = /[A-Za-z0-9_\-/.&#@:=?]/;
// What may not come right after its number: more of a word ("#7a", "#7_"),
// or a decimal ("#1.5").
const GLUED_AFTER = /^(?:[A-Za-z0-9_]|\.[0-9])/;

// A pull request's number is not a node's: a bare "#n" right after "PR"
// or "pull request", or any number of a list right after them ("PRs #115,
// #116 and #117"), stays text. Matched against the text before the "#".
// A list continues with commas, "and", "or", "&" or "/" between numbers.
const PR_BEFORE = /(?:^|[^A-Za-z0-9_])(?:prs?|pull\s+requests?)\s*(?:#[0-9]+\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|&\s*|\/\s*))*$/i;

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
    // A token starting inside a glued word is no reference: "abc#7" when
    // abc isn't a slug the scope lists still starts at "a", so "#7" must
    // not be retried on its own (it is glued to "c").
    if (start > 0 && GLUED_BEFORE.test(whole[start - 1])) continue;
    if (GLUED_AFTER.test(whole.slice(end))) continue;
    const number = Number(digits);
    if (!Number.isSafeInteger(number) || number < 1) continue;
    if (org !== undefined) {
      if (!slug || !scope.org || org.toLowerCase() !== scope.org.toLowerCase()) continue;
    } else if (slug !== undefined) {
      if (slug !== scope.slug && !scope.projects?.has(slug)) continue;
    } else if (PR_BEFORE.test(whole.slice(0, start))) continue;
    out.push({ start: start - offset, end: end - offset, slug: slug ?? scope.slug, number });
  }
  return out;
}

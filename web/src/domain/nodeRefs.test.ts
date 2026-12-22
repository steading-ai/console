import { describe, expect, it } from "vitest";
import { BEFORE_REACH, findNodeRefs, type RefScope } from "./nodeRefs";
import { workload } from "./testdata/workload";

const ORG = "01M7VXCDNGERFKGPREJXPT78DQ";
const scope: RefScope = { slug: "console", org: ORG, projects: new Set(["console", "musaic"]) };

// What findNodeRefs found, as the text it covers and the node it names.
const refs = (text: string, s = scope, before = "") =>
  findNodeRefs(text, s, { before }).map((m) => ({ text: text.slice(m.start, m.end), names: `${m.slug}#${m.number}` }));
const none = (text: string) => expect(refs(text), text).toEqual([]);

describe("findNodeRefs (console#141)", () => {
  it("finds a bare #7 in the scope's project, and slug#7 in a listed one", () => {
    expect(refs("blocked by #7")).toEqual([{ text: "#7", names: "console#7" }]);
    expect(refs("see console#7")).toEqual([{ text: "console#7", names: "console#7" }]);
    expect(refs("musaic#12 and #3")).toEqual([
      { text: "musaic#12", names: "musaic#12" },
      { text: "#3", names: "console#3" },
    ]);
    expect(refs("#7")).toEqual([{ text: "#7", names: "console#7" }]);
  });

  it("finds org/slug#7 only in the console's own organization", () => {
    expect(refs(`${ORG}/console#7`)).toEqual([{ text: `${ORG}/console#7`, names: "console#7" }]);
    expect(refs(`${ORG}/musaic#2`)).toEqual([{ text: `${ORG}/musaic#2`, names: "musaic#2" }]);
    // Compared exactly, as skift compares it: a lowercased id names no org.
    none(`${ORG.toLowerCase()}/console#7`);
    // And the project must be one the console lists, as for slug#7.
    none(`${ORG}/nope#7`);
    // A GitHub pull request, not a node, and not console#116 either.
    none("steading-ai/console#116");
    none("merged as steading-ai/console#116.");
    none(`${ORG}/#7`);
    // Without an org to compare, no qualified reference names a node.
    expect(findNodeRefs(`${ORG}/console#7`, { slug: "console" })).toEqual([]);
  });

  it("leaves a slug#7 for a project the console doesn't list as text", () => {
    none("abc#7");
    none("step#2 retried");
  });

  it("needs a boundary before and after the reference", () => {
    none("abc#7");
    none("C#");
    none("C# 7");
    none("&#39;");
    none("a_#7");
    none("#7a");
    none("#7_x");
    none("#1.5");
    none("#0");
    none("x/#7");
  });

  it("names both references joined by a dash or a slash", () => {
    expect(refs("#7-#9")).toEqual([
      { text: "#7", names: "console#7" },
      { text: "#9", names: "console#9" },
    ]);
    expect(refs("#7/#8")).toEqual([
      { text: "#7", names: "console#7" },
      { text: "#8", names: "console#8" },
    ]);
    expect(refs("console#7/console#8")).toEqual([
      { text: "console#7", names: "console#7" },
      { text: "console#8", names: "console#8" },
    ]);
    expect(refs("#7–#9")).toEqual([
      { text: "#7", names: "console#7" },
      { text: "#9", names: "console#9" },
    ]);
    // Only after a reference: a word or a path before the dash still glues.
    none("x-#7");
    none("a/#7");
  });

  // console#141's audit, L9: a "-" or "/" joins only after a reference
  // found and taken, not after any "#digits".
  it("doesn't join after a number that named nothing", () => {
    none("steading-ai/console#116-#117");
    none("steading-ai/console#115/#116");
    none("x/y#7/#8");
    none("https://x.com/a#7/#8");
    none("abc#7-#9");
    none("C#7-#8");
    none("x-#7-#9");
    none("&#35-#7");
    none("#0-#8");
    // Nor after one the caller didn't take.
    expect(findNodeRefs("#7-#9", scope, { accept: (m) => m.number !== 7 })).toEqual([]);
    expect(findNodeRefs("#7-#9", scope, { accept: (m) => m.number !== 9 }).map((m) => m.number)).toEqual([7]);
  });

  it("never reads a URL's fragment", () => {
    none("https://x/y#7");
    none("https://example.com/#7");
    none("https://github.com/steading-ai/console/pull/116#issuecomment-1");
    none("https://example.com/console#7");
  });

  it("leaves trailing punctuation out of the reference", () => {
    expect(refs("(#7).")).toEqual([{ text: "#7", names: "console#7" }]);
    expect(refs("#7:")).toEqual([{ text: "#7", names: "console#7" }]);
    expect(refs("#7, console#8.")).toEqual([
      { text: "#7", names: "console#7" },
      { text: "console#8", names: "console#8" },
    ]);
  });

  it("reports ranges into the text, not into what came before it", () => {
    expect(findNodeRefs("then #7", scope, { before: "first " })).toEqual([{ start: 5, end: 7, slug: "console", number: 7 }]);
  });

  it("reads what came before for the boundary: a reference glued to the text before isn't one", () => {
    expect(refs("#7", scope, "abc")).toEqual([]);
    expect(refs("#7", scope, "see ")).toEqual([{ text: "#7", names: "console#7" }]);
  });

  describe("a pull request's number is not a node reference", () => {
    for (const text of ["PR #117", "PR#117", "pr #117", "Pr #117", "pull request #117", "Pull Request  #117", "(PR #117)", "PR\n#117"])
      it(`"${text}"`, () => none(text));

    it("every number in a list after the plural", () => {
      none("PRs #115 and #116");
      none("PRs #115, #116 and #117");
      none("PRs #115, #116, and #117");
      none("pull requests #1, #2");
      none("PRs #1 & #2 or #3");
      none("PRs #115–#116");
      none("PRs #115-#116");
      none("PRs #1/#2");
    });

    it("with a colon after the PR word", () => {
      none("PR: #117");
      none("PRs: #1, #2");
      none("pull request: #3");
    });

    it("but a slug makes it skift's, and the rule stops where the list does", () => {
      expect(refs("PR console#117")).toEqual([{ text: "console#117", names: "console#117" }]);
      expect(refs("PR #117 fixes #118")).toEqual([{ text: "#118", names: "console#118" }]);
      expect(refs("PRs #115 and #116 close #118")).toEqual([{ text: "#118", names: "console#118" }]);
      expect(refs("merged as #117")).toEqual([{ text: "#117", names: "console#117" }]);
      expect(refs("Subject line (#117)")).toEqual([{ text: "#117", names: "console#117" }]);
      // A word that only ends in "pr" is no PR.
      expect(refs("SPR #3")).toEqual([{ text: "#3", names: "console#3" }]);
    });

    // console#141's audit, L10: however long the list, and wherever the
    // look-back window falls.
    it("through a list longer than the look-back", () => {
      const list = Array.from({ length: 60 }, (_, i) => `#${101 + i}`).join(", ");
      none(`PRs ${list}`);
      expect(refs(`PRs ${list} close #7`)).toEqual([{ text: "#7", names: "console#7" }]);
    });

    it("not when the look-back window cuts a longer word down to PR", () => {
      for (let k = 25; k <= 40; k++) {
        const text = `SUPR #10, ${"#100, ".repeat(k)}#7`;
        expect(refs(text).length, `k=${k}`).toBe(k + 2);
      }
    });

    it("across what came before (formatting splitting the text)", () => {
      expect(refs(" #117", scope, "PR")).toEqual([]);
      expect(refs(" #116", scope, "see PRs #115 and")).toEqual([]);
    });
  });

  // console#141's audit, M1: a long word was tried from every letter in
  // it, each try running to its end. Milliseconds now, at sizes that took
  // seconds to minutes; the limits leave room for a busy runner.
  describe("takes linear time", () => {
    const quick = (text: string) => {
      const t0 = performance.now();
      findNodeRefs(text, scope);
      return performance.now() - t0;
    };
    it("on a long word", () => expect(quick("a".repeat(200_000))).toBeLessThan(1_000));
    it("on a long base64-like run", () => expect(quick("QUJDREVGR0hJSktMTU5PUA".repeat(10_000))).toBeLessThan(1_000));
    it("on a long hyphenated run", () => expect(quick("a-".repeat(100_000))).toBeLessThan(1_000));
    it("on many pull request numbers", () => expect(quick("PR #1 x ".repeat(10_000))).toBeLessThan(1_000));
    it("on many references", () => expect(quick("#7 ".repeat(50_000))).toBeLessThan(1_000));
    // L11: a caller passing a long paragraph's whole text before each piece
    // pays only for its end.
    it("on a long text before", () => {
      const before = "a b ".repeat(250_000);
      const t0 = performance.now();
      for (let i = 0; i < 1000; i++) findNodeRefs(" #7", scope, { before });
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect(findNodeRefs(" #7", scope, { before })).toEqual(findNodeRefs(" #7", scope, { before: before.slice(-BEFORE_REACH - 1) }));
    });
  });

  it("finds every node's own reference in the paper-test workload, whole", () => {
    const project = workload.project;
    const s: RefScope = { slug: project.slug, org: project.orgId, projects: new Set([project.slug]) };
    expect(workload.nodes.length).toBeGreaterThan(0);
    for (const n of workload.nodes) {
      const text = `Blocked on ${n.reference}, and on #${n.number} again.`;
      expect(refs(text, s), n.reference).toEqual([
        { text: n.reference, names: n.reference },
        { text: `#${n.number}`, names: n.reference },
      ]);
      if (project.orgId) expect(refs(`${project.orgId}/${n.reference}`, s), n.reference).toHaveLength(1);
    }
  });
});

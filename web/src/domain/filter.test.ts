import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";
import { AssigneeKind, CommentSchema, NodeSchema, Priority, Status, type Node } from "@/gen/skift/v1/skift_pb";
import { buildGraph, nodeStates } from "./graph";
import {
  nextHitsFit,
  hiddenBy,
  orderHits,
  cycleValue,
  setMode,
  modeOf,
  emptyFilter,
  filterHits,
  filterParams,
  showsClosed,
  filterFromSearch,
  filterToSearch,
  isEmpty,
  activeFacets,
  matches,
  parseFilterSearch,
  type GraphFilter,
  type MatchContext,
} from "./filter";

type Over = Partial<
  Pick<
    Node,
    | "status"
    | "held"
    | "claimed"
    | "ready"
    | "blocked"
    | "parentId"
    | "kind"
    | "priority"
    | "assigneeKind"
    | "assignee"
    | "labels"
    | "title"
    | "body"
  >
>;
let next = 1;
const node = (id: string, over: Over = {}) =>
  create(NodeSchema, { id, number: BigInt(next++), reference: `p#${id}`, status: Status.OPEN, title: id, ...over });

// Builds a filter from the empty one, so each test names only what it sets.
const filter = (edit: (f: GraphFilter) => void): GraphFilter => {
  const f = emptyFilter();
  edit(f);
  return f;
};

// epic(1) ⊃ sub(2) ⊃ deep(3); other(4) ⊃ loose(5); root(6) has no parent.
next = 1;
const epic = node("epic", { kind: "epic" });
const sub = node("sub", { parentId: "epic", kind: "epic" });
const deep = node("deep", { parentId: "sub" });
const other = node("other", { kind: "epic" });
const loose = node("loose", { parentId: "other" });
const root = node("root");
const ctx: MatchContext = { graph: buildGraph([epic, sub, deep, other, loose, root], []) };
const hits = (f: GraphFilter, ns: Node[]) => ns.filter((n) => matches(n, f, ctx)).map((n) => n.id);

describe("active facets", () => {
  it("counts none for an empty filter, and none for text, search toggles or labels' mode alone", () => {
    expect(activeFacets(emptyFilter())).toBe(0);
    expect(activeFacets(filter((f) => Object.assign(f.text, { query: "x", comments: true })))).toBe(0);
    expect(activeFacets(filter((f) => (f.labels.mode = "all")))).toBe(0);
  });

  it("counts each group once, however many values it includes or excludes", () => {
    expect(activeFacets(filter((f) => f.kind.include.push("bug")))).toBe(1);
    expect(
      activeFacets(
        filter((f) => {
          f.kind.include.push("bug", "task");
          f.kind.exclude.push("epic");
        }),
      ),
    ).toBe(1);
  });

  it("counts the dropdown groups, the chip groups and Gates alike", () => {
    const f = filter((f) => {
      f.labels.exclude.push("a");
      f.kind.include.push("bug");
      f.state.include.push("ready");
      f.priority.exclude.push("p4");
      f.epic.include.push(10);
      f.assignee.include.push("u1");
      f.gate = "none";
    });
    expect(activeFacets(f)).toBe(7);
    expect(activeFacets(filter((f) => (f.gate = "only")))).toBe(1);
  });
});

describe("an empty filter", () => {
  it("is empty and matches every node", () => {
    const f = emptyFilter();
    expect(isEmpty(f)).toBe(true);
    const all = [epic, sub, deep, other, loose, root, node("x", { status: Status.DONE, labels: ["a"] })];
    expect(hits(f, all)).toEqual(all.map((n) => n.id));
  });

  it("stays empty with only the search toggles on, or a blank query", () => {
    expect(isEmpty(filter((f) => Object.assign(f.text, { body: true, result: true, comments: true, query: "  " })))).toBe(true);
    expect(isEmpty(filter((f) => (f.text.body = false)))).toBe(true);
  });

  it("is not empty once any facet narrows", () => {
    const narrowing: ((f: GraphFilter) => void)[] = [
      (f) => (f.text.query = "x"),
      (f) => f.labels.include.push("a"),
      (f) => f.labels.exclude.push("a"),
      (f) => f.kind.include.push("bug"),
      (f) => f.state.exclude.push("done"),
      (f) => f.priority.include.push("p0"),
      (f) => (f.gate = "only"),
      (f) => (f.gate = "none"),
      (f) => f.epic.include.push(1),
      (f) => f.assignee.exclude.push("u1"),
    ];
    for (const edit of narrowing) expect(isEmpty(filter(edit))).toBe(false);
  });
});

describe("single-valued facets", () => {
  it("kind: any included value passes, an excluded one fails even if included, unset is task", () => {
    const bug = node("bug", { kind: "bug" });
    const chore = node("chore", { kind: "chore" });
    const task = node("task", { kind: "" });
    const ns = [bug, chore, task];
    expect(hits(filter((f) => f.kind.include.push("bug", "task")), ns)).toEqual(["bug", "task"]);
    expect(hits(filter((f) => f.kind.exclude.push("chore")), ns)).toEqual(["bug", "task"]);
    expect(hits(filter((f) => f.kind.exclude.push("task")), ns)).toEqual(["bug", "chore"]);
    expect(hits(filter((f) => (f.kind.include.push("bug", "chore"), f.kind.exclude.push("bug"))), ns)).toEqual([
      "chore",
    ]);
  });

  it("state: over the seven derived states, not skift's statuses", () => {
    const ns = [
      node("ready", { ready: true }),
      node("claimed", { claimed: true }),
      node("held", { held: true }),
      node("blocked", { blocked: true }),
      node("open"),
      node("done", { status: Status.DONE }),
      node("dropped", { status: Status.DROPPED }),
    ];
    for (const s of nodeStates) expect(hits(filter((f) => f.state.include.push(s)), ns)).toEqual([s]);
    expect(hits(filter((f) => f.state.exclude.push("done", "dropped")), ns)).toEqual([
      "ready",
      "claimed",
      "held",
      "blocked",
      "open",
    ]);
    expect(hits(filter((f) => (f.state.include.push("ready", "done"), f.state.exclude.push("done"))), ns)).toEqual([
      "ready",
    ]);
  });

  it("priority: p0 to p4, unset counts as p2", () => {
    const p0 = node("p0", { priority: Priority.P0 });
    const p2 = node("p2", { priority: Priority.P2 });
    const unset = node("unset", { priority: Priority.UNSPECIFIED });
    const p4 = node("p4", { priority: Priority.P4 });
    const ns = [p0, p2, unset, p4];
    expect(hits(filter((f) => f.priority.include.push("p2")), ns)).toEqual(["p2", "unset"]);
    expect(hits(filter((f) => f.priority.include.push("p0", "p4")), ns)).toEqual(["p0", "p4"]);
    expect(hits(filter((f) => f.priority.exclude.push("p2")), ns)).toEqual(["p0", "p4"]);
    expect(hits(filter((f) => (f.priority.include.push("p0", "p2"), f.priority.exclude.push("p2"))), ns)).toEqual([
      "p0",
    ]);
  });

  it("assignee: by principal id; an unassigned node fails any inclusion", () => {
    const a = node("a", { assignee: "u1" });
    const b = node("b", { assignee: "u2" });
    const none = node("none");
    const ns = [a, b, none];
    expect(hits(filter((f) => f.assignee.include.push("u1", "u2")), ns)).toEqual(["a", "b"]);
    expect(hits(filter((f) => f.assignee.exclude.push("u1")), ns)).toEqual(["b", "none"]);
    expect(hits(filter((f) => (f.assignee.include.push("u1"), f.assignee.exclude.push("u1"))), ns)).toEqual([]);
  });
});

describe("epic", () => {
  const ns = [epic, sub, deep, other, loose, root];
  const n = (x: Node) => Number(x.number);

  it("takes every descendant, not only direct children, and never the epic itself", () => {
    expect(hits(filter((f) => f.epic.include.push(n(epic))), ns)).toEqual(["sub", "deep"]);
    expect(hits(filter((f) => f.epic.include.push(n(sub))), ns)).toEqual(["deep"]);
    expect(hits(filter((f) => f.epic.include.push(n(sub), n(other))), ns)).toEqual(["deep", "loose"]);
  });

  it("excludes the epic itself and every descendant, and an exclusion inside an included epic wins", () => {
    expect(hits(filter((f) => f.epic.exclude.push(n(epic))), ns)).toEqual(["other", "loose", "root"]);
    expect(hits(filter((f) => f.epic.exclude.push(n(sub))), ns)).toEqual(["epic", "other", "loose", "root"]);
    expect(hits(filter((f) => (f.epic.include.push(n(epic)), f.epic.exclude.push(n(sub)))), ns)).toEqual([]);
    expect(hits(filter((f) => (f.epic.include.push(n(epic), n(other)), f.epic.exclude.push(n(sub)))), ns)).toEqual([
      "loose",
    ]);
  });

  it("survives a parent cycle and a parent outside the project", () => {
    const a = node("ca", { parentId: "cb" });
    const b = node("cb", { parentId: "ca" });
    const orphan = node("orphan", { parentId: "elsewhere" });
    const g: MatchContext = { graph: buildGraph([a, b, orphan], []) };
    expect(matches(a, filter((f) => f.epic.include.push(n(b))), g)).toBe(true);
    expect(matches(orphan, filter((f) => f.epic.include.push(n(b))), g)).toBe(false);
    expect(matches(orphan, filter((f) => f.epic.exclude.push(n(b))), g)).toBe(true);
  });
});

describe("labels", () => {
  const ui = node("ui", { labels: ["ui"] });
  const both = node("both", { labels: ["ui", "api"] });
  const backend = node("backend", { labels: ["ui", "backend"] });
  const bare = node("bare");
  const ns = [ui, both, backend, bare];

  it("any passes a node with one of the included labels", () => {
    expect(hits(filter((f) => f.labels.include.push("api", "backend")), ns)).toEqual(["both", "backend"]);
  });

  it("all requires every included label", () => {
    expect(hits(filter((f) => (f.labels.include.push("ui", "api"), (f.labels.mode = "all"))), ns)).toEqual(["both"]);
  });

  it("an excluded label fails the node even if also included", () => {
    expect(hits(filter((f) => (f.labels.include.push("ui", "api"), f.labels.exclude.push("ui"))), ns)).toEqual([]);
  });

  it("an excluded label fails the node, in either mode", () => {
    expect(hits(filter((f) => f.labels.exclude.push("backend")), ns)).toEqual(["ui", "both", "bare"]);
    for (const mode of ["any", "all"] as const)
      expect(
        hits(filter((f) => (f.labels.include.push("ui"), f.labels.exclude.push("backend"), (f.labels.mode = mode))), ns),
      ).toEqual(["ui", "both"]);
  });
});

describe("gate", () => {
  const gate = node("gate", { assigneeKind: AssigneeKind.USER });
  const agent = node("agent", { assigneeKind: AssigneeKind.AGENT });
  const unset = node("unset", { assigneeKind: AssigneeKind.UNSPECIFIED });
  const ns = [gate, agent, unset];

  it("only passes exactly assignee_kind user", () => {
    expect(hits(filter((f) => (f.gate = "only")), ns)).toEqual(["gate"]);
  });

  it("none passes agent and unset", () => {
    expect(hits(filter((f) => (f.gate = "none")), ns)).toEqual(["agent", "unset"]);
  });
});

describe("text", () => {
  const ns = [node("a", { title: "Fix the Popover", body: "flicker" }), node("b", { title: "Layout" })];

  it("searches with textMatches by default: title, body unless its toggle is off, reference", () => {
    expect(hits(filter((f) => (f.text.query = "popover")), ns)).toEqual(["a"]);
    expect(hits(filter((f) => (f.text.query = "flicker")), ns)).toEqual(["a"]);
    expect(hits(filter((f) => Object.assign(f.text, { query: "flicker", body: false })), ns)).toEqual([]);
    expect(hits(filter((f) => (f.text.query = `#${ns[1].number}`)), ns)).toEqual(["b"]);
  });

  it("searches the context's comments only while comments are included", () => {
    const texts = new Map([["b", { comments: [create(CommentSchema, { id: "c", body: "Seen on Safari" })] }]]);
    const withComments: MatchContext = { ...ctx, texts };
    const f = filter((f) => (f.text.query = "safari"));
    expect(ns.filter((n) => matches(n, f, withComments)).map((n) => n.id)).toEqual([]);
    f.text.comments = true;
    expect(ns.filter((n) => matches(n, f, withComments)).map((n) => n.id)).toEqual(["b"]);
  });

  it("searches the context's results only while Result is included (console#123)", () => {
    const texts = new Map([["b", { result: "Shipped the quince fix" }]]);
    const withResults: MatchContext = { ...ctx, texts };
    const f = filter((f) => (f.text.query = "quince"));
    expect(ns.filter((n) => matches(n, f, withResults)).map((n) => n.id)).toEqual([]);
    f.text.result = true;
    expect(ns.filter((n) => matches(n, f, withResults)).map((n) => n.id)).toEqual(["b"]);
  });

  it("defers to the context's matcher, passing the toggles", () => {
    const seen: GraphFilter["text"][] = [];
    const custom: MatchContext = {
      ...ctx,
      text: (n, t) => (seen.push(t), n.body.includes(t.query)),
    };
    const f = filter((f) => Object.assign(f.text, { query: "flicker", body: true }));
    expect(ns.filter((n) => matches(n, f, custom)).map((n) => n.id)).toEqual(["a"]);
    expect(seen[0]).toEqual({ query: "flicker", body: true, result: false, comments: false });
    seen.length = 0;
    matches(ns[0], filter((f) => (f.text.query = "  flicker ")), custom);
    expect(seen[0].query).toBe("flicker");
  });
});

describe("across facets", () => {
  it("a node must pass every facet", () => {
    const hit = node("hit", { kind: "bug", labels: ["ui"], priority: Priority.P1 });
    const wrongKind = node("wrongKind", { kind: "task", labels: ["ui"], priority: Priority.P1 });
    const wrongLabel = node("wrongLabel", { kind: "bug", labels: ["api"], priority: Priority.P1 });
    const f = filter((f) => (f.kind.include.push("bug"), f.labels.include.push("ui"), f.priority.include.push("p1")));
    expect(hits(f, [hit, wrongKind, wrongLabel])).toEqual(["hit"]);
  });
});

describe("the URL", () => {
  // Through the router's own serializers, as a link would travel.
  const viaUrl = (f: GraphFilter) => {
    const url = defaultStringifySearch(filterToSearch(f));
    return { url, back: filterFromSearch(parseFilterSearch(defaultParseSearch(url))) };
  };

  const full = filter((f) => {
    Object.assign(f.text, { query: "popover flicker", body: true, result: true, comments: true });
    f.labels.include.push("ui", "a,b", "-lead", "100%", "%2C");
    f.labels.exclude.push("backend", "-x");
    f.labels.mode = "all";
    f.kind.include.push("bug", "spike");
    f.kind.exclude.push("chore");
    f.state.include.push("ready", "blocked");
    f.state.exclude.push("done");
    f.priority.include.push("p0", "p1");
    f.priority.exclude.push("p4");
    f.gate = "only";
    f.epic.include.push(12, 7);
    f.epic.exclude.push(3);
    f.assignee.include.push("01M7VXCDNHFXTYYP8B8SGE6770");
    f.assignee.exclude.push("u2");
  });

  it("round-trips every facet, exclusions and modes included", () => {
    expect(viaUrl(full).back).toEqual(full);
    expect(viaUrl(filter((f) => (f.gate = "none"))).back).toEqual(filter((f) => (f.gate = "none")));
  });

  it("round-trips values that look like numbers or booleans", () => {
    const f = filter((f) => (f.labels.include.push("1", "true"), f.kind.include.push("2"), (f.text.query = "42")));
    expect(viaUrl(f).back).toEqual(f);
    const one = filter((f) => (f.epic.include.push(7), f.kind.include.push("true")));
    expect(viaUrl(one).back).toEqual(one);
  });

  it("round-trips values the router could read as JSON", () => {
    const lookalikes = ["null", "[1]", '{"a":1}', '"quoted"', "1e3", "-1", "007", " 5 ", 'a"b', "false", "0", "1.50"];
    for (const v of lookalikes) {
      const f = filter((f) => {
        f.text.query = v;
        f.labels.include.push(v);
        f.kind.exclude.push(v);
        f.assignee.include.push(v);
      });
      expect(viaUrl(f).back, v).toEqual(f);
    }
  });

  it("reads a hand-typed link whose values the router parsed as JSON without erroring", () => {
    // ?q=null&labels=[1]&kind={"a":1}&assignee=1e3&epic=-7
    const parsed = defaultParseSearch('?q=null&labels=[1]&kind={"a":1}&assignee=1e3&epic=-7');
    expect(() => filterFromSearch(parsed)).not.toThrow();
    expect(filterToSearch(filterFromSearch(parsed))).toEqual({ labels: "1", assignee: "1000", epic: -7 });
    expect(filterFromSearch(defaultParseSearch("?q=true")).text.query).toBe("true");
  });

  it("reads a repeated key as one list", () => {
    const back = filterFromSearch(defaultParseSearch("?kind=bug&kind=-chore&kind=spike&epic=7&epic=-3"));
    expect(back.kind).toEqual({ include: ["bug", "spike"], exclude: ["chore"] });
    expect(back.epic).toEqual({ include: [7], exclude: [3] });
  });

  it("keeps the query as typed, spaces included, while a blank one still matches everything", () => {
    // Each keystroke of "pop over" through the address, as a box bound to ?q= would.
    let typed = "";
    for (const ch of "pop over") typed = filterFromSearch(parseFilterSearch({ q: typed + ch })).text.query;
    expect(typed).toBe("pop over");
    const blank = filter((f) => (f.text.query = "   "));
    expect(isEmpty(blank)).toBe(true);
    expect(hits(blank, [epic, root])).toEqual(["epic", "root"]);
  });

  it("leaves the empty filter out of the address", () => {
    expect(filterToSearch(emptyFilter())).toEqual({});
    expect(viaUrl(emptyFilter()).url).toBe("");
  });

  it("is compact and readable", () => {
    const f = filter((f) => {
      f.labels.include.push("ui");
      f.labels.exclude.push("backend");
      f.labels.mode = "all";
      f.kind.include.push("bug");
      f.state.exclude.push("done");
      f.gate = "only";
      f.text.query = "popover";
    });
    expect(filterToSearch(f)).toEqual({
      q: "popover",
      labels: "ui,-backend",
      labelsMode: "all",
      kind: "bug",
      state: "-done",
      gate: "only",
    });
    // The router form-encodes commas; everything else reads as typed.
    expect(viaUrl(f).url).toBe("?q=popover&labels=ui%2C-backend&labelsMode=all&kind=bug&state=-done&gate=only");
  });

  it("writes a lone epic as a bare number, like focus", () => {
    expect(viaUrl(filter((f) => f.epic.include.push(7))).url).toBe("?epic=7");
    expect(viaUrl(filter((f) => f.epic.include.push(7, 9))).url).toBe("?epic=7%2C9");
    expect(viaUrl(filter((f) => f.epic.exclude.push(7))).url).toBe("?epic=-7");
    expect(viaUrl(filter((f) => f.epic.exclude.push(7))).back.epic).toEqual({ include: [], exclude: [7] });
  });

  it("drops unknown values rather than erroring", () => {
    const parsed = parseFilterSearch({
      state: "ready,bogus,-done,-nope",
      priority: "p0,p9,P1,-p3",
      gate: "sometimes",
      labelsMode: "most",
      epic: "7,0,-2,x,1.5,-y",
      labels: ",ui,,-",
      qBody: "no",
      qComments: 1,
      qResult: "1",
      q: { nested: true },
      kind: ["bug", { x: 1 }],
      unrelated: "kept elsewhere",
    });
    expect(parsed).toEqual({
      state: "ready,-done",
      priority: "p0,-p3",
      epic: "7,-2",
      labels: "ui",
      kind: "bug",
      qResult: true,
      qComments: true,
    });
  });

  it("leaves body search, on by default, out of the address, and writes qBody=false to turn it off (console#122)", () => {
    expect(emptyFilter().text.body).toBe(true);
    expect(filterToSearch(emptyFilter()).qBody).toBeUndefined();
    expect(filterFromSearch({}).text.body).toBe(true);
    const off = filter((f) => (f.text.body = false));
    expect(filterToSearch(off)).toEqual({ qBody: false });
    expect(viaUrl(off).url).toBe("?qBody=false");
    expect(viaUrl(off).back.text.body).toBe(false);
    expect(filterFromSearch({ qBody: "false" }).text.body).toBe(false);
    expect(filterFromSearch({ qBody: 0 }).text.body).toBe(false);
  });

  it("writes qResult=true only while Result is included (console#123)", () => {
    expect(emptyFilter().text.result).toBe(false);
    expect(filterToSearch(emptyFilter()).qResult).toBeUndefined();
    const on = filter((f) => (f.text.result = true));
    expect(viaUrl(on).url).toBe("?qResult=true");
    expect(viaUrl(on).back.text.result).toBe(true);
    expect(filterFromSearch({ qResult: "false" }).text.result).toBe(false);
  });

  it("opens an older link's qBody=true with body search on, and drops the param", () => {
    for (const legacy of [true, "true", 1, "1"]) {
      expect(filterFromSearch({ qBody: legacy }).text.body).toBe(true);
      expect(parseFilterSearch({ q: "x", qBody: legacy })).toEqual({ q: "x" });
    }
  });

  it("keeps a value once when the address repeats it", () => {
    expect(filterFromSearch({ kind: "bug,bug,-bug,-bug" }).kind).toEqual({ include: ["bug"], exclude: ["bug"] });
  });
});

describe("filterHits", () => {
  // epic(1) ⊃ sub(2) ⊃ deep(3); other(4) ⊃ loose(5); root(6).
  const drawn = ["epic", "sub", "deep", "other", "loose", "root"];
  const boxes = new Set(["epic", "sub", "other"]);
  const titled = (q: string) => filter((f) => (f.text.query = q));

  it("dims every drawn non-hit, and lights the boxes around a hit", () => {
    const { hits, dimmed } = filterHits(drawn, titled("deep"), ctx, boxes);
    expect([...hits]).toEqual(["deep"]);
    expect([...dimmed]).toEqual(["other", "loose", "root"]);
  });

  it("lights only boxes: drawn flat, an epic with a hit inside is dimmed like any non-hit", () => {
    expect([...filterHits(drawn, titled("deep"), ctx).dimmed]).toEqual(["epic", "sub", "other", "loose", "root"]);
  });

  it("dims nothing for the empty filter, and only looks at what is drawn", () => {
    expect(filterHits(drawn, emptyFilter(), ctx, boxes).dimmed.size).toBe(0);
    const { hits, dimmed } = filterHits(["other", "root"], titled("deep"), ctx, boxes);
    expect(hits.size).toBe(0);
    expect([...dimmed]).toEqual(["other", "root"]);
  });
});

describe("showsClosed", () => {
  it("is true only when the state facet includes done or dropped", () => {
    expect(showsClosed(filter((f) => f.state.include.push("done")))).toBe(true);
    expect(showsClosed(filter((f) => f.state.include.push("ready", "dropped")))).toBe(true);
    expect(showsClosed(filter((f) => f.state.exclude.push("done")))).toBe(false);
    expect(showsClosed(filter((f) => f.state.include.push("ready")))).toBe(false);
    expect(showsClosed(emptyFilter())).toBe(false);
  });
});

describe("filterParams", () => {
  it("names every param a filter can put in the address", () => {
    const full = filter((f) => {
      Object.assign(f.text, { query: "x", body: false, result: true, comments: true });
      f.labels.include.push("a", "b");
      f.labels.mode = "all";
      f.kind.include.push("bug");
      f.state.include.push("done");
      f.priority.include.push("p0");
      f.gate = "only";
      f.epic.include.push(1, 2);
      f.assignee.include.push("u");
    });
    expect(Object.keys(filterToSearch(full)).sort()).toEqual([...filterParams].sort());
  });
});

describe("cycleValue", () => {
  it("cycles a value off, include, exclude, off, leaving the others alone", () => {
    const f = { include: ["a"], exclude: ["b"] };
    const seen = [modeOf(f, "x")];
    for (let i = 0; i < 3; i++) {
      cycleValue(f, "x");
      seen.push(modeOf(f, "x"));
    }
    expect(seen).toEqual(["off", "include", "exclude", "off"]);
    expect(f).toEqual({ include: ["a"], exclude: ["b"] });
  });
});

describe("setMode", () => {
  it("includes, excludes and clears a value, leaving the others alone", () => {
    const f = { include: ["a"], exclude: ["b"] };
    setMode(f, "x", "include");
    expect(f).toEqual({ include: ["a", "x"], exclude: ["b"] });
    setMode(f, "x", "exclude");
    expect(f).toEqual({ include: ["a"], exclude: ["b", "x"] });
    setMode(f, "x", "exclude");
    expect(f).toEqual({ include: ["a"], exclude: ["b", "x"] });
    setMode(f, "x", "off");
    expect(f).toEqual({ include: ["a"], exclude: ["b"] });
    setMode(f, "y", "off");
    expect(f).toEqual({ include: ["a"], exclude: ["b"] });
  });

  it("keeps a value that stays put where it is", () => {
    const f = { include: ["a", "b", "c"], exclude: [] as string[] };
    setMode(f, "b", "include");
    expect(f.include).toEqual(["a", "b", "c"]);
  });
});

describe("nextHitsFit", () => {
  const start = { key: "", hits: "" };

  it("fits a new filter's hits, sorted, and remembers them", () => {
    const { state, fit } = nextHitsFit(start, "labels=ui", ["b", "a"]);
    expect(fit).toEqual(["a", "b"]);
    expect(state).toEqual({ key: "labels=ui", hits: "a,b" });
  });

  it("doesn't fit again for the same filter, whatever a refresh does to the hits", () => {
    const { state } = nextHitsFit(start, "labels=ui", ["a"]);
    expect(nextHitsFit(state, "labels=ui", ["a", "c"])).toEqual({ state });
    expect(nextHitsFit(state, "labels=ui", ["a", "c"]).state).toBe(state);
  });

  it("doesn't fit a new filter with the same hits as the last fit, but takes it as settled", () => {
    const { state } = nextHitsFit(start, "labels=ui", ["a", "b"]);
    const next = nextHitsFit(state, "labels=ui&labelsMode=all", ["b", "a"]);
    expect(next.fit).toBeUndefined();
    expect(next.state).toEqual({ key: "labels=ui&labelsMode=all", hits: "a,b" });
  });

  it("never fits to no hits, and keeps the last fitted set for comparison", () => {
    const { state } = nextHitsFit(start, "labels=ui", ["a"]);
    const none = nextHitsFit(state, "q=zzz", []);
    expect(none.fit).toBeUndefined();
    expect(none.state).toEqual({ key: "q=zzz", hits: "a" });
    expect(nextHitsFit(none.state, "labels=ui&q=", ["a"]).fit).toBeUndefined();
    expect(nextHitsFit(none.state, "kind=bug", ["b"]).fit).toEqual(["b"]);
  });
});

describe("orderHits", () => {
  it("follows the canvas's order, then node number for hits it doesn't place", () => {
    // Numbers: epic 1, sub 2, deep 3, other 4, loose 5, root 6.
    expect(orderHits(["root", "deep", "loose", "epic", "sub"], ["loose", "x", "deep"], ctx.graph)).toEqual(["loose", "deep", "epic", "sub", "root"]);
  });
});

describe("hiddenBy", () => {
  it("names the toggle that hides each undrawn hit, by its own state", () => {
    // a and d are closed; b and c are open. Show done would draw a and c:
    // c only by drawing a closed neighbor, so c is still hidden for having
    // no edge, by Show unconnected. d needs both toggles.
    const closed = (id: string) => id === "a" || id === "d";
    expect(hiddenBy(["a", "b", "c", "d"], closed, new Set(["a", "c"]))).toEqual({ done: ["a"], unconnected: ["b", "c"], both: ["d"] });
  });
});

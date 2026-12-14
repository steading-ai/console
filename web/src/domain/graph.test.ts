import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { AssigneeKind, EdgeKind, EdgeSchema, NodeSchema, Status } from "@/gen/skift/v1/skift_pb";
import {
  assigneeKindOf,
  buildGraph,
  chainEdges,
  childCount,
  downstream,
  foldHeld,
  groupByParent,
  isGate,
  kindClass,
  longestOpenChain,
  mostBlocking,
  nodeState,
  openBlockers,
  satisfied,
  unblocks,
  upstream,
  visibleIds,
  waitedOnBy,
  waitsOn,
} from "./graph";

type Over = { status?: Status; held?: boolean; ready?: boolean; blocked?: boolean; parentId?: string; number?: bigint; assigneeKind?: AssigneeKind };
const node = (id: string, over: Over = {}) =>
  create(NodeSchema, { id, reference: `p#${id}`, status: Status.OPEN, ...over });
const blocks = (from: string, to: string) => create(EdgeSchema, { from, to, kind: EdgeKind.BLOCKS });

// a → b → d, a → c → d, d → e; f is on its own; x is done and blocks c.
//
//   a ─► b ─► d ─► e
//   └──► c ──┘
//   x(done) ─► c
const nodes = [
  node("a"),
  node("b"),
  node("c"),
  node("d"),
  node("e"),
  node("f", { parentId: "a" }),
  node("x", { status: Status.DONE }),
];
const edges = [blocks("a", "b"), blocks("a", "c"), blocks("b", "d"), blocks("c", "d"), blocks("d", "e"), blocks("x", "c")];

describe("buildGraph", () => {
  it("indexes blockers and dependents from BLOCKS edges", () => {
    const g = buildGraph(nodes, edges);
    expect(g.blockers.get("d")).toEqual(["b", "c"]);
    expect(g.dependents.get("a")).toEqual(["b", "c"]);
    expect(g.children.get("a")).toEqual(["f"]);
  });

  it("counts edges to nodes outside the project instead of drawing them", () => {
    const g = buildGraph(nodes, [...edges, blocks("elsewhere", "a")]);
    expect(g.external).toBe(1);
    expect(g.blockers.get("a")).toBeUndefined();
  });

  it("drops a duplicate edge, as GetNode returns each edge from both ends", () => {
    const g = buildGraph(nodes, [...edges, blocks("a", "b")]);
    expect(g.dependents.get("a")).toEqual(["b", "c"]);
  });
});

describe("upstream and downstream", () => {
  const g = buildGraph(nodes, edges);

  it("reach every hop by default, with the distance of each", () => {
    expect(Object.fromEntries(upstream(g, "e"))).toEqual({ d: 1, b: 2, c: 2, a: 3, x: 3 });
    expect(Object.fromEntries(downstream(g, "a"))).toEqual({ b: 1, c: 1, d: 2, e: 3 });
  });

  it("stop at the given depth", () => {
    expect([...upstream(g, "e", 1).keys()]).toEqual(["d"]);
  });
});

describe("visibleIds", () => {
  const g = buildGraph(nodes, edges);

  it("shows the whole project without a focus, closed nodes hidden", () => {
    expect([...visibleIds(g, { up: 1, down: 1, showClosed: false })].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("shows a focus and its neighborhood to the given depths", () => {
    expect([...visibleIds(g, { focus: "d", up: 1, down: 1, showClosed: true })].sort()).toEqual(["b", "c", "d", "e"]);
  });

  it("hides nodes related to nothing drawn when asked, judged after closed nodes go", () => {
    // f has no edges, but it is in a's epic, and being part of an epic is a
    // relationship (console#93); once x (done) is hidden, nothing is cut off.
    expect([...visibleIds(g, { up: 1, down: 1, showClosed: false, showIsolated: false })].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
    const lone = buildGraph([...nodes, node("lone")], edges);
    expect([...visibleIds(lone, { up: 1, down: 1, showClosed: false, showIsolated: false })]).not.toContain("lone");
  });

  it("keeps a closed focus even when closed nodes are hidden", () => {
    expect([...visibleIds(g, { focus: "x", up: 0, down: 1, showClosed: false })]).toEqual(["x", "c"]);
  });

  describe("focusing an epic", () => {
    // epic ⊃ {k1, k2, lone, gone}; k1 ⊃ {g1, g2}. pre → epic → post;
    // k1 → k2; g1 → out. lone has no edges; gone is done; other is unrelated.
    //
    //   pre ─► epic ─► post        k1 ─► k2        g1 ─► out
    const tree = [
      node("pre"),
      node("epic"),
      node("post"),
      node("k1", { parentId: "epic" }),
      node("k2", { parentId: "epic" }),
      node("lone", { parentId: "epic" }),
      node("gone", { parentId: "epic", status: Status.DONE }),
      node("g1", { parentId: "k1" }),
      node("g2", { parentId: "k1" }),
      node("out"),
      node("other"),
    ];
    const treeEdges = [blocks("pre", "epic"), blocks("epic", "post"), blocks("k1", "k2"), blocks("g1", "out")];
    const t = buildGraph(tree, treeEdges);
    const view = (focus: string, over: Partial<Parameters<typeof visibleIds>[1]> = {}) =>
      [...visibleIds(t, { focus, up: 1, down: 1, showClosed: false, ...over })].sort();

    it("draws every descendant, two levels deep, with its own neighborhood", () => {
      expect(view("epic")).toEqual(["epic", "g1", "g2", "k1", "k2", "lone", "post", "pre"]);
    });

    it("leaves out unrelated nodes and a child's neighbors outside the epic", () => {
      expect(view("epic")).not.toContain("other");
      expect(view("epic")).not.toContain("out");
    });

    it("draws an edgeless child when unconnected nodes are shown, as a focus always shows them", () => {
      expect(view("epic", { showIsolated: true })).toContain("lone");
    });

    it("draws an edgeless child when unconnected nodes are hidden: being in the epic is a relationship (console#93)", () => {
      const shown = view("epic", { showIsolated: false });
      expect(shown).toContain("lone");
      expect(shown).toContain("g2");
      expect(shown).toContain("k1");
      // A done child still follows "show done".
      expect(shown).not.toContain("gone");
      expect(view("epic", { showIsolated: false, showClosed: true })).toContain("gone");
    });

    it("hides a done child unless done nodes are shown", () => {
      expect(view("epic")).not.toContain("gone");
      expect(view("epic", { showClosed: true })).toContain("gone");
    });

    it("does not pull in a focused child's siblings", () => {
      expect(view("g2", { up: 0, down: 0 })).toEqual(["g2"]);
      expect(view("k1", { up: 0, down: 0 })).toEqual(["g1", "g2", "k1"]);
    });
  });
});

describe("openBlockers and unblocks", () => {
  const g = buildGraph(nodes, edges);

  it("leave out a closed blocker, since it no longer blocks", () => {
    expect(openBlockers(g, "c")).toEqual(["a"]);
  });

  it("name only the dependents left with no other open blocker", () => {
    expect(unblocks(g, "a")).toEqual(["b", "c"]);
    expect(unblocks(g, "b")).toEqual([]);
  });
});

describe("longestOpenChain", () => {
  const g = buildGraph(nodes, edges);

  it("is the longest run of open blockers, first blocker first", () => {
    expect(longestOpenChain(g, "e")).toEqual(["a", "b", "d", "e"]);
  });

  it("is the node alone when nothing open blocks it", () => {
    expect(longestOpenChain(g, "a")).toEqual(["a"]);
  });

  it("gives the edges to highlight along it", () => {
    expect([...chainEdges(["a", "b", "d"])]).toEqual(["a>b", "b>d"]);
  });
});

describe("mostBlocking", () => {
  it("ranks open nodes by the open work waiting on them, transitively", () => {
    const g = buildGraph(nodes, edges);
    expect(mostBlocking(g)).toEqual([
      { id: "a", waiting: 4 },
      { id: "b", waiting: 2 },
      { id: "c", waiting: 2 },
      { id: "d", waiting: 1 },
    ]);
  });
  // console#109: a node beyond a closed one isn't held up through it.
  it("counts nothing beyond a closed node", () => {
    const g = buildGraph([node("a"), node("b", { status: Status.DONE }), node("c")], [blocks("a", "b"), blocks("b", "c")]);
    expect(mostBlocking(g)).toEqual([]);
  });

  it("counts every open node down an open chain", () => {
    const g = buildGraph([node("a"), node("b"), node("c")], [blocks("a", "b"), blocks("b", "c")]);
    expect(mostBlocking(g)).toEqual([
      { id: "a", waiting: 2 },
      { id: "b", waiting: 1 },
    ]);
  });
});

// console#109: everything open on either side of a node, at any depth.
describe("waitsOn and waitedOnBy", () => {
  it("list everything open held up by a node, nearest first", () => {
    // a → b → {c, d}
    const g = buildGraph(
      [node("a", { number: 1n }), node("b", { number: 2n }), node("c", { number: 3n }), node("d", { number: 4n })],
      [blocks("a", "b"), blocks("b", "c"), blocks("b", "d")],
    );
    expect(waitedOnBy(g, "a")).toEqual([
      { id: "b", hops: 1 },
      { id: "c", hops: 2 },
      { id: "d", hops: 2 },
    ]);
  });

  it("list everything open a node is held up by, nearest first", () => {
    // {a, b} → c → d
    const g = buildGraph(
      [node("a", { number: 1n }), node("b", { number: 2n }), node("c", { number: 3n }), node("d", { number: 4n })],
      [blocks("a", "c"), blocks("b", "c"), blocks("c", "d")],
    );
    expect(waitsOn(g, "d")).toEqual([
      { id: "c", hops: 1 },
      { id: "a", hops: 2 },
      { id: "b", hops: 2 },
    ]);
  });

  it("order a ring by node number, not edge order", () => {
    const g = buildGraph(
      [node("a", { number: 1n }), node("b", { number: 9n }), node("c", { number: 5n })],
      [blocks("a", "b"), blocks("a", "c")],
    );
    expect(waitedOnBy(g, "a").map((h) => h.id)).toEqual(["c", "b"]);
  });

  it("stop at a closed node in between", () => {
    // a → b(done) → c
    const g = buildGraph([node("a"), node("b", { status: Status.DONE }), node("c")], [blocks("a", "b"), blocks("b", "c")]);
    expect(waitedOnBy(g, "a")).toEqual([]);
    expect(waitsOn(g, "c")).toEqual([]);
  });

  it("list a node reachable two ways once, at its shortest distance", () => {
    // a → b → c → d, and a → d
    const g = buildGraph(
      [node("a"), node("b"), node("c"), node("d")],
      [blocks("a", "b"), blocks("b", "c"), blocks("c", "d"), blocks("a", "d")],
    );
    expect(waitedOnBy(g, "a")).toEqual([
      { id: "b", hops: 1 },
      { id: "d", hops: 1 },
      { id: "c", hops: 2 },
    ]);
    expect(waitsOn(g, "d")).toEqual([
      { id: "c", hops: 1 },
      { id: "a", hops: 1 },
      { id: "b", hops: 2 },
    ]);
  });

  it("agree with the shared fixture", () => {
    const g = buildGraph(nodes, edges);
    // x is done, so c's "Waits on" is a alone.
    expect(waitsOn(g, "c")).toEqual([{ id: "a", hops: 1 }]);
    expect(waitedOnBy(g, "a").map((h) => [h.id, h.hops])).toEqual([
      ["b", 1],
      ["c", 1],
      ["d", 2],
      ["e", 3],
    ]);
  });
});

describe("groupByParent", () => {
  // epic ⊃ sub ⊃ {p, q}; epic ⊃ r; s stands alone. epic is done.
  const tree = [
    node("epic", { status: Status.DONE }),
    node("sub", { parentId: "epic" }),
    node("p", { parentId: "sub" }),
    node("q", { parentId: "sub" }),
    node("r", { parentId: "epic" }),
    node("s"),
  ];
  const g = buildGraph(tree, [blocks("p", "q"), blocks("q", "r")]);

  it("boxes visible nodes inside every ancestor, nested", () => {
    const grouping = groupByParent(g, new Set(["p", "q", "r", "s"]));
    expect([...grouping.boxes].sort()).toEqual(["epic", "sub"]);
    expect(Object.fromEntries(grouping.inBox)).toEqual({ p: "sub", q: "sub", sub: "epic", r: "epic" });
    expect(grouping.inBox.has("s")).toBe(false);
  });

  it("draws an ancestor that the filters hid, since it is the children's context", () => {
    const grouping = groupByParent(g, new Set(["p"]));
    expect([...grouping.ids].sort()).toEqual(["epic", "p", "sub"]);
  });

  it("leaves a parent with no visible child a plain node", () => {
    const grouping = groupByParent(g, new Set(["s", "epic"]));
    expect(grouping.boxes.size).toBe(0);
  });

  describe("within one node's subtree", () => {
    // top ⊃ epic, so epic has an ancestor of its own; out blocks r.
    const nested = buildGraph(
      [node("top"), ...tree.map((n) => (n.id === "epic" ? node("epic", { status: Status.DONE, parentId: "top" }) : n)), node("out")],
      [blocks("p", "q"), blocks("q", "r"), blocks("out", "r")],
    );

    it("boxes the subtree, nested, and leaves the rest flat", () => {
      const grouping = groupByParent(nested, new Set(["epic", "p", "q", "r", "out", "s"]), "epic");
      expect([...grouping.boxes].sort()).toEqual(["epic", "sub"]);
      expect(Object.fromEntries(grouping.inBox)).toEqual({ p: "sub", q: "sub", sub: "epic", r: "epic" });
    });

    it("does not box the subtree's root in its own ancestors", () => {
      const grouping = groupByParent(nested, new Set(["epic", "r"]), "epic");
      expect(grouping.inBox.has("epic")).toBe(false);
      expect(grouping.ids.has("top")).toBe(false);
    });

    it("leaves a root with no visible descendant a plain node", () => {
      const grouping = groupByParent(nested, new Set(["epic", "out"]), "epic");
      expect(grouping.boxes.size).toBe(0);
      expect([...grouping.ids].sort()).toEqual(["epic", "out"]);
    });
  });
});

describe("nodeState", () => {
  it("puts closed before held, and held before the flags", () => {
    expect(nodeState(node("1", { status: Status.DONE, held: true }))).toBe("done");
    expect(nodeState(node("2", { held: true, ready: true }))).toBe("held");
    expect(nodeState(node("3", { ready: true }))).toBe("ready");
    expect(nodeState(node("4", { blocked: true }))).toBe("blocked");
  });
});

describe("assigneeKindOf and isGate", () => {
  it.each([
    [AssigneeKind.AGENT, "agent", false],
    [AssigneeKind.USER, "user", true],
    // Unset is agent-eligible, not nobody's.
    [AssigneeKind.UNSPECIFIED, "agent", false],
  ] as const)("assignee kind %s is %s, gate %s", (kind, name, gate) => {
    const n = create(NodeSchema, { id: "n", assigneeKind: kind });
    expect(assigneeKindOf(n)).toBe(name);
    expect(isGate(n)).toBe(gate);
  });
});

describe("kindClass", () => {
  it.each([
    // Empty is skift's default, task.
    ["", "task"],
    ["task", "task"],
    ["bug", "bug"],
    ["spike", "spike"],
    ["chore", "chore"],
    ["research", "other"],
    // Matched exactly, as skift writes it.
    ["Bug", "other"],
  ] as const)("kind %j is %s", (kind, cls) => {
    expect(kindClass(create(NodeSchema, { id: "n", kind }))).toBe(cls);
  });
});

// console#93: "unconnected" means related to nothing drawn, and being part
// of an epic is a relationship.
describe("visibleIds: an epic and its children are never unconnected", () => {
  const all = { up: 1, down: 1, showClosed: false, showIsolated: false };
  const g = buildGraph(
    [
      node("epic"),
      node("kid", { parentId: "epic" }),
      node("donekid", { parentId: "epic", status: Status.DONE }),
      node("lone"),
      node("spent"),
      node("old1", { parentId: "spent", status: Status.DONE }),
      node("old2", { parentId: "spent", status: Status.DONE }),
      node("closedepic", { status: Status.DONE }),
      node("orphan", { parentId: "closedepic" }),
    ],
    [],
  );
  const shown = (over: Partial<Parameters<typeof visibleIds>[1]> = {}) => [...visibleIds(g, { ...all, ...over })];

  it("with nothing focused, draws an edgeless open child of a drawn epic, but not a lone edgeless node", () => {
    expect(shown()).toContain("kid");
    expect(shown()).not.toContain("lone");
  });

  it("leaves a done edgeless child out unless done nodes are shown", () => {
    expect(shown()).not.toContain("donekid");
    expect(shown({ showClosed: true })).toContain("donekid");
  });

  it("draws an open epic with no edges and an open child", () => {
    expect(shown()).toContain("epic");
  });

  it("leaves out an epic whose children are all done, unless done nodes are shown", () => {
    expect(shown()).not.toContain("spent");
    expect(shown({ showClosed: true })).toContain("spent");
  });

  it("leaves a done epic to \"show done\", and its open child with it unless it is otherwise related", () => {
    expect(shown()).not.toContain("closedepic");
    expect(shown()).not.toContain("orphan");
    expect(shown({ showClosed: true })).toEqual(expect.arrayContaining(["closedepic", "orphan"]));
  });

  it("treats an open child of a done epic as unconnected, even when the epic is drawn as a box around a sibling", () => {
    // Done epic D, open k1 (blocked by o) and k2 (no edges). With "show done"
    // off a relationship with a done node doesn't count: k2 is unconnected,
    // though grouping draws D as a box around k1. (An epic shouldn't be done
    // before its children; the user, 2026-12-12.)
    const d = buildGraph(
      [node("D", { status: Status.DONE }), node("k1", { parentId: "D" }), node("k2", { parentId: "D" }), node("o")],
      [blocks("o", "k1")],
    );
    expect([...visibleIds(d, all)].sort()).toEqual(["k1", "o"]);
  });

  it("keeps an open sub-epic of a drawn epic, whatever is under it: being in an epic is a relationship", () => {
    const n = buildGraph([node("P"), node("S", { parentId: "P" }), node("gk", { parentId: "S", status: Status.DONE })], []);
    expect([...visibleIds(n, all)].sort()).toEqual(["P", "S"]);
  });

  it("does the same with the epic focused", () => {
    const focused = shown({ focus: "epic" });
    expect(focused).toEqual(expect.arrayContaining(["epic", "kid"]));
    expect(focused).not.toContain("donekid");
    expect(shown({ focus: "spent" })).toEqual(["spent"]);
    expect(shown({ focus: "spent", showClosed: true }).sort()).toEqual(["old1", "old2", "spent"]);
  });
});

describe("childCount", () => {
  // e is an epic: two ready children, one blocked, one held, one done, one
  // dropped, and a grandchild under its first child, which isn't counted.
  const kids = [
    node("e"),
    node("k1", { parentId: "e", ready: true }),
    node("k2", { parentId: "e", ready: true }),
    node("k3", { parentId: "e", blocked: true }),
    node("k4", { parentId: "e", held: true, ready: true }),
    node("k5", { parentId: "e", status: Status.DONE }),
    node("k6", { parentId: "e", status: Status.DROPPED }),
    node("g1", { parentId: "k1", blocked: true }),
  ];
  const g = buildGraph(kids, []);

  it("counts a node's direct children by state", () => {
    expect(childCount(g, "e")).toEqual({ total: 6, byState: { ready: 2, blocked: 1, held: 1, done: 1, dropped: 1 } });
  });

  it("counts only direct children, not theirs", () => {
    expect(childCount(g, "k1")).toEqual({ total: 1, byState: { blocked: 1 } });
  });

  it("is nothing for a node with no children", () => {
    expect(childCount(g, "k2")).toBeUndefined();
  });
});

// console#111: a satisfied node (done, or dropped and not a gate) holds
// nothing up and waits on nothing; a dropped gate still blocks.
describe("satisfied nodes and dropped gates", () => {
  const dropped = { status: Status.DROPPED };
  const gate = { assigneeKind: AssigneeKind.USER };

  it("names done and dropped nodes satisfied, but not a dropped gate or an open node", () => {
    expect(satisfied(node("a", { status: Status.DONE }))).toBe(true);
    expect(satisfied(node("a", dropped))).toBe(true);
    expect(satisfied(node("a", { ...dropped, ...gate }))).toBe(false);
    expect(satisfied(node("a", { status: Status.DONE, ...gate }))).toBe(true);
    expect(satisfied(node("a"))).toBe(false);
    expect(satisfied(undefined)).toBe(false);
  });

  it("a done node holds nothing up: unblocks and waitedOnBy are empty; open, both are its dependent", () => {
    const done = buildGraph([node("a", { status: Status.DONE }), node("b")], [blocks("a", "b")]);
    expect(unblocks(done, "a")).toEqual([]);
    expect(waitedOnBy(done, "a")).toEqual([]);
    const open = buildGraph([node("a"), node("b")], [blocks("a", "b")]);
    expect(unblocks(open, "a")).toEqual(["b"]);
    expect(waitedOnBy(open, "a")).toEqual([{ id: "b", hops: 1 }]);
  });

  it("a done node waits on nothing: waitsOn is empty and its chain is itself, though an open node blocks it", () => {
    const g = buildGraph([node("x"), node("a", { status: Status.DONE })], [blocks("x", "a")]);
    expect(waitsOn(g, "a")).toEqual([]);
    expect(longestOpenChain(g, "a")).toEqual(["a"]);
  });

  it("a dropped node is satisfied as a done one is; a dropped gate keeps its lists, but finishing it unblocks nothing", () => {
    const plain = buildGraph([node("x"), node("a", dropped), node("b")], [blocks("x", "a"), blocks("a", "b")]);
    expect([unblocks(plain, "a"), waitedOnBy(plain, "a"), waitsOn(plain, "a")]).toEqual([[], [], []]);
    expect(longestOpenChain(plain, "a")).toEqual(["a"]);
    const g = buildGraph([node("x"), node("a", { ...dropped, ...gate }), node("b")], [blocks("x", "a"), blocks("a", "b")]);
    // It can never be finished.
    expect(unblocks(g, "a")).toEqual([]);
    expect(waitedOnBy(g, "a")).toEqual([{ id: "b", hops: 1 }]);
    expect(waitsOn(g, "a")).toEqual([{ id: "x", hops: 1 }]);
    expect(longestOpenChain(g, "a")).toEqual(["x", "a"]);
  });

  it("the walk goes through a dropped gate in between: listed upstream, not as a waiter downstream; not through a plain dropped node", () => {
    // a → g(dropped gate) → c, and a → d(dropped) → e
    const g = buildGraph(
      [node("a", { number: 1n }), node("g", { number: 2n, ...dropped, ...gate }), node("c", { number: 3n }), node("d", { number: 4n, ...dropped }), node("e", { number: 5n })],
      [blocks("a", "g"), blocks("g", "c"), blocks("a", "d"), blocks("d", "e")],
    );
    // Downstream the gate waits on nothing itself; what is beyond it does.
    expect(waitedOnBy(g, "a")).toEqual([{ id: "c", hops: 2 }]);
    // Upstream it is what holds c up.
    expect(waitsOn(g, "c")).toEqual([
      { id: "g", hops: 1 },
      { id: "a", hops: 2 },
    ]);
    expect(waitsOn(g, "e")).toEqual([]);
    // The dropped gate still blocks c: finishing a doesn't free it.
    expect(openBlockers(g, "c")).toEqual(["g"]);
    expect(unblocks(g, "a")).toEqual([]);
    expect(longestOpenChain(g, "c")).toEqual(["a", "g", "c"]);
  });

  it("Holding up the most counts through a dropped gate, not the gate itself, and ranks the gate", () => {
    const g = buildGraph(
      [node("a", { number: 1n }), node("g", { number: 2n, ...dropped, ...gate }), node("c", { number: 3n })],
      [blocks("a", "g"), blocks("g", "c")],
    );
    expect(mostBlocking(g)).toEqual([
      { id: "a", waiting: 1 },
      { id: "g", waiting: 1 },
    ]);
  });

  it("a dropped gate at the end of a chain waits on nothing: nothing open waits on its blocker", () => {
    const g = buildGraph([node("a"), node("g", { ...dropped, ...gate })], [blocks("a", "g")]);
    expect(waitedOnBy(g, "a")).toEqual([]);
    expect(mostBlocking(g)).toEqual([]);
    // Upstream, the gate still has its blocker.
    expect(waitsOn(g, "g")).toEqual([{ id: "a", hops: 1 }]);
  });
});

describe("foldHeld", () => {
  const held = (hops: number[]) => hops.map((h, i) => ({ id: `n${i}`, hops: h }));

  it("shows the direct neighbors, then farther rows up to the limit, and folds the rest", () => {
    // 3 direct, 27 farther: 10 shown in all, 20 folded.
    const list = held([1, 1, 1, ...Array(27).fill(2)]);
    const { shown, folded } = foldHeld(list, 10);
    expect(shown).toEqual(list.slice(0, 10));
    expect(folded).toEqual(list.slice(10));
  });

  it("shows every direct neighbor however many, folding only rows past one hop", () => {
    const list = held([...Array(14).fill(1), 2, 2, 3]);
    const { shown, folded } = foldHeld(list, 10);
    expect(shown.map((h) => h.hops)).toEqual(Array(14).fill(1));
    expect(folded.map((h) => h.hops)).toEqual([2, 2, 3]);
  });

  it("folds nothing at or within the limit", () => {
    const list = held([1, 2, 2, 3]);
    expect(foldHeld(list, 10)).toEqual({ shown: list, folded: [] });
  });

  it("never folds a single row: it is shown instead of a button for it", () => {
    const list = held([1, ...Array(10).fill(2)]);
    expect(foldHeld(list, 10)).toEqual({ shown: list, folded: [] });
  });
});

import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { CommentSchema, EdgeSchema, NodeSchema, type Edge, type Node } from "@/gen/skift/v1/skift_pb";
import { edgesToRead, nodeTextsKey, nodeTextsScope, textsToRead } from "./graph";

// The comments and results a text search reads are a query of their own
// (console#13, console#123), never part of the graph's: the canvas's read is
// the same whatever the search does, and turning Comments and Result off
// leaves only this query unwatched. The browser suite watches the requests
// themselves.
describe("the project's node texts", () => {
  it("are read under a key of their own, apart from the graph's", () => {
    expect(nodeTextsKey("console", "all")).toEqual(["skift", "node-texts", "console", "all"]);
    expect(nodeTextsKey("console", "all")).not.toContain("project-graph");
  });

  it("are keyed apart while off, so the read that was on loses its watcher and is dropped", () => {
    // A disabled query keeps its watcher and its data; only a different key
    // lets gcTime drop the read the console stopped keeping current.
    expect(nodeTextsKey("console", "off")).not.toEqual(nodeTextsKey("console", "all"));
    expect(nodeTextsKey("console", "off")).not.toEqual(nodeTextsKey("console", "done"));
  });

  it("cover every node for comments, only done nodes for Result alone, none for neither", () => {
    expect(nodeTextsScope({ comments: true, result: false })).toBe("all");
    expect(nodeTextsScope({ comments: true, result: true })).toBe("all");
    expect(nodeTextsScope({ comments: false, result: true })).toBe("done");
    expect(nodeTextsScope({ comments: false, result: false })).toBe("off");
  });
});

const node = (id: string): Node => create(NodeSchema, { id, reference: `p#${id}` });
const edge = (from: string, to: string): Edge => create(EdgeSchema, { from, to });
const ids = (ns: { id: string }[]) => ns.map((n) => n.id);
const pairs = (es: Edge[]) => es.map((e) => `${e.from}>${e.to}`);

// The incremental reads' merge steps (console#42): which nodes a read
// re-reads, and what it keeps from the last one.
describe("edgesToRead", () => {
  const prev = { nodes: [node("a"), node("b"), node("c")], edges: [edge("a", "b"), edge("b", "c"), edge("x", "c")] };

  it("re-reads nothing and keeps every edge when nothing changed", () => {
    const { read, kept } = edgesToRead({ prev, changed: new Set() }, prev.nodes);
    expect(read).toEqual([]);
    expect(pairs(kept)).toEqual(["a>b", "b>c", "x>c"]);
  });

  it("re-reads a changed node and drops its edges, which its read brings back", () => {
    const { read, kept } = edgesToRead({ prev, changed: new Set(["b"]) }, prev.nodes);
    expect(ids(read)).toEqual(["b"]);
    expect(pairs(kept)).toEqual(["x>c"]);
  });

  it("re-reads a new node", () => {
    const { read, kept } = edgesToRead({ prev, changed: new Set() }, [...prev.nodes, node("d")]);
    expect(ids(read)).toEqual(["d"]);
    expect(pairs(kept)).toHaveLength(3);
  });

  it("drops the edges of a node that is gone", () => {
    const { read, kept } = edgesToRead({ prev, changed: new Set() }, [node("a"), node("b")]);
    expect(read).toEqual([]);
    expect(pairs(kept)).toEqual(["a>b"]);
  });

  it("keeps an edge from another project's node until a node here changes", () => {
    // x is in another project: never in nodes, never gone.
    expect(pairs(edgesToRead({ prev, changed: new Set(["x"]) }, prev.nodes).kept)).toContain("x>c");
    expect(pairs(edgesToRead({ prev, changed: new Set(["c"]) }, prev.nodes).kept)).not.toContain("x>c");
  });

  it("ignores a changed node it doesn't have", () => {
    expect(edgesToRead({ prev, changed: new Set(["elsewhere"]) }, prev.nodes).read).toEqual([]);
  });
});

describe("textsToRead", () => {
  const said = (body: string) => ({ comments: [create(CommentSchema, { body })] });
  const prev = new Map([
    ["a", said("on a")],
    ["b", said("on b")],
  ]);

  it("reads every node for a first read", () => {
    const { read, kept } = textsToRead(undefined, [node("a"), node("b")]);
    expect(ids(read)).toEqual(["a", "b"]);
    expect(kept.size).toBe(0);
  });

  it("re-reads what changed or is new, keeps the rest, and leaves out a node no longer given", () => {
    const { read, kept } = textsToRead({ prev, changed: new Set(["a"]) }, [node("a"), node("c")]);
    expect(ids(read)).toEqual(["a", "c"]);
    expect([...kept.keys()]).toEqual([]);

    const again = textsToRead({ prev, changed: new Set() }, [node("a"), node("b")]);
    expect(again.read).toEqual([]);
    expect(again.kept.get("b")?.comments[0].body).toBe("on b");
  });
});

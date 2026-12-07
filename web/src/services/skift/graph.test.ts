import { describe, expect, it } from "vitest";
import { projectCommentsKey } from "./graph";

// The comments a text search reads are a query of their own (console#13),
// never part of the graph's: the canvas's read is the same whatever the
// search does, and turning comments off leaves only this query unwatched.
// The browser suite watches the requests themselves.
describe("the project's comments", () => {
  it("are read under a key of their own, apart from the graph's", () => {
    expect(projectCommentsKey("console", true)).toEqual(["skift", "project-comments", "console", "on"]);
    expect(projectCommentsKey("console", true)).not.toContain("project-graph");
  });

  it("are keyed apart while off, so the read that was on loses its watcher and is dropped", () => {
    // A disabled query keeps its watcher and its data; only a different key
    // lets gcTime drop the read the console stopped polling.
    expect(projectCommentsKey("console", false)).not.toEqual(projectCommentsKey("console", true));
  });
});

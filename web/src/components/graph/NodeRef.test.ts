import { describe, expect, it } from "vitest";
import { shortReference } from "./NodeRef";

// console#99: on a project's graph a node of that project shows as "#12";
// any other keeps its full reference.
describe("shortReference", () => {
  it("drops the page's own project", () => {
    expect(shortReference("console#12", "console")).toBe("#12");
  });

  it("keeps another project's reference whole, even one whose slug starts the same", () => {
    expect(shortReference("musaic#3", "console")).toBe("musaic#3");
    expect(shortReference("console-docs#3", "console")).toBe("console-docs#3");
  });

  it("keeps the full reference when no project is given", () => {
    expect(shortReference("console#12", undefined)).toBe("console#12");
  });
});

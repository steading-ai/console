import { describe, expect, it } from "vitest";
import { filterItems } from "./Switcher";

const items = [
  { key: "console", text: ["console", "Console"] },
  { key: "musaic", text: ["musaic", "Musaic, the music service"] },
  { key: "mill", text: ["mill", "Mill"] },
];
const keys = (q: string) => filterItems(items, q).map((i) => i.key);

describe("filterItems", () => {
  it("keeps every item, in order, for an empty or blank query", () => {
    expect(keys("")).toEqual(["console", "musaic", "mill"]);
    expect(keys("   ")).toEqual(["console", "musaic", "mill"]);
  });
  it("narrows with each character, case ignored", () => {
    expect(keys("m")).toEqual(["musaic", "mill"]);
    expect(keys("mu")).toEqual(["musaic"]);
    expect(keys("MUS")).toEqual(["musaic"]);
  });
  it("matches anywhere in the text, title included", () => {
    expect(keys("sol")).toEqual(["console"]);
    expect(keys("music service")).toEqual(["musaic"]);
  });
  it("never matches across the slug and the title", () => {
    expect(keys("console console")).toEqual([]);
    expect(keys("mill m")).toEqual([]);
  });
  it("keeps nothing when nothing matches", () => {
    expect(keys("zzz")).toEqual([]);
  });
});

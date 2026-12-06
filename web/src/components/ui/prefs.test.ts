import { describe, expect, it } from "vitest";
import { readPref, writePref, type PrefStorage } from "./prefs";

function memoryStorage(seed: Record<string, string> = {}): PrefStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

const throwing: PrefStorage = {
  getItem: () => {
    throw new DOMException("denied", "SecurityError");
  },
  setItem: () => {
    throw new DOMException("full", "QuotaExceededError");
  },
};

describe("readPref", () => {
  it("returns the default when nothing is stored", () => {
    expect(readPref(memoryStorage(), "steading.x", 320)).toBe(320);
  });

  it.each([
    ["a boolean", true, false],
    ["a number", 280, 448],
    ["a string array", [] as string[], ["description", "comments"]],
  ])("round-trips %s", (_, fallback, value) => {
    const s = memoryStorage();
    writePref(s, "steading.x", value);
    expect(readPref(s, "steading.x", fallback)).toEqual(value);
  });

  it("returns the default when the stored value is not valid JSON", () => {
    expect(readPref(memoryStorage({ "steading.x": "{nope" }), "steading.x", 320)).toBe(320);
  });

  it("returns the default when the stored value is the wrong kind", () => {
    const s = memoryStorage({ "steading.n": '"wide"', "steading.list": "{}", "steading.flag": "null" });
    expect(readPref(s, "steading.n", 320)).toBe(320);
    expect(readPref(s, "steading.list", ["a"])).toEqual(["a"]);
    expect(readPref(s, "steading.flag", false)).toBe(false);
  });

  it('reads the old "1" and "0" booleans as true and false', () => {
    const s = memoryStorage({ "steading.sidebar": "1", "steading.assistant": "0" });
    expect(readPref(s, "steading.sidebar", false)).toBe(true);
    expect(readPref(s, "steading.assistant", true)).toBe(false);
  });

  it('does not read "1" as true where a number is expected', () => {
    expect(readPref(memoryStorage({ "steading.n": "1" }), "steading.n", 320)).toBe(1);
  });

  it("returns the default and does not throw when storage is unavailable", () => {
    expect(readPref(throwing, "steading.x", 320)).toBe(320);
    expect(readPref(undefined, "steading.x", true)).toBe(true);
  });
});

describe("writePref", () => {
  it("stores JSON", () => {
    const s = memoryStorage();
    writePref(s, "steading.sections", ["comments"]);
    expect(s.data["steading.sections"]).toBe('["comments"]');
  });

  it("does not throw when storage is unavailable", () => {
    expect(() => writePref(throwing, "steading.x", 1)).not.toThrow();
    expect(() => writePref(undefined, "steading.x", 1)).not.toThrow();
  });
});

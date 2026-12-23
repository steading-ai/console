import { describe, expect, it } from "vitest";
import { CHIP_GAP, GROUP_CHROME, MORE_WIDTH, fitChips } from "./chipFit";

describe("fitChips", () => {
  const three = [50, 50, 50];
  const all = 150 + 2 * CHIP_GAP;

  it("shows every chip when they fit exactly, with no room kept for +N more", () => {
    expect(fitChips(three, false, all)).toBe(3);
  });

  it("a pixel short, keeps room for +N more", () => {
    expect(fitChips(three, false, all - 1)).toBe(1);
    expect(fitChips([50, 50, 90], false, 100 + 2 * CHIP_GAP + MORE_WIDTH)).toBe(2);
    expect(fitChips([50, 50, 90], false, 100 + 2 * CHIP_GAP + MORE_WIDTH - 1)).toBe(1);
  });

  it("counts the labels' rectangle", () => {
    expect(fitChips(three, true, all)).toBe(1);
    expect(fitChips(three, true, all + GROUP_CHROME)).toBe(3);
  });

  it("always shows one chip, however narrow the line", () => {
    expect(fitChips([200, 50], false, 80)).toBe(1);
  });

  it("shows none of none", () => {
    expect(fitChips([], false, 100)).toBe(0);
  });
});

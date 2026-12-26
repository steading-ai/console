import { describe, expect, it } from "vitest";
import { CHIP_GAP, GROUP_CHROME, MORE_WIDTH, fitChips } from "./chipFit";

describe("fitChips", () => {
  const three = [50, 50, 50];
  const all = 150 + 2 * CHIP_GAP;

  it("shows every chip when they fit exactly, with no room kept for +N more", () => {
    expect(fitChips(three, undefined, all)).toBe(3);
  });

  it("a pixel short, keeps room for +N more", () => {
    expect(fitChips(three, undefined, all - 1)).toBe(1);
    expect(fitChips([50, 50, 90], undefined, 100 + 2 * CHIP_GAP + MORE_WIDTH)).toBe(2);
    expect(fitChips([50, 50, 90], undefined, 100 + 2 * CHIP_GAP + MORE_WIDTH - 1)).toBe(1);
  });

  it("counts the labels' rectangle", () => {
    expect(fitChips(three, 0, all)).toBe(1);
    expect(fitChips(three, 0, all + GROUP_CHROME)).toBe(3);
  });

  it("counts the rectangle only once a label in it shows", () => {
    // One chip before it: that chip fits without the rectangle's share.
    const one = 50 + CHIP_GAP + MORE_WIDTH;
    const wide = [50, 50, 90];
    expect(fitChips(wide, 1, one)).toBe(1);
    expect(fitChips(wide, 1, one + 50 + CHIP_GAP)).toBe(1);
    expect(fitChips(wide, 1, one + 50 + CHIP_GAP + GROUP_CHROME)).toBe(2);
    expect(fitChips(three, 1, all + GROUP_CHROME)).toBe(3);
  });

  it("always shows one chip, however narrow the line", () => {
    expect(fitChips([200, 50], undefined, 80)).toBe(1);
  });

  it("shows none of none", () => {
    expect(fitChips([], undefined, 100)).toBe(0);
  });
});

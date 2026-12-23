// How many of Find's chips fit on its title line. Pure, so the rule is
// tested without a browser; FindChips measures and draws them.

// Between chips, and between the chips and "+N more": Tailwind's gap-1.
export const CHIP_GAP = 4;
// What the rectangle around several labels adds: its border and side padding.
export const GROUP_CHROME = 6;
// Kept for the "+N more" button: Tailwind's w-14.
export const MORE_WIDTH = 56;

// The number of leading chips shown in `available` pixels: all of them if
// they fit, else as many as leave room for "+N more". Never none: a lone
// chip too wide for the line is cut short instead. `grouped` says the first
// chips sit in the labels' rectangle.
export function fitChips(widths: readonly number[], grouped: boolean, available: number): number {
  let used = grouped ? GROUP_CHROME : 0;
  let shown = 0;
  widths.forEach((w, i) => {
    used += w + (i > 0 ? CHIP_GAP : 0);
    if (used + CHIP_GAP + MORE_WIDTH <= available) shown = i + 1;
  });
  return used <= available ? widths.length : Math.max(1, shown);
}

import { describe, expect, it } from "vitest";
import { PANEL_DEFAULT, PANEL_MIN, clampPanel, panelMax, shownWidth } from "./panelWidth";

describe("panel width", () => {
  it("holds a width between the minimum and half the viewport", () => {
    expect(clampPanel(100, 1600)).toBe(PANEL_MIN);
    expect(clampPanel(500, 1600)).toBe(500);
    expect(clampPanel(1200, 1600)).toBe(800);
  });

  it("never lets the maximum fall below the minimum", () => {
    expect(panelMax(400)).toBe(PANEL_MIN);
    expect(clampPanel(600, 400)).toBe(PANEL_MIN);
  });

  it("shows the default until the panel is dragged, and when snapped back", () => {
    expect(shownWidth(0, true, 1600)).toBe(PANEL_DEFAULT);
    expect(shownWidth(520, false, 1600)).toBe(PANEL_DEFAULT);
  });

  it("shows the dragged width when expanded to it, held to a smaller viewport", () => {
    expect(shownWidth(520, true, 1600)).toBe(520);
    expect(shownWidth(520, true, 900)).toBe(450);
  });
});

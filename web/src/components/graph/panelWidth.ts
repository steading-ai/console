// The project graph's side panel width (console#36): the default, the
// limits a drag is held to, and which width shows. Pure, so the rules are
// tested without a browser; PanelFrame draws them.

// The panel's width before anyone drags it: Tailwind's w-80.
export const PANEL_DEFAULT = 320;
// The narrowest it may be dragged to.
export const PANEL_MIN = 280;

// The widest it may be: half the viewport, and never below the minimum.
export const panelMax = (viewport: number): number => Math.max(PANEL_MIN, Math.floor(viewport / 2));

// A width held to the limits for this viewport.
export const clampPanel = (width: number, viewport: number): number => Math.round(Math.min(panelMax(viewport), Math.max(PANEL_MIN, width)));

// The width shown: the dragged width when there is one and the panel is
// expanded to it, held to the limits (the window may have shrunk since);
// otherwise the default. `dragged` is 0 until the panel is first dragged.
export function shownWidth(dragged: number, expanded: boolean, viewport: number): number {
  return dragged > 0 && expanded ? clampPanel(dragged, viewport) : clampPanel(PANEL_DEFAULT, viewport);
}

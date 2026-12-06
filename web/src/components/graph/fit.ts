// Fit padding that keeps the canvas's overlays clear of the graph.
//
// The legend, the minimap and the zoom controls are drawn over the canvas,
// so a fit with the same padding on every side can put cards under them.
// Each overlay is taken to hug the edge it is nearer, top or bottom, and
// that side's padding grows to clear its far side. Clearing a whole band,
// not just the overlay's corner, is what React Flow's per-side padding can
// express; it costs a little height and never hides a card.

export interface Rect {
  top: number;
  bottom: number;
}

type Px = `${number}px`;

// React Flow's per-side fit padding, in pixels.
export interface FitPadding {
  top: Px;
  right: Px;
  bottom: Px;
  left: Px;
}

// The padding every side gets, overlays or not.
export const FIT_MARGIN = 24;

export function fitPadding(canvas: Rect, overlays: Rect[]): FitPadding {
  let top = FIT_MARGIN;
  let bottom = FIT_MARGIN;
  const middle = (canvas.top + canvas.bottom) / 2;
  for (const o of overlays) {
    if (o.bottom <= o.top) continue; // not laid out, or hidden
    if ((o.top + o.bottom) / 2 < middle) top = Math.max(top, o.bottom - canvas.top + FIT_MARGIN);
    else bottom = Math.max(bottom, canvas.bottom - o.top + FIT_MARGIN);
  }
  const px = (n: number): Px => `${Math.ceil(n)}px`;
  return { top: px(top), right: px(FIT_MARGIN), bottom: px(bottom), left: px(FIT_MARGIN) };
}

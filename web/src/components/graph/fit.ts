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

// Keeping the user's place across a relayout (console#63). A refresh that
// changes the graph's shape (a node added, an edge removed) can move every
// card: ELK lays the whole graph out again, and splitting one connected
// component repacks them all. If the camera is where the last automatic
// fit left it, the canvas simply fits again. If the user has moved it, one
// card is kept where it is on screen: the focused node, or else the card
// nearest the middle of the view. The rest may move; that one does not.

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface Point2 {
  x: number;
  y: number;
}

// A placed node: position relative to its box (or the canvas) and size.
export interface PlacedNode {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

// A rectangle on the canvas.
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

// What a hits fit frames (console#65, console#82): every hit, stretched up
// to the top of the nearest drawn box it sits in, so that box's header
// isn't left under the legend above the hits. Up only, and only the nearest
// box: taking in a box's whole header band, or every box around it, could
// pull a hit at the far end of a wide or deep epic so far out that it
// can't be read. (Locating the epic itself frames all of it.) `abs` gives
// each node's canvas position; `size` its width and height. With
// `stretch` false, the hits alone: what the canvas falls back to when the
// stretch would zoom out too far (useFitClear).
export function hitsBounds(
  ids: readonly string[],
  abs: Map<string, Point2>,
  size: (id: string) => { width: number; height: number },
  inBox: Map<string, string> | undefined,
  stretch = true,
): Bounds | undefined {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const id of ids) {
    const at = abs.get(id);
    if (!at) continue;
    const { width, height } = size(id);
    left = Math.min(left, at.x);
    right = Math.max(right, at.x + width);
    bottom = Math.max(bottom, at.y + height);
    // The nearest box drawn around it: its top, over the hit's own width.
    let boxTop: number | undefined;
    for (let box = stretch ? inBox?.get(id) : undefined, hops = 0; box && boxTop === undefined && hops < 64; box = inBox?.get(box), hops++) {
      boxTop = abs.get(box)?.y;
    }
    top = Math.min(top, at.y, boxTop ?? at.y);
  }
  return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

// Whether two viewports are the same camera, to within half a pixel and a
// hair of zoom: how "the user hasn't touched it since the last fit" is told.
export function sameViewport(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 1e-3;
}

// Each node's position on the canvas, adding up the boxes it sits in.
export function absolutePositions(positions: Record<string, PlacedNode>, inBox?: Map<string, string>): Map<string, Point2> {
  const out = new Map<string, Point2>();
  const at = (id: string, seen: Set<string>): Point2 | undefined => {
    const known = out.get(id);
    if (known) return known;
    const p = positions[id];
    if (!p || seen.has(id)) return undefined;
    seen.add(id);
    const parent = inBox?.get(id);
    const base = parent ? at(parent, seen) : undefined;
    const abs = { x: p.x + (base?.x ?? 0), y: p.y + (base?.y ?? 0) };
    out.set(id, abs);
    return abs;
  };
  for (const id of Object.keys(positions)) at(id, new Set());
  return out;
}

// The node to keep in place: the focus when it is drawn before and after,
// else the candidate drawn before and after whose old center is nearest
// `center` (canvas coordinates). `size` gives a node's width and height.
export function chooseAnchor(
  before: Map<string, Point2>,
  after: Map<string, Point2>,
  candidates: Iterable<string>,
  center: Point2,
  size: (id: string) => { width: number; height: number },
  focus?: string,
): string | undefined {
  if (focus && before.has(focus) && after.has(focus)) return focus;
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const id of candidates) {
    const p = before.get(id);
    if (!p || !after.has(id)) continue;
    const { width, height } = size(id);
    const d = Math.hypot(p.x + width / 2 - center.x, p.y + height / 2 - center.y);
    if (d < bestDistance) [best, bestDistance] = [id, d];
  }
  return best;
}

// The viewport that keeps `anchor` at the same place on screen after it
// moves from `before` to `after` on the canvas. Zoom is unchanged.
export function anchoredViewport(viewport: Viewport, before: Point2, after: Point2): Viewport {
  return {
    x: viewport.x - (after.x - before.x) * viewport.zoom,
    y: viewport.y - (after.y - before.y) * viewport.zoom,
    zoom: viewport.zoom,
  };
}

// The filter's results list (console#64) reads like the canvas: top to
// bottom, then left to right. Nodes whose tops are within `rowHeight` of the
// first node of a row share that row, so cards ELK puts a few pixels apart
// still read as one line.
export function readingOrder(positions: Map<string, Point2>, rowHeight: number): string[] {
  const byY = [...positions].sort(([a, p], [b, q]) => p.y - q.y || p.x - q.x || (a < b ? -1 : a > b ? 1 : 0));
  const out: string[] = [];
  let row: [string, Point2][] = [];
  const flush = () => {
    row.sort(([a, p], [b, q]) => p.x - q.x || p.y - q.y || (a < b ? -1 : a > b ? 1 : 0));
    for (const [id] of row) out.push(id);
    row = [];
  };
  for (const entry of byY) {
    if (row.length > 0 && entry[1].y - row[0][1].y >= rowHeight) flush();
    row.push(entry);
  }
  flush();
  return out;
}

// Where to center the camera to locate a node (console#64), in canvas
// coordinates: its middle, on each axis where it fits in the view at
// `zoom` with `margin` screen pixels to spare. On an axis where it doesn't
// (a large epic box), its start is kept `margin` in from the view's edge
// instead, so its name, at its top left, is in view.
export function locateCenter(at: Point2, size: { width: number; height: number }, view: { width: number; height: number }, zoom: number, margin: number): Point2 {
  const axis = (start: number, length: number, room: number) =>
    length * zoom <= room - 2 * margin ? start + length / 2 : start + (room / 2 - margin) / zoom;
  return { x: axis(at.x, size.width, view.width), y: axis(at.y, size.height, view.height) };
}

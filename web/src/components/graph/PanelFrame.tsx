import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { usePref } from "@/components/ui/prefs";
import { cn } from "@/components/ui/cn";
import { PANEL_MIN, clampPanel, panelMax, shownWidth } from "./panelWidth";

// The side panel's width as this device keeps it (console#36, ADR-005):
// the last width it was dragged to (0 until it has been), and whether the
// panel is expanded to that width or snapped back to the default.
export interface PanelWidth {
  width: number;
  dragged: number;
  expanded: boolean;
  viewport: number;
  resize: (width: number) => void;
  toggle: () => void;
  // The snap tab, which sits over the canvas: the canvas's fits keep clear
  // of it, as of the legend.
  tabRef: RefObject<HTMLButtonElement | null>;
}

export function usePanelWidth(): PanelWidth {
  const [dragged, setDragged] = usePref<number>("steading.graph.panel.width", 0);
  const [expanded, setExpanded] = usePref<boolean>("steading.graph.panel.expanded", true);
  const [viewport, setViewport] = useState(() => (typeof window === "undefined" ? 1280 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const tabRef = useRef<HTMLButtonElement>(null);
  return {
    width: shownWidth(dragged, expanded, viewport),
    dragged,
    expanded,
    viewport,
    // A drag or an arrow key sets the width and expands the panel to it.
    resize: (w) => {
      setDragged(clampPanel(w, viewport));
      setExpanded(true);
    },
    // Snap to the default width, or back out to the dragged one. Nothing
    // to snap between until the panel has been dragged.
    toggle: () => {
      if (dragged > 0) setExpanded((e) => !e);
    },
    tabRef,
  };
}

// How far the pointer must move before a press on the handle is a drag, so
// a double-click's twitch doesn't set a width.
const DRAG_START = 3;
// Arrow keys move the border this far; with Shift, further.
const KEY_STEP = 16;
const KEY_STEP_BIG = 64;

// The panel at its width, with a handle on its left border to drag and a
// tab to snap between the default and the dragged width. Both sit outside
// the panel's scroll container, so its scrolling neither clips nor moves
// them. Hidden below md, as the panel is.
export function PanelFrame({ panel, children }: { panel: PanelWidth; children: ReactNode }) {
  const { width, dragged, expanded, viewport, resize, toggle, tabRef } = panel;
  const drag = useRef<{ x: number; width: number; moving: boolean } | null>(null);
  // A press on the handle is a resize and nothing else: left to the
  // browser, it could also start a text selection or a native drag and
  // drop (Chrome then drags a link's globe icon after the pointer and the
  // resize never happens). So its default is cancelled, and the page takes
  // no text selection until the press ends. Focus is still given, as the
  // cancelled default would have.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("panel-resizing");
    drag.current = { x: e.clientX, width, moving: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    // The panel is on the right: moving its left border left widens it.
    const dx = d.x - e.clientX;
    if (!d.moving && Math.abs(dx) < DRAG_START) return;
    d.moving = true;
    resize(d.width + dx);
  };
  const endDrag = () => {
    drag.current = null;
    document.documentElement.classList.remove("panel-resizing");
  };
  // Should the page be left mid-press (an unmount), it isn't left
  // unselectable.
  useEffect(() => () => document.documentElement.classList.remove("panel-resizing"), []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
    const to =
      e.key === "ArrowLeft" ? width + step : e.key === "ArrowRight" ? width - step : e.key === "Home" ? PANEL_MIN : e.key === "End" ? panelMax(viewport) : undefined;
    if (to === undefined) return;
    e.preventDefault();
    resize(to);
  };
  const tabLabel = expanded ? "Snap the panel to its default width" : "Restore the panel to the width you dragged it to";
  return (
    <div data-testid="graph-panel-frame" className="relative hidden shrink-0 md:block" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Panel width"
        aria-controls="graph-panel"
        aria-valuenow={width}
        aria-valuemin={PANEL_MIN}
        aria-valuemax={panelMax(viewport)}
        tabIndex={0}
        data-testid="panel-resize"
        title="Drag to resize the panel; double-click to snap between the default width and yours"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={toggle}
        onDragStart={(e) => e.preventDefault()}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 -left-1 z-30 w-2 cursor-col-resize touch-none outline-none hover:bg-accent/30 focus-visible:bg-accent/50"
      />
      {/* Once there is a dragged width to go back to. Over the canvas, at
          the panel's top-left edge; its name stays the same and
          aria-pressed says which width shows. */}
      {dragged > 0 && (
        <button
          ref={tabRef}
          type="button"
          data-testid="panel-snap"
          aria-pressed={expanded}
          aria-label="Your panel width"
          title={tabLabel}
          onClick={toggle}
          className="absolute top-2 right-full z-30 flex items-center rounded-l-md border border-r-0 border-border bg-surface px-1 py-1.5 text-muted shadow-sm hover:text-text"
        >
          {expanded ? <ChevronsRight className="size-3.5" /> : <ChevronsLeft className="size-3.5" />}
        </button>
      )}
      {children}
    </div>
  );
}

import { useEffect, useId, useRef, useState, type ComponentType, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui/cn";

// What a nav item may offer beyond its own page: a list of places under
// it (Projects: each project). The content is rendered only while shown,
// so whatever it reads is read only then. onDone closes it, for content
// that navigates.
export type NavMore = ComponentType<{ onDone: () => void }>;

export interface NavEntry {
  to: "/" | "/inbox" | "/projects" | "/runs" | "/workflows" | "/workers" | "/settings";
  label: string;
  icon: LucideIcon;
  count?: number;
  more?: NavMore;
}

// The pause before a resting pointer opens the flyout, as the canvas's
// popovers wait; and the grace after it leaves, so it can cross the gap
// into the flyout.
const OPEN_DELAY = 300;
const CLOSE_DELAY = 200;

// Hover is a mouse's or a pen's: a tap on a touch screen also fires enter
// events, and must not open a flyout under the finger.
const canHover = (e: PointerEvent) =>
  e.pointerType !== "touch" && (typeof window.matchMedia !== "function" || window.matchMedia("(hover: hover)").matches);

// A click that opens a link elsewhere (a new tab or window) leaves this
// page as it is.
export const plainClick = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

// The links in a flyout or an expanded list, in order: what the arrow
// keys move through.
const links = (el: HTMLElement | null): HTMLElement[] => [...(el?.querySelectorAll<HTMLElement>("a[href]") ?? [])];

// One nav item. With `more`, on a desktop rail it opens a flyout beside
// the sidebar when the pointer rests on it, or when it has focus and
// ArrowRight is pressed; Escape (or ArrowLeft) closes it and returns focus
// to the item, and focus or a click going anywhere else closes it. In the
// phone's nav sheet, where there is no hover, a chevron beside it shows
// the same content inline under it. Clicking the item itself still goes
// to its page. While the item's own page is open, the content is not
// offered: that page already shows it.
//
// onNavigate is called when a plain click on the item or in its content
// goes somewhere: the phone's sheet closes then.
export function NavItem({ entry, collapsed, sheet, onNavigate }: { entry: NavEntry; collapsed: boolean; sheet: boolean; onNavigate?: () => void }) {
  const { to, label, icon: Icon, count } = entry;
  const { pathname } = useLocation();
  // "/projects/" and "/Projects" are the same page as "/projects", as the
  // router matches them.
  const More = (pathname.replace(/\/+$/, "").toLowerCase() || "/") === to ? undefined : entry.more;
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLAnchorElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  // Focus goes to the first link once the content has rendered it (it may
  // still be loading): set by a keyboard open, dropped by any close.
  const focusFirst = useRef(false);

  const hide = (now: boolean) => {
    window.clearTimeout(timer.current);
    if (now) {
      focusFirst.current = false;
      setOpen(false);
    } else
      timer.current = window.setTimeout(() => {
        focusFirst.current = false;
        setOpen(false);
      }, CLOSE_DELAY);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // The sheet and the rail are one sidebar: switching between them drops
  // whatever was open in the other. A new page drops it too, and any open
  // still pending: it was asked for on the page left behind.
  useEffect(() => hide(true), [sheet, pathname]);

  const place = () => {
    const r = item.current?.getBoundingClientRect();
    const rail = wrap.current?.closest("aside")?.getBoundingClientRect();
    if (!r) return;
    setPos({ left: (rail?.right ?? r.right) + 4, top: r.top - 4 });
  };
  const show = (now: boolean) => {
    window.clearTimeout(timer.current);
    if (now) {
      place();
      setOpen(true);
    } else
      timer.current = window.setTimeout(() => {
        place();
        setOpen(true);
      }, OPEN_DELAY);
  };
  const back = () => {
    hide(true);
    item.current?.focus();
  };
  // Content went somewhere: close, and let the sheet close too.
  const done = () => {
    hide(true);
    onNavigate?.();
  };

  // Content that loads after the open still gets the keyboard's focus,
  // unless the flyout closed (focus moved on) first.
  useEffect(() => {
    if (!open || !focusFirst.current || !panel.current) return;
    const tryFocus = () => {
      if (!focusFirst.current) return true;
      const first = links(panel.current)[0];
      if (!first) return false;
      focusFirst.current = false;
      first.focus();
      return true;
    };
    if (tryFocus()) return;
    const watch = new MutationObserver(() => tryFocus() && watch.disconnect());
    watch.observe(panel.current, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [open]);

  const flyout = !!More && !sheet;

  const onItemKey = (e: KeyboardEvent) => {
    if (!flyout || e.key !== "ArrowRight") return;
    e.preventDefault();
    focusFirst.current = true;
    show(true);
  };
  const onItemClick = (e: MouseEvent) => {
    if (plainClick(e)) onNavigate?.();
  };
  const onPanelKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "ArrowLeft") {
      // Marked as used, so a page's own Escape leaves it.
      e.preventDefault();
      back();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = links(e.currentTarget as HTMLElement);
    if (!all.length) return;
    const at = all.indexOf(document.activeElement as HTMLElement);
    const by = e.key === "ArrowDown" ? 1 : -1;
    all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length].focus();
  };
  // Escape on the item itself closes a flyout the pointer opened.
  const onWrapKey = (e: KeyboardEvent) => {
    if (open && e.key === "Escape" && e.target === item.current) {
      e.preventDefault();
      hide(true);
    }
  };
  // Focus moving out of the item and its flyout together (Tab past the
  // last link, Shift+Tab past the item, a click elsewhere) closes it. A
  // press inside the flyout keeps focus in it: the panel takes focus
  // itself (tabIndex -1) when what was pressed does not, as a dimmed row
  // does, and as a link does in Safari.
  const onBlur = (e: FocusEvent) => {
    if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) hide(true);
  };

  return (
    <div
      ref={wrap}
      onPointerEnter={flyout ? (e) => canHover(e) && show(false) : undefined}
      onPointerLeave={flyout ? (e) => canHover(e) && hide(false) : undefined}
      onKeyDown={flyout ? onWrapKey : undefined}
      onBlur={flyout ? onBlur : undefined}
    >
      <div className="flex items-center">
        <Link
          ref={item}
          to={to}
          // The flyout says what the item is; a native tooltip would cover it.
          title={flyout ? undefined : label}
          aria-label={collapsed ? label : undefined}
          aria-expanded={flyout ? open : undefined}
          aria-controls={flyout && open ? id : undefined}
          // What handles Escape itself is marked data-escape-first, so an
          // open popover elsewhere leaves that Escape to it (HoverCard): the
          // item while its flyout is open, and either panel. The sheet's
          // chevron has no Escape of its own, and isn't.
          data-escape-first={flyout && open ? "" : undefined}
          onKeyDown={onItemKey}
          onClick={onItemClick}
          className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-muted hover:bg-surface-2 hover:text-text", collapsed && "justify-center px-0")}
          activeProps={{ className: "bg-surface-2 text-text" }}
          activeOptions={{ exact: to === "/" }}
        >
          <Icon className="size-4 shrink-0" />
          {!collapsed && <span className="flex-1 truncate">{label}</span>}
          {!collapsed && count !== undefined && <span className="rounded-sm bg-surface-3 px-1.5 text-[10px] text-muted mono">{count}</span>}
        </Link>
        {More && sheet && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-label={`${open ? "Hide" : "Show"} ${label.toLowerCase()}`}
            className="ml-0.5 rounded-md p-1.5 text-faint hover:bg-surface-2 hover:text-text"
          >
            <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
          </button>
        )}
      </div>
      {More && open && sheet && (
        <div id={id} role="group" aria-label={label} ref={panel} onKeyDown={onPanelKey} data-escape-first="" className="mt-0.5 mb-1 ml-6 border-l border-border pl-2">
          <More onDone={done} />
        </div>
      )}
      {More && open && !sheet && (
        // Fixed, and still inside the item in the DOM, so Tab runs from the
        // item through the flyout's links and on to the next item.
        <div
          id={id}
          ref={panel}
          role="group"
          aria-label={label}
          onKeyDown={onPanelKey}
          data-escape-first=""
          data-testid="nav-flyout"
          tabIndex={-1}
          className="fixed z-50 outline-none flex w-72 flex-col rounded-md border border-border-strong bg-surface p-1 text-xs shadow-xl"
          style={{ left: pos.left, top: pos.top, maxHeight: `calc(100vh - ${pos.top}px - 8px)` }}
        >
          <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-faint">{label}</div>
          <div className="min-h-0 overflow-y-auto">
            <More onDone={done} />
          </div>
        </div>
      )}
    </div>
  );
}

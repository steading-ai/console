import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { ChevronRight } from "lucide-react";
import { readPref, usePref } from "@/components/ui/prefs";
import { cn } from "@/components/ui/cn";

// Which side-panel sections are folded away (console#52). One per-device
// preference (ADR-005) holds the set, by section kind, not by node: fold
// Description and it stays folded as the focus moves, and after a reload.
// It is how this device likes to read, never what the address names, so
// it stays out of the URL.
const KEY = "steading.graph.collapsedSections";

interface Collapsed {
  isCollapsed: (id: string) => boolean;
  toggle: (id: string) => void;
}

const CollapsedContext = createContext<Collapsed>({ isCollapsed: () => false, toggle: () => {} });

// The set as stored now, ids only. Another tab may have changed it since
// this one read it, so a toggle starts from here, not from its own copy.
function stored(): string[] {
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
  } catch {
    storage = undefined;
  }
  return readPref<string[]>(storage, KEY, []).filter((x) => typeof x === "string");
}

export function CollapsedSections({ children }: { children: ReactNode }) {
  const [raw, setIds] = usePref<string[]>(KEY, []);
  const ids = useMemo(() => raw.filter((x) => typeof x === "string"), [raw]);
  // Another tab folded or unfolded something: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // A null key: another tab cleared storage.
      if (e.key === KEY || e.key === null) setIds(stored());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [setIds]);
  const toggle = useCallback(
    (id: string) =>
      setIds(() => {
        const now = stored();
        return now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      }),
    [setIds],
  );
  const value = useMemo(() => ({ isCollapsed: (id: string) => ids.includes(id), toggle }), [ids, toggle]);
  return <CollapsedContext.Provider value={value}>{children}</CollapsedContext.Provider>;
}

export function useCollapsed(id: string): [boolean, () => void] {
  const { isCollapsed, toggle } = useContext(CollapsedContext);
  return [isCollapsed(id), () => toggle(id)];
}

// A section heading's toggle: a button inside its h2 (the h2 stays a
// heading), naming the body it shows or hides.
export function CollapseToggle({
  collapsed,
  onToggle,
  controls,
  className,
  testId = "section-toggle",
  children,
}: {
  collapsed: boolean;
  onToggle: () => void;
  controls: string;
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={!collapsed}
      aria-controls={controls}
      onClick={onToggle}
      className={cn("flex w-full items-center gap-1 text-left hover:text-text", className)}
    >
      <ChevronRight aria-hidden className={cn("size-3 shrink-0 transition-transform motion-reduce:transition-none", !collapsed && "rotate-90")} />
      {children}
    </button>
  );
}

// A folded body stays findable: hidden "until-found", so the browser's
// find-in-page still searches it and, on a match, fires beforematch, which
// unfolds it. (React's types don't know that value yet, so it is set here.)
export function useFoldedBody(ref: RefObject<HTMLElement | null>, collapsed: boolean, unfold: () => void) {
  const unfoldRef = useRef(unfold);
  unfoldRef.current = unfold;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (collapsed) el.setAttribute("hidden", "until-found");
    else el.removeAttribute("hidden");
  }, [ref, collapsed]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Only a match in this element itself: beforematch bubbles, and one
    // from a hidden element nested inside (a chip past a filter group's
    // cutoff, console#76) is that element's to answer. A match inside this
    // one fires here too, aimed at it.
    const onMatch = (e: Event) => {
      if (e.target === el) unfoldRef.current();
    };
    el.addEventListener("beforematch", onMatch);
    return () => el.removeEventListener("beforematch", onMatch);
  }, [ref]);
}

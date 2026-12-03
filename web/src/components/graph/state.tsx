import { Ban, Check, Circle, CircleDashed, Lock, Pause, Play, type LucideIcon } from "lucide-react";
import type { NodeState } from "@/domain/graph";
import { cn } from "@/components/ui/cn";

// How each skift state is drawn: a color (the --color-state-* tokens in
// styles.css) and an icon, so no state is told apart by color alone. `fill`
// colors shapes such as the card's edge bar, `tint` is the faint wash behind
// a card that carries the color when the graph is zoomed out, and `label`
// colors text and icons. dropped has a lighter label than fill: see
// styles.css.
export const stateStyle: Record<NodeState, { fill: string; tint: string; label: string; icon: LucideIcon }> = {
  ready: { fill: "bg-state-ready", tint: "bg-state-ready/12", label: "text-state-ready", icon: Circle },
  claimed: { fill: "bg-state-claimed", tint: "bg-state-claimed/12", label: "text-state-claimed", icon: Play },
  held: { fill: "bg-state-held", tint: "bg-state-held/12", label: "text-state-held", icon: Pause },
  blocked: { fill: "bg-state-blocked", tint: "bg-state-blocked/12", label: "text-state-blocked", icon: Lock },
  open: { fill: "bg-state-open", tint: "bg-state-open/12", label: "text-state-open", icon: CircleDashed },
  done: { fill: "bg-state-done", tint: "bg-state-done/12", label: "text-state-done", icon: Check },
  dropped: { fill: "bg-state-dropped", tint: "bg-state-dropped/12", label: "text-state-dropped-text", icon: Ban },
};

// The state's icon in its color. data-state names the state for tests and
// for anyone inspecting the page; the accessible name is the state word.
export function StateIcon({ state, className }: { state: NodeState; className?: string }) {
  const { icon: Icon, label } = stateStyle[state];
  return <Icon data-state={state} aria-label={state} strokeWidth={2.5} className={cn("h-3 w-3 shrink-0", label, className)} />;
}

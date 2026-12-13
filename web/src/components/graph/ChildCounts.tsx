import { nodeStates, type ChildCount } from "@/domain/graph";
import { cn } from "@/components/ui/cn";
import { StateIcon } from "./state";

// A node's children counted by state (console#59, console#104): "N
// children", then every state as its icon and how many children are in it,
// in the whole project summary's order. The same seven every time, so they
// read at a glance; a zero is faint. The states have a line of their own,
// so the seven never wrap partway in a narrow panel. The icon is the
// state's name to a screen reader, and on hover. The popover and the focused node's panel
// both show it, so the two can't drift.
export function ChildCounts({ counts, testId, className }: { counts: ChildCount; testId: string; className?: string }) {
  return (
    <div data-testid={testId} className={cn("flex flex-col gap-1 text-[11px]", className)}>
      <span className="text-muted">
        {counts.total} {counts.total === 1 ? "child" : "children"}
      </span>
      <div data-testid={`${testId}-states`} className="flex items-center gap-x-3 whitespace-nowrap">
        {nodeStates.map((s) => {
          const n = counts.byState[s] ?? 0;
          return (
            <span key={s} data-testid={`${testId}-state`} data-state={s} title={s} className={cn("flex items-center gap-1.5", n === 0 && "opacity-40")}>
              <StateIcon state={s} />
              <span className="mono text-text">{n}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Home, Inbox, FolderKanban, Play, Cpu, Settings, Workflow, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { inbox } from "@/routes/inbox";
import { count } from "@/domain/attention";
import { useTransports } from "@/routes/__root";
import { useMillWatchState } from "@/services/mill/watch";
import { DEFAULT_STATUSES, TERMINAL, statusOptions } from "@/services/mill/queries";
import { useSkiftWatchState } from "@/services/skift/watch";

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const transports = useTransports();
  const { stale: millStale, resynced: millResynced } = useMillWatchState();
  const millStatus = millResynced ? "resynced" : millStale ? "stale" : "ok";
  // skift's reachability is its stream's: live, or reconnecting.
  const skiftWatch = useSkiftWatchState();
  const skiftStatus = skiftWatch.stale
    ? skiftWatch.ready
      ? "reconnecting"
      : "unreachable"
    : skiftWatch.resynced
      ? "resynced"
      : skiftWatch.ready
        ? "ok"
        : "connecting";
  const status = useQuery(statusOptions(transports.mill, { statuses: DEFAULT_STATUSES }));
  const runsMoving = (status.data?.runs ?? []).filter((r) => r.run && !TERMINAL.has(r.run.status)).length;

  const nav = [
    { to: "/", label: "Home", icon: Home },
    { to: "/inbox", label: "Inbox", icon: Inbox, count: count(inbox()) },
    { to: "/projects", label: "Projects", icon: FolderKanban },
    { to: "/runs", label: "Runs", icon: Play, count: runsMoving },
    { to: "/workflows", label: "Workflows", icon: Workflow },
    { to: "/workers", label: "Workers", icon: Cpu },
    { to: "/settings", label: "Settings", icon: Settings },
  ] as const;

  return (
    <aside
      data-testid="sidebar"
      className={cn("flex h-full shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-200", collapsed ? "w-12" : "w-52")}
    >
      <div className={cn("flex h-11 items-center border-b border-border px-3", collapsed ? "justify-center" : "justify-between")}>
        {!collapsed && (
          <div className="flex items-center gap-2">
            <span className="grid size-5 place-items-center rounded-sm bg-accent text-[10px] font-bold text-white">S</span>
            <span className="text-sm font-semibold tracking-tight">steading</span>
          </div>
        )}
        <button onClick={onToggle} className="rounded-sm p-1 text-faint hover:bg-surface-2 hover:text-text" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
      </div>
      <nav className="flex flex-col gap-0.5 p-2">
        {nav.map(({ to, label, icon: Icon, ...rest }) => (
          <Link
            key={to}
            to={to}
            title={label}
            className={cn("flex items-center gap-2.5 rounded-md px-2 py-1.5 text-muted hover:bg-surface-2 hover:text-text", collapsed && "justify-center px-0")}
            activeProps={{ className: "bg-surface-2 text-text" }}
            activeOptions={{ exact: to === "/" }}
          >
            <Icon className="size-4 shrink-0" />
            {!collapsed && <span className="flex-1 truncate">{label}</span>}
            {!collapsed && "count" in rest && (
              <span className="rounded-sm bg-surface-3 px-1.5 text-[10px] text-muted mono">{rest.count}</span>
            )}
          </Link>
        ))}
      </nav>
      {!collapsed && (
        <div className="mt-auto border-t border-border p-3 text-[11px] text-faint">
          <div className="flex items-center justify-between" data-testid="sidebar-skift">
            <span>skift</span>
            <span className="flex items-center gap-1">
              {skiftStatus !== "ok" && <span>{skiftStatus}</span>}
              <span className={skiftWatch.stale ? "text-bad" : skiftStatus === "connecting" ? "text-faint" : "text-ok"}>●</span>
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>mill</span>
            <span className="flex items-center gap-1">
              {millStatus !== "ok" && <span>{millStatus}</span>}
              <span className={millStatus === "stale" ? "text-bad" : "text-ok"}>●</span>
            </span>
          </div>
          <div className="mt-2 truncate mono">ivy@sunbeam · tailnet</div>
        </div>
      )}
    </aside>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Home, Inbox, FolderKanban, Play, Cpu, Settings, Workflow, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { inbox } from "@/routes/inbox";
import { count } from "@/domain/attention";
import { useTransports } from "@/routes/__root";
import { useMillWatchState } from "@/services/mill/watch";
import { DEFAULT_STATUSES, TERMINAL, statusOptions } from "@/services/mill/queries";
import { useSkiftWatchState } from "@/services/skift/watch";
import { NavItem, type NavEntry } from "./NavItem";
import { ProjectsMore } from "./ProjectsMore";

// sheet: this is the phone's nav sheet, not the desktop rail: there is no
// hover there, so a nav item's flyout shows inline instead. onNavigate is
// called when a nav link is followed (the sheet closes then).
export function Sidebar({
  collapsed,
  onToggle,
  sheet = false,
  onNavigate,
}: {
  collapsed: boolean;
  onToggle: () => void;
  sheet?: boolean;
  onNavigate?: () => void;
}) {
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

  const nav: NavEntry[] = [
    { to: "/", label: "Home", icon: Home },
    { to: "/inbox", label: "Inbox", icon: Inbox, count: count(inbox()) },
    { to: "/projects", label: "Projects", icon: FolderKanban, more: ProjectsMore },
    { to: "/runs", label: "Runs", icon: Play, count: runsMoving },
    { to: "/workflows", label: "Workflows", icon: Workflow },
    { to: "/workers", label: "Workers", icon: Cpu },
    { to: "/settings", label: "Settings", icon: Settings },
  ];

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
      {/* Scrolls when the items (and a list expanded in the sheet) outgrow the screen. */}
      <nav className="flex min-h-0 flex-col gap-0.5 overflow-y-auto p-2">
        {nav.map((entry) => (
          <NavItem key={entry.to} entry={entry} collapsed={collapsed} sheet={sheet} onNavigate={onNavigate} />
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

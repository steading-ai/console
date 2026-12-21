import { useEffect, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { Menu, MessageSquare } from "lucide-react";
import { Sidebar } from "./Sidebar";
import { ChatDrawer } from "./ChatDrawer";
import { cn } from "@/components/ui/cn";
import { usePref } from "@/components/ui/prefs";
import { ToastProvider } from "@/components/ui/Toast";

// Desktop: two rails whose collapse state is a per-device preference
// (ADR-005). Phone (below md): content full-bleed, each rail a sheet over
// it, opened for the moment and not remembered; the assistant from a
// floating button, because on a phone the operator is here to dictate
// to it. What either rail knows still comes from the URL.
export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = usePref<boolean>("steading.sidebar", false);
  const [chatOpen, setChatOpen] = usePref<boolean>("steading.assistant", false);
  const [sheet, setSheet] = useState<"nav" | "chat" | null>(null);
  // An inbox item shows its thread inline, so the drawer would be the same
  // thread twice; the rail and the phone button step aside there.
  const { pathname, searchStr } = useLocation();
  const inlineThread = pathname === "/inbox" && /(^|[?&])item=/.test(searchStr);
  // Either sheet is opened for the moment: a new page closes it, and so
  // does Back or Forward, even when only the search params move (undoing
  // a focus on the graph). Search params a page rewrites on its own leave
  // it open. A link to the page already open is closed by the sidebar's
  // onNavigate below.
  useEffect(() => setSheet(null), [pathname]);
  useEffect(() => {
    const close = () => setSheet(null);
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, []);

  return (
    <ToastProvider>
      <div className="flex h-full flex-col overflow-hidden md:flex-row">
        {/* Phone top bar */}
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-2 md:hidden">
          <button onClick={() => setSheet("nav")} className="rounded-sm p-1.5 text-muted hover:text-text" aria-label="Open navigation" data-testid="open-nav">
            <Menu className="size-5" />
          </button>
          <span className="grid size-5 place-items-center rounded-sm bg-accent text-[10px] font-bold text-white">S</span>
          <span className="text-sm font-semibold tracking-tight">steading</span>
        </div>

        {/* Sidebar: rail on desktop, sheet on phone */}
        <div className={cn("hidden md:block md:h-full", sheet === "nav" && "!block fixed inset-y-0 left-0 z-40 shadow-2xl")}>
          <Sidebar
            sheet={sheet === "nav"}
            // A sheet is opened for the moment: following a link from it closes it.
            onNavigate={sheet === "nav" ? () => setSheet(null) : undefined}
            collapsed={sheet === "nav" ? false : collapsed} onToggle={() => (sheet === "nav" ? setSheet(null) : setCollapsed((c) => !c))} />
        </div>

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {children}
          {!inlineThread && <button
            onClick={() => setSheet("chat")}
            data-testid="open-chat-phone"
            className="absolute right-4 bottom-4 z-20 grid size-12 place-items-center rounded-full bg-accent text-white shadow-lg md:hidden"
            aria-label="Ask thicket about this screen"
          >
            <MessageSquare className="size-5" />
          </button>}
        </main>

        {/* Assistant: rail on desktop, full sheet on phone */}
        <div className={cn("hidden md:block md:h-full", inlineThread && "md:hidden", sheet === "chat" && "!block fixed inset-0 z-40")}>
          <ChatDrawer open={sheet === "chat" ? true : chatOpen} phone={sheet === "chat"} onToggle={() => (sheet === "chat" ? setSheet(null) : setChatOpen((o) => !o))} />
        </div>

        {sheet && <button aria-label="Dismiss" onClick={() => setSheet(null)} className="fixed inset-0 z-30 bg-black/50 md:hidden" />}
      </div>
    </ToastProvider>
  );
}

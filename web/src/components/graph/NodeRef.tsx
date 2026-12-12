import { createContext, useContext } from "react";
import { cn } from "@/components/ui/cn";

// The project whose graph the page shows (its slug), for NodeRef. Outside
// a project's graph there is none, and references show in full.
export const GraphProjectContext = createContext<string | undefined>(undefined);

// A reference as the graph shows it (console#99): "#12" for a node in the
// page's own project, which the page already names; the full reference
// ("console#12") for one in another project, or with no project given.
export function shortReference(reference: string, project: string | undefined): string {
  return project && reference.startsWith(`${project}#`) ? reference.slice(project.length) : reference;
}

// A node's reference on a project's graph: "#12" for one in the project,
// with the full reference as its tooltip, and for a screen reader in place
// of the short form (so it still hears which project). One text node is
// what's shown, so a search's highlight paints it whole; the hidden full
// reference is skipped by the highlights (highlight.ts).
// `marked` marks what's shown as a search match, as the results list marks
// its matches (console#64).
export function NodeRef({ reference, testId, className, marked }: { reference: string; testId?: string; className?: string; marked?: boolean }) {
  const project = useContext(GraphProjectContext);
  const short = shortReference(reference, project);
  const shown = marked ? <mark className="rounded-[2px] bg-[#fde047] text-[#0a0a0b]">{short}</mark> : short;
  if (short === reference) {
    return (
      <span data-testid={testId} className={cn("mono text-accent", className)}>
        {shown}
      </span>
    );
  }
  return (
    <span data-testid={testId} title={reference} className={cn("mono text-accent", className)}>
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{reference}</span>
    </span>
  );
}

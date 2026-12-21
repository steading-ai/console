import { createContext, useContext } from "react";
import { cn } from "@/components/ui/cn";
import { useToast } from "@/components/ui/Toast";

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
// with the full reference as its tooltip (unless `copy`, below), and for a
// screen reader in place of the short form (so it still hears which
// project). One text node is
// what's shown, so a search's highlight paints it whole; the hidden full
// reference is skipped by the highlights (highlight.ts).
// `marked` marks what's shown as a search match, as the results list marks
// its matches (console#64).
// `copy` (the focused node's panel only, console#130) makes it a button
// that copies the full reference, short form or not, and says so in a
// toast. The tooltip and accessible name then say what a click does.
export function NodeRef({
  reference,
  testId,
  className,
  marked,
  copy,
}: {
  reference: string;
  testId?: string;
  className?: string;
  marked?: boolean;
  copy?: boolean;
}) {
  const project = useContext(GraphProjectContext);
  const short = shortReference(reference, project);
  const shown = marked ? <mark className="rounded-[2px] bg-[#fde047] text-[#0a0a0b]">{short}</mark> : short;
  if (copy) {
    return (
      <CopyRef reference={reference} testId={testId} className={className}>
        {short === reference ? shown : <ShortAndFull shown={shown} reference={reference} />}
      </CopyRef>
    );
  }
  if (short === reference) {
    return (
      <span data-testid={testId} className={cn("mono text-accent", className)}>
        {shown}
      </span>
    );
  }
  return (
    <span data-testid={testId} title={reference} className={cn("mono text-accent", className)}>
      <ShortAndFull shown={shown} reference={reference} />
    </span>
  );
}

// The short form for the eye, the full reference for a screen reader.
function ShortAndFull({ shown, reference }: { shown: React.ReactNode; reference: string }) {
  return (
    <>
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{reference}</span>
    </>
  );
}

// A reference that copies itself. The toast reports what the browser did;
// a missing clipboard or a refused write is an error toast, and nothing
// else changes.
function CopyRef({ reference, testId, className, children }: { reference: string; testId?: string; className?: string; children: React.ReactNode }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reference);
      toast({ type: "success", message: `"${reference}" copied to clipboard.` });
    } catch {
      toast({ type: "error", message: `Couldn't copy ${reference} to the clipboard.` });
    }
  };
  return (
    <button
      type="button"
      data-testid={testId}
      title={`Click to copy ${reference} to clipboard.`}
      aria-label={`Copy ${reference}`}
      onClick={() => void copy()}
      className={cn(
        "mono rounded-sm text-accent hover:underline hover:decoration-dotted hover:underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      {children}
    </button>
  );
}

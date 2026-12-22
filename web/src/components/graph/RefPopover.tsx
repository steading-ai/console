import { Code, ConnectError } from "@connectrpc/connect";
import { nodeState } from "@/domain/graph";
import { useNodeDetail } from "@/services/skift/graph";
import { NodeSummary } from "./NodeSummary";

// A node that doesn't exist won't exist on a retry: say so at once. Any
// other failure is retried once, not React Query's three with backoff: a
// popover is a glance, and several seconds of "Reading…" isn't one. The
// panel's own read of the node, which shares the cache, keeps its retries.
const retry = (failures: number, error: Error) => ConnectError.from(error).code !== Code.NotFound && failures < 1;

// The hover popover of a reference to another project's node (console#143).
// The page's graph holds only its own project's nodes, so this reads the
// node itself, and is mounted only once its popover opens (HoverCard
// renders its card then): a link merely drawn reads nothing. It never
// shows a blank card: it says it is reading, or that it couldn't, and
// offers Open either way, as the loaded card does.
export function OtherProjectSummary({ reference, onOpen }: { reference: string; onOpen: () => void }) {
  const detail = useNodeDetail(reference, { retry });
  const node = detail.data?.node;
  if (node) return <NodeSummary node={node} state={nodeState(node)} onOpen={onOpen} />;
  return (
    <div data-testid="node-popover" data-loading={detail.isError ? undefined : "true"} className="flex flex-col gap-2">
      <p data-testid="node-popover-status" className="text-xs text-faint">
        {detail.isError ? `Couldn't read ${reference}.` : `Reading ${reference}…`}
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          data-testid="node-popover-open"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          className="rounded-md border border-border px-2.5 py-1 text-xs text-text hover:border-accent hover:text-accent"
        >
          Open
        </button>
      </div>
    </div>
  );
}

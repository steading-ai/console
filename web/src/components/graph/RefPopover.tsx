import { nodeState } from "@/domain/graph";
import { useNodeDetail } from "@/services/skift/graph";
import { NodeSummary } from "./NodeSummary";

// The hover popover of a reference to another project's node (console#143).
// The page's graph holds only its own project's nodes, so this reads the
// node itself, and is mounted only once its popover opens (HoverCard
// renders its card then): a link merely drawn reads nothing. It never
// shows a blank card: it says it is reading, or that it couldn't.
export function OtherProjectSummary({ reference, onOpen }: { reference: string; onOpen: () => void }) {
  const detail = useNodeDetail(reference);
  const node = detail.data?.node;
  if (node) return <NodeSummary node={node} state={nodeState(node)} onOpen={onOpen} />;
  return (
    <div data-testid="node-popover" data-loading={detail.isError ? undefined : "true"} className="text-xs text-faint">
      {detail.isError ? `Couldn't read ${reference}.` : `Reading ${reference}…`}
    </div>
  );
}

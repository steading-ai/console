import { useQueries } from "@tanstack/react-query";
import { create } from "@bufbuild/protobuf";
import type { RunSummary } from "@/gen/mill/v1/mill_pb";
import { NodeSchema, ProjectSchema } from "@/gen/skift/v1/skift_pb";
import type { ConsoleRun } from "@/domain/run";
import { useTransports } from "@/routes/__root";
import { inspectOptions } from "@/services/mill/queries";
import { getNodeOptions, listNodesOptions } from "@/services/skift/queries";

// The runs index's bulk composition: one Inspect (mill), one GetNode
// (skift, kept current by its stream, services/skift/watch.ts), and,
// only when the run parked or waited on a gate, one ListNodes scoped to
// that gate's labels (skift assigns no stable id the console can GetNode
// by; see Approach). Mirrors services/run.ts's per-run composition, fanned
// out with useQueries instead of one useQuery. Gets no unit test of its
// own — mocking both transports is services/mill/watch.ts's own test's
// reserved territory (AGENTS.md); it is proven end-to-end by
// e2e/runs-index.spec.ts against real services.
export function useConsoleRuns(summaries: RunSummary[]): { runs: ConsoleRun[]; pending: boolean } {
  const { mill, skift } = useTransports();

  const inspects = useQueries({
    queries: summaries.map((s) => inspectOptions(mill, s.run?.id ?? "")),
  });
  const nodes = useQueries({
    queries: summaries.map((s) => ({
      ...getNodeOptions(skift, { node: s.run?.nodeRef ?? "" }),
      enabled: !!s.run?.nodeRef,
    })),
  });
  const gates = useQueries({
    queries: summaries.map((s) => ({
      ...listNodesOptions(skift, {
        filter: { parent: s.run?.nodeRef ?? "", labels: ["mill-gate", `mill-run-${s.run?.id ?? ""}`] },
        pageSize: 20,
      }),
      enabled: !!s.run?.gateNodeId,
    })),
  });

  const runs: ConsoleRun[] = [];
  let pending = false;
  summaries.forEach((s, i) => {
    const run = s.run;
    if (!run) return;
    const inspect = inspects[i];
    if (inspect.isPending) pending = true;
    const workflow = inspect.data?.workflow;
    if (!workflow || !inspect.data?.summary?.run) return;

    const node = nodes[i].data?.node ?? create(NodeSchema, { reference: run.nodeRef });
    const project = create(ProjectSchema, { slug: run.nodeRef.split("#")[0] });
    const gate = run.gateNodeId ? gates[i].data?.nodes.find((n) => n.id === run.gateNodeId) : undefined;

    runs.push({ run, node, project, workflow, stepRuns: inspect.data.steps, gate });
  });

  return { runs, pending };
}

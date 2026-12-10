import { useQuery } from "@tanstack/react-query";
import { useTransports } from "@/routes/__root";
import { inspectOptions } from "@/services/mill/queries";
import { getNodeOptions, getProjectOptions } from "@/services/skift/queries";
import { composeLiveRun, type LiveRun } from "@/domain/run";

// The run page's composition: mill's Inspect rides the global watch
// invalidation (services/mill/watch.ts) and skift's two queries ride
// skift's (services/skift/watch.ts), so none polls. Returns undefined until
// mill's half (run + workflow) is known — a run still selecting has no
// workflow yet, and composeLiveRun has nothing to compose. See
// domain/run.test.ts for the composition's own behaviour; this hook is thin
// glue over it and is exercised by e2e/run-page.spec.ts against real
// services, per AGENTS.md's rule against mocked transports outside the
// watch hook's own unit test.
export function useConsoleRun(id: string): LiveRun | undefined {
  const { mill, skift } = useTransports();
  const inspect = useQuery(inspectOptions(mill, id));
  const run = inspect.data?.summary?.run;
  const workflow = inspect.data?.workflow;
  const nodeRef = run?.nodeRef;

  const nodeQuery = useQuery({
    ...getNodeOptions(skift, { node: nodeRef ?? "" }),
    enabled: !!nodeRef,
  });
  const projectQuery = useQuery({
    ...getProjectOptions(skift, { project: nodeRef?.split("#")[0] ?? "" }),
    enabled: !!nodeRef,
  });

  if (!run || !workflow || !nodeRef) return undefined;

  return composeLiveRun(run, workflow, inspect.data?.steps ?? [], nodeRef, {
    node: nodeQuery.data?.node,
    project: projectQuery.data?.project,
    reachable: !nodeQuery.isError && !projectQuery.isError,
  });
}

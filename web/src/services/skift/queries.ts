import type { Transport } from "@connectrpc/connect";
import { createConnectQueryKey, createQueryOptions } from "@connectrpc/connect-query";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { QueryKey } from "@tanstack/react-query";
import { GraphService, type GetNodeRequestSchema, type GetProjectRequestSchema, type ListNodesRequestSchema } from "@/gen/skift/v1/service_pb";

export function nodeKey(input: MessageInitShape<typeof GetNodeRequestSchema>): QueryKey {
  return createConnectQueryKey({
    schema: GraphService.method.getNode,
    input,
    cardinality: "finite",
  });
}

export function getNodeOptions(transport: Transport, input: MessageInitShape<typeof GetNodeRequestSchema>) {
  return createQueryOptions(GraphService.method.getNode, input, { transport });
}

export function listNodesKey(input: MessageInitShape<typeof ListNodesRequestSchema>): QueryKey {
  return createConnectQueryKey({
    schema: GraphService.method.listNodes,
    input,
    cardinality: "finite",
  });
}

export function listNodesOptions(transport: Transport, input: MessageInitShape<typeof ListNodesRequestSchema>) {
  return createQueryOptions(GraphService.method.listNodes, input, { transport });
}

export function projectKey(input: MessageInitShape<typeof GetProjectRequestSchema>): QueryKey {
  return createConnectQueryKey({
    schema: GraphService.method.getProject,
    input,
    cardinality: "finite",
  });
}

export function getProjectOptions(transport: Transport, input: MessageInitShape<typeof GetProjectRequestSchema>) {
  return createQueryOptions(GraphService.method.getProject, input, { transport });
}

import {
  VNextRouteResolver,
  VNextRouteScope,
  VNextRoutingDestination,
} from "../ingest/vnext-pipeline";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";

export class VNextRouteNotFoundError extends Error {
  constructor(public readonly code = "VNEXT_ROUTE_NOT_ACTIVE") {
    super(code);
    this.name = "VNextRouteNotFoundError";
  }
}

/**
 * Durable vNext route resolver.
 *
 * The caller supplies only generic tenant/namespace/route identity. Physical
 * Telegram placement remains hidden behind the PostgreSQL routing registry.
 * Internal group/route generation identity is retained for scheduler/provider
 * selection without exposing raw placement to the public Data API.
 */
export class PostgresVNextRouteResolver implements VNextRouteResolver {
  constructor(
    private readonly registry: Pick<PostgresRoutingRegistry, "resolveActive">,
  ) {}

  async resolve(scope: VNextRouteScope): Promise<VNextRoutingDestination> {
    const binding = await this.registry.resolveActive(
      scope.tenantId,
      scope.namespaceId,
      scope.routeKey,
    );
    if (!binding) throw new VNextRouteNotFoundError();
    return {
      routeId: binding.routeId,
      groupId: binding.groupId,
      generation: binding.generation,
      chatId: binding.chatId,
      topicId: binding.messageThreadId,
      topicName: `${scope.routeKey}#g${binding.generation}`,
    };
  }
}

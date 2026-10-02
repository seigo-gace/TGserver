import { VNextRouteResolver, VNextRouteScope } from "../ingest/vnext-pipeline";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import { RoutingDestination } from "../types";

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
 */
export class PostgresVNextRouteResolver implements VNextRouteResolver {
  constructor(
    private readonly registry: Pick<PostgresRoutingRegistry, "resolveActive">,
  ) {}

  async resolve(scope: VNextRouteScope): Promise<RoutingDestination> {
    const binding = await this.registry.resolveActive(
      scope.tenantId,
      scope.namespaceId,
      scope.routeKey,
    );
    if (!binding) throw new VNextRouteNotFoundError();
    return {
      chatId: binding.chatId,
      topicId: binding.messageThreadId,
      topicName: `${scope.routeKey}#g${binding.generation}`,
    };
  }
}

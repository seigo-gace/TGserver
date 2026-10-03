import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ReplicaTargetRouteBinding = {
  tenantId: string;
  namespaceId: string;
  primaryRouteKey: string;
  targetClass: string;
  targetRouteKey: string;
};

export class ReplicaTargetRouteBindingError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ReplicaTargetRouteBindingError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ReplicaTargetRouteBindingError(code);
  }
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ReplicaTargetRouteBindingError(code);
  }
  return normalized;
}

function bindingFromRow(row: Row): ReplicaTargetRouteBinding {
  return {
    tenantId: text(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_INVALID"),
    primaryRouteKey: text(row.primary_route_key, "PRIMARY_ROUTE_KEY_INVALID"),
    targetClass: text(row.target_class, "REPLICA_TARGET_CLASS_INVALID"),
    targetRouteKey: text(row.target_route_key, "REPLICA_TARGET_ROUTE_KEY_INVALID"),
  };
}

const COLUMNS = `tenant_id, namespace_id, primary_route_key, target_class, target_route_key`;

/**
 * Explicit policy binding from one primary logical route + replica class to an
 * existing durable target route. Physical Telegram placement remains owned by
 * the normal routing registry; this store never derives a group/topic name.
 */
export class PostgresReplicaTargetRouteBindingStore {
  constructor(private readonly sql: SqlExecutor) {}

  private async get(input: {
    tenantId: string;
    namespaceId: string;
    primaryRouteKey: string;
    targetClass: string;
  }): Promise<ReplicaTargetRouteBinding | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${COLUMNS}
       FROM tgs_replica_target_route_bindings
       WHERE tenant_id = $1 AND namespace_id = $2
         AND primary_route_key = $3 AND target_class = $4
       LIMIT 1`,
      [input.tenantId, input.namespaceId, input.primaryRouteKey, input.targetClass],
    );
    return result.rows[0] ? bindingFromRow(result.rows[0]) : null;
  }

  async register(input: {
    tenantId: string;
    namespaceId: string;
    primaryRouteKey: string;
    targetClass: string;
    targetRouteKey: string;
  }): Promise<ReplicaTargetRouteBinding> {
    const normalized = {
      tenantId: text(input.tenantId, "TENANT_ID_REQUIRED"),
      namespaceId: text(input.namespaceId, "NAMESPACE_ID_REQUIRED"),
      primaryRouteKey: text(input.primaryRouteKey, "PRIMARY_ROUTE_KEY_REQUIRED"),
      targetClass: text(input.targetClass, "REPLICA_TARGET_CLASS_REQUIRED"),
      targetRouteKey: text(input.targetRouteKey, "REPLICA_TARGET_ROUTE_KEY_REQUIRED"),
    };
    if (normalized.primaryRouteKey === normalized.targetRouteKey) {
      throw new ReplicaTargetRouteBindingError("REPLICA_TARGET_ROUTE_MUST_DIFFER");
    }

    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_replica_target_route_bindings (
         tenant_id, namespace_id, primary_route_key, target_class, target_route_key
       )
       SELECT $1, $2, primary_route.route_key, $4, target_route.route_key
       FROM tgs_routes primary_route
       JOIN tgs_routes target_route
         ON target_route.tenant_id = primary_route.tenant_id
        AND target_route.namespace_id = primary_route.namespace_id
       WHERE primary_route.tenant_id = $1
         AND primary_route.namespace_id = $2
         AND primary_route.route_key = $3
         AND target_route.route_key = $5
         AND target_route.pool_id <> primary_route.pool_id
       ON CONFLICT (tenant_id, namespace_id, primary_route_key, target_class) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        normalized.tenantId,
        normalized.namespaceId,
        normalized.primaryRouteKey,
        normalized.targetClass,
        normalized.targetRouteKey,
      ],
    );
    if (inserted.rows[0]) return bindingFromRow(inserted.rows[0]);

    const existing = await this.get(normalized);
    if (existing) {
      if (existing.targetRouteKey !== normalized.targetRouteKey) {
        throw new ReplicaTargetRouteBindingError("REPLICA_TARGET_ROUTE_BINDING_MISMATCH");
      }
      return existing;
    }
    throw new ReplicaTargetRouteBindingError("REPLICA_TARGET_ROUTE_BINDING_TARGET_INVALID");
  }

  async resolveForReplica(input: {
    replicaId: string;
    targetClass: string;
  }): Promise<ReplicaTargetRouteBinding | null> {
    const replicaId = uuid(input.replicaId, "REPLICA_ID_INVALID");
    const targetClass = text(input.targetClass, "REPLICA_TARGET_CLASS_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT
         b.tenant_id,
         b.namespace_id,
         b.primary_route_key,
         b.target_class,
         b.target_route_key
       FROM tgs_object_replicas replica
       JOIN tgs_object_versions version
         ON version.object_id = replica.object_id AND version.version = replica.version
       JOIN tgs_objects object ON object.object_id = replica.object_id
       JOIN tgs_object_route_bindings object_route
         ON object_route.object_id = object.object_id
        AND object_route.tenant_id = object.tenant_id
        AND object_route.namespace_id = object.namespace_id
       JOIN tgs_routes primary_route
         ON primary_route.tenant_id = object_route.tenant_id
        AND primary_route.namespace_id = object_route.namespace_id
        AND primary_route.route_key = object_route.route_key
       JOIN tgs_replica_target_route_bindings b
         ON b.tenant_id = object.tenant_id
        AND b.namespace_id = object.namespace_id
        AND b.primary_route_key = object_route.route_key
        AND b.target_class = replica.target_class
       JOIN tgs_routes target_route
         ON target_route.tenant_id = b.tenant_id
        AND target_route.namespace_id = b.namespace_id
        AND target_route.route_key = b.target_route_key
       JOIN tgs_group_pools target_pool ON target_pool.pool_id = target_route.pool_id
       WHERE replica.replica_id = $1
         AND replica.target_class = $2
         AND replica.state = 'REPAIRING'
         AND version.state = 'COMMITTED'
         AND object.state = 'ACTIVE'
         AND target_route.state = 'ACTIVE'
         AND target_pool.state = 'ACTIVE'
         AND target_route.pool_id <> primary_route.pool_id
       LIMIT 1`,
      [replicaId, targetClass],
    );
    return result.rows[0] ? bindingFromRow(result.rows[0]) : null;
  }
}

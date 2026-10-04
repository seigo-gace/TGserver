import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ObjectRouteBinding = {
  objectId: string;
  tenantId: string;
  namespaceId: string;
  routeKey: string;
};

export type ObjectRouteBindingResult = {
  created: boolean;
  binding: ObjectRouteBinding;
};

export class ObjectRouteBindingConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectRouteBindingConflictError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectRouteBindingConflictError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectRouteBindingConflictError(code);
  }
  return normalized;
}

function fromRow(row: Row): ObjectRouteBinding {
  return {
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    tenantId: text(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_INVALID"),
    routeKey: text(row.route_key, "ROUTE_KEY_INVALID"),
  };
}

/** Durable logical Object→Route binding. Physical Telegram location remains elsewhere. */
export class PostgresObjectRouteBindingStore {
  constructor(private readonly sql: SqlExecutor) {}

  async bind(input: ObjectRouteBinding): Promise<ObjectRouteBinding> {
    return (await this.bindWithStatus(input)).binding;
  }

  async bindWithStatus(input: ObjectRouteBinding): Promise<ObjectRouteBindingResult> {
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const routeKey = text(input.routeKey, "ROUTE_KEY_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_route_bindings (object_id, tenant_id, namespace_id, route_key)
       SELECT o.object_id, o.tenant_id, o.namespace_id, r.route_key
       FROM tgs_objects o
       JOIN tgs_routes r
         ON r.tenant_id = o.tenant_id
        AND r.namespace_id = o.namespace_id
        AND r.route_key = $4
       WHERE o.object_id = $1 AND o.tenant_id = $2 AND o.namespace_id = $3
         AND o.state IN ('STAGING','ACTIVE')
         AND r.state IN ('ACTIVE','READ_ONLY')
       ON CONFLICT (object_id) DO NOTHING
       RETURNING object_id, tenant_id, namespace_id, route_key`,
      [objectId, tenantId, namespaceId, routeKey],
    );
    if (inserted.rows[0]) return { created: true, binding: fromRow(inserted.rows[0]) };
    const existing = await this.get({ objectId, tenantId, namespaceId });
    if (!existing) throw new ObjectRouteBindingConflictError("OBJECT_ROUTE_BIND_TARGET_INVALID");
    if (existing.routeKey !== routeKey) {
      throw new ObjectRouteBindingConflictError("OBJECT_ROUTE_BIND_MISMATCH");
    }
    return { created: false, binding: existing };
  }

  async get(input: {
    objectId: string;
    tenantId: string;
    namespaceId: string;
  }): Promise<ObjectRouteBinding | null> {
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT object_id, tenant_id, namespace_id, route_key
       FROM tgs_object_route_bindings
       WHERE object_id = $1 AND tenant_id = $2 AND namespace_id = $3
       LIMIT 1`,
      [objectId, tenantId, namespaceId],
    );
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }
}

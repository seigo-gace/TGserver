import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type RouteLifecycleState = "READ_ONLY" | "ACTIVE" | "RETIRED" | "QUARANTINED";

export type RouteRecord = {
  routeId: string;
  tenantId: string;
  namespaceId: string;
  routeKey: string;
  poolId: string;
  state: RouteLifecycleState;
  activeGeneration: number;
  createdAt: string;
  updatedAt: string;
};

export class RouteProvisioningConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "RouteProvisioningConflictError";
  }
}

type Row = Record<string, unknown>;

const ROUTE_COLUMNS = `
  route_id,
  tenant_id,
  namespace_id,
  route_key,
  pool_id,
  state,
  active_generation,
  created_at,
  updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function isoDate(value: unknown, code: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(code);
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new Error(code);
    return parsed.toISOString();
  }
  throw new Error(code);
}

function state(value: unknown): RouteLifecycleState {
  const normalized = text(value, "ROUTE_STATE_INVALID") as RouteLifecycleState;
  if (!new Set<RouteLifecycleState>(["READ_ONLY", "ACTIVE", "RETIRED", "QUARANTINED"]).has(normalized)) {
    throw new Error("ROUTE_STATE_INVALID");
  }
  return normalized;
}

function fromRow(row: Row): RouteRecord {
  return {
    routeId: text(row.route_id, "ROUTE_ID_INVALID"),
    tenantId: text(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_INVALID"),
    routeKey: text(row.route_key, "ROUTE_KEY_INVALID"),
    poolId: text(row.pool_id, "POOL_ID_INVALID"),
    state: state(row.state),
    activeGeneration: nonNegativeInt(row.active_generation, "ROUTE_GENERATION_INVALID"),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

/**
 * Control-plane route lifecycle primitive.
 *
 * Registration is fail-closed and starts READ_ONLY. Activation is a separate
 * operation and requires an ACTIVE tenant, namespace and pool. This keeps route
 * identity creation distinct from traffic eligibility and lets bootstrap/recovery
 * replay safely without bypassing post-purchase control-plane state.
 */
export class PostgresRouteProvisioningRegistry {
  constructor(private readonly sql: SqlExecutor) {}

  async getByScope(input: {
    tenantId: string;
    namespaceId: string;
    routeKey: string;
  }): Promise<RouteRecord | null> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const routeKey = text(input.routeKey, "ROUTE_KEY_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${ROUTE_COLUMNS}
       FROM tgs_routes
       WHERE tenant_id = $1 AND namespace_id = $2 AND route_key = $3
       LIMIT 1`,
      [tenantId, namespaceId, routeKey],
    );
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }

  async registerRoute(input: {
    tenantId: string;
    namespaceId: string;
    routeKey: string;
    poolKey: string;
    routeId?: string;
  }): Promise<RouteRecord> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const routeKey = text(input.routeKey, "ROUTE_KEY_REQUIRED");
    const poolKey = text(input.poolKey, "POOL_KEY_REQUIRED");
    const routeId = input.routeId ? text(input.routeId, "ROUTE_ID_REQUIRED") : randomUUID();

    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_routes (
        route_id, tenant_id, namespace_id, route_key, pool_id, state, active_generation
      )
      SELECT $1, t.tenant_id, n.namespace_id, $4, p.pool_id, 'READ_ONLY', 0
      FROM tgs_group_pools p
      JOIN tgs_tenants t
        ON t.tenant_id = $2
       AND t.state = 'ACTIVE'
      JOIN tgs_namespaces n
        ON n.tenant_id = t.tenant_id
       AND n.namespace_id = $3
       AND n.state = 'ACTIVE'
      WHERE p.pool_key = $5
        AND p.state IN ('VERIFYING','STANDBY','ACTIVE','READ_ONLY')
      ON CONFLICT (tenant_id, namespace_id, route_key) DO NOTHING
      RETURNING ${ROUTE_COLUMNS}
      `,
      [routeId, tenantId, namespaceId, routeKey, poolKey],
    );
    if (inserted.rows[0]) return fromRow(inserted.rows[0]);

    const existing = await this.getByScope({ tenantId, namespaceId, routeKey });
    if (!existing) throw new RouteProvisioningConflictError("ROUTE_REGISTER_TARGET_INVALID");

    const pool = await this.sql.query<Row>(
      "SELECT pool_id FROM tgs_group_pools WHERE pool_key = $1 LIMIT 1",
      [poolKey],
    );
    const expectedPoolId = pool.rows[0] ? text(pool.rows[0].pool_id, "POOL_ID_INVALID") : "";
    if (!expectedPoolId || existing.poolId !== expectedPoolId) {
      throw new RouteProvisioningConflictError("ROUTE_REGISTRATION_MISMATCH");
    }
    return existing;
  }

  async activateRoute(routeId: string): Promise<RouteRecord> {
    const id = text(routeId, "ROUTE_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_routes r
      SET state = 'ACTIVE', updated_at = now()
      FROM tgs_group_pools p, tgs_tenants t, tgs_namespaces n
      WHERE r.route_id = $1
        AND r.pool_id = p.pool_id
        AND r.tenant_id = t.tenant_id
        AND r.tenant_id = n.tenant_id
        AND r.namespace_id = n.namespace_id
        AND r.state = 'READ_ONLY'
        AND p.state = 'ACTIVE'
        AND t.state = 'ACTIVE'
        AND n.state = 'ACTIVE'
      RETURNING
        r.route_id,
        r.tenant_id,
        r.namespace_id,
        r.route_key,
        r.pool_id,
        r.state,
        r.active_generation,
        r.created_at,
        r.updated_at
      `,
      [id],
    );
    if (updated.rows[0]) return fromRow(updated.rows[0]);

    const existing = await this.sql.query<Row>(
      `SELECT ${ROUTE_COLUMNS} FROM tgs_routes WHERE route_id = $1 LIMIT 1`,
      [id],
    );
    if (!existing.rows[0]) throw new RouteProvisioningConflictError("ROUTE_NOT_FOUND");
    const route = fromRow(existing.rows[0]);
    if (route.state === "ACTIVE") return route;
    throw new RouteProvisioningConflictError("ROUTE_ACTIVATION_NOT_ALLOWED");
  }
}

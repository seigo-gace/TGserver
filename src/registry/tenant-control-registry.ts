import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type TenantState = "PROVISIONING" | "ACTIVE" | "SUSPENDED" | "RETIRED" | "QUARANTINED";
export type NamespaceState = "PROVISIONING" | "ACTIVE" | "READ_ONLY" | "RETIRED" | "QUARANTINED";
export type EntitlementState = "PROVISIONING" | "ACTIVE" | "SUSPENDED" | "REVOKED" | "QUARANTINED";

export type TenantRecord = {
  tenantId: string;
  state: TenantState;
};

export type NamespaceRecord = {
  tenantId: string;
  namespaceId: string;
  state: NamespaceState;
};

export type EntitlementRecord = {
  entitlementId: string;
  tenantId: string;
  namespaceId: string;
  capability: string;
  state: EntitlementState;
};

export class TenantControlConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "TenantControlConflictError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function capability(value: unknown): string {
  const normalized = text(value, "ENTITLEMENT_CAPABILITY_REQUIRED");
  if (!/^[a-z][a-z0-9_.:-]{1,127}$/.test(normalized)) {
    throw new Error("ENTITLEMENT_CAPABILITY_INVALID");
  }
  return normalized;
}

function tenantFromRow(row: Row): TenantRecord {
  const state = text(row.state, "TENANT_STATE_INVALID") as TenantState;
  if (!new Set<TenantState>(["PROVISIONING", "ACTIVE", "SUSPENDED", "RETIRED", "QUARANTINED"]).has(state)) {
    throw new Error("TENANT_STATE_INVALID");
  }
  return { tenantId: text(row.tenant_id, "TENANT_ID_INVALID"), state };
}

function namespaceFromRow(row: Row): NamespaceRecord {
  const state = text(row.state, "NAMESPACE_STATE_INVALID") as NamespaceState;
  if (!new Set<NamespaceState>(["PROVISIONING", "ACTIVE", "READ_ONLY", "RETIRED", "QUARANTINED"]).has(state)) {
    throw new Error("NAMESPACE_STATE_INVALID");
  }
  return {
    tenantId: text(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_INVALID"),
    state,
  };
}

function entitlementFromRow(row: Row): EntitlementRecord {
  const state = text(row.state, "ENTITLEMENT_STATE_INVALID") as EntitlementState;
  if (!new Set<EntitlementState>(["PROVISIONING", "ACTIVE", "SUSPENDED", "REVOKED", "QUARANTINED"]).has(state)) {
    throw new Error("ENTITLEMENT_STATE_INVALID");
  }
  return {
    entitlementId: text(row.entitlement_id, "ENTITLEMENT_ID_INVALID"),
    tenantId: text(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_INVALID"),
    capability: capability(row.capability),
    state,
  };
}

/**
 * Generic post-purchase control primitives. Consumer Account/Billing systems
 * remain external; they provision opaque tenant/namespace/capability facts here.
 * Registration and activation are deliberately separate so partially provisioned
 * state never becomes traffic-eligible accidentally.
 */
export class PostgresTenantControlRegistry {
  constructor(private readonly sql: SqlExecutor) {}

  async registerTenant(tenantIdInput: string): Promise<TenantRecord> {
    const tenantId = text(tenantIdInput, "TENANT_ID_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_tenants (tenant_id, state)
       VALUES ($1, 'PROVISIONING')
       ON CONFLICT (tenant_id) DO NOTHING
       RETURNING tenant_id, state`,
      [tenantId],
    );
    if (inserted.rows[0]) return tenantFromRow(inserted.rows[0]);
    const existing = await this.sql.query<Row>(
      "SELECT tenant_id, state FROM tgs_tenants WHERE tenant_id = $1 LIMIT 1",
      [tenantId],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("TENANT_REGISTER_CONFLICT");
    return tenantFromRow(existing.rows[0]);
  }

  async activateTenant(tenantIdInput: string): Promise<TenantRecord> {
    const tenantId = text(tenantIdInput, "TENANT_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_tenants
       SET state = 'ACTIVE', updated_at = now()
       WHERE tenant_id = $1 AND state = 'PROVISIONING'
       RETURNING tenant_id, state`,
      [tenantId],
    );
    if (updated.rows[0]) return tenantFromRow(updated.rows[0]);
    const existing = await this.sql.query<Row>(
      "SELECT tenant_id, state FROM tgs_tenants WHERE tenant_id = $1 LIMIT 1",
      [tenantId],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("TENANT_NOT_FOUND");
    const tenant = tenantFromRow(existing.rows[0]);
    if (tenant.state === "ACTIVE") return tenant;
    throw new TenantControlConflictError("TENANT_ACTIVATION_NOT_ALLOWED");
  }

  async registerNamespace(input: { tenantId: string; namespaceId: string }): Promise<NamespaceRecord> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_namespaces (tenant_id, namespace_id, state)
       SELECT t.tenant_id, $2, 'PROVISIONING'
       FROM tgs_tenants t
       WHERE t.tenant_id = $1 AND t.state = 'ACTIVE'
       ON CONFLICT (tenant_id, namespace_id) DO NOTHING
       RETURNING tenant_id, namespace_id, state`,
      [tenantId, namespaceId],
    );
    if (inserted.rows[0]) return namespaceFromRow(inserted.rows[0]);
    const existing = await this.sql.query<Row>(
      `SELECT tenant_id, namespace_id, state
       FROM tgs_namespaces
       WHERE tenant_id = $1 AND namespace_id = $2
       LIMIT 1`,
      [tenantId, namespaceId],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("NAMESPACE_REGISTER_TARGET_INVALID");
    return namespaceFromRow(existing.rows[0]);
  }

  async activateNamespace(input: { tenantId: string; namespaceId: string }): Promise<NamespaceRecord> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_namespaces n
       SET state = 'ACTIVE', updated_at = now()
       FROM tgs_tenants t
       WHERE n.tenant_id = $1
         AND n.namespace_id = $2
         AND n.tenant_id = t.tenant_id
         AND t.state = 'ACTIVE'
         AND n.state = 'PROVISIONING'
       RETURNING n.tenant_id, n.namespace_id, n.state`,
      [tenantId, namespaceId],
    );
    if (updated.rows[0]) return namespaceFromRow(updated.rows[0]);
    const existing = await this.sql.query<Row>(
      `SELECT tenant_id, namespace_id, state
       FROM tgs_namespaces
       WHERE tenant_id = $1 AND namespace_id = $2
       LIMIT 1`,
      [tenantId, namespaceId],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("NAMESPACE_NOT_FOUND");
    const namespace = namespaceFromRow(existing.rows[0]);
    if (namespace.state === "ACTIVE") return namespace;
    throw new TenantControlConflictError("NAMESPACE_ACTIVATION_NOT_ALLOWED");
  }

  async registerEntitlement(input: {
    tenantId: string;
    namespaceId: string;
    capability: string;
    entitlementId?: string;
  }): Promise<EntitlementRecord> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const capabilityKey = capability(input.capability);
    const entitlementId = input.entitlementId
      ? text(input.entitlementId, "ENTITLEMENT_ID_REQUIRED")
      : randomUUID();
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_entitlements (
         entitlement_id, tenant_id, namespace_id, capability, state
       )
       SELECT $4, n.tenant_id, n.namespace_id, $3, 'PROVISIONING'
       FROM tgs_namespaces n
       JOIN tgs_tenants t ON t.tenant_id = n.tenant_id
       WHERE n.tenant_id = $1
         AND n.namespace_id = $2
         AND n.state = 'ACTIVE'
         AND t.state = 'ACTIVE'
       ON CONFLICT (tenant_id, namespace_id, capability) DO NOTHING
       RETURNING entitlement_id, tenant_id, namespace_id, capability, state`,
      [tenantId, namespaceId, capabilityKey, entitlementId],
    );
    if (inserted.rows[0]) return entitlementFromRow(inserted.rows[0]);
    const existing = await this.sql.query<Row>(
      `SELECT entitlement_id, tenant_id, namespace_id, capability, state
       FROM tgs_entitlements
       WHERE tenant_id = $1 AND namespace_id = $2 AND capability = $3
       LIMIT 1`,
      [tenantId, namespaceId, capabilityKey],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("ENTITLEMENT_REGISTER_TARGET_INVALID");
    return entitlementFromRow(existing.rows[0]);
  }

  async activateEntitlement(entitlementIdInput: string): Promise<EntitlementRecord> {
    const entitlementId = text(entitlementIdInput, "ENTITLEMENT_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_entitlements e
       SET state = 'ACTIVE', updated_at = now()
       FROM tgs_namespaces n, tgs_tenants t
       WHERE e.entitlement_id = $1
         AND e.tenant_id = n.tenant_id
         AND e.namespace_id = n.namespace_id
         AND n.tenant_id = t.tenant_id
         AND e.state = 'PROVISIONING'
         AND n.state = 'ACTIVE'
         AND t.state = 'ACTIVE'
       RETURNING e.entitlement_id, e.tenant_id, e.namespace_id, e.capability, e.state`,
      [entitlementId],
    );
    if (updated.rows[0]) return entitlementFromRow(updated.rows[0]);
    const existing = await this.sql.query<Row>(
      `SELECT entitlement_id, tenant_id, namespace_id, capability, state
       FROM tgs_entitlements WHERE entitlement_id = $1 LIMIT 1`,
      [entitlementId],
    );
    if (!existing.rows[0]) throw new TenantControlConflictError("ENTITLEMENT_NOT_FOUND");
    const entitlement = entitlementFromRow(existing.rows[0]);
    if (entitlement.state === "ACTIVE") return entitlement;
    throw new TenantControlConflictError("ENTITLEMENT_ACTIVATION_NOT_ALLOWED");
  }
}

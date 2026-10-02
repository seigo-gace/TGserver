import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  PostgresTenantControlRegistry,
  TenantControlConflictError,
} from "./tenant-control-registry";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const next = this.responses.shift();
    if (!next) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: next as T[], rowCount: next.length };
  }
}

test("tenant registration starts PROVISIONING and activation is separate", async () => {
  const sql = new ScriptedSql([
    [{ tenant_id: "tenant-a", state: "PROVISIONING" }],
    [{ tenant_id: "tenant-a", state: "ACTIVE" }],
  ]);
  const registry = new PostgresTenantControlRegistry(sql);
  const registered = await registry.registerTenant("tenant-a");
  assert.equal(registered.state, "PROVISIONING");
  const active = await registry.activateTenant("tenant-a");
  assert.equal(active.state, "ACTIVE");
  assert.match(sql.calls[1].text, /state = 'PROVISIONING'/);
});

test("tenant registration and activation replay are idempotent", async () => {
  const sql = new ScriptedSql([
    [],
    [{ tenant_id: "tenant-a", state: "ACTIVE" }],
    [],
    [{ tenant_id: "tenant-a", state: "ACTIVE" }],
  ]);
  const registry = new PostgresTenantControlRegistry(sql);
  assert.equal((await registry.registerTenant("tenant-a")).state, "ACTIVE");
  assert.equal((await registry.activateTenant("tenant-a")).state, "ACTIVE");
});

test("namespace registration requires an ACTIVE tenant and starts PROVISIONING", async () => {
  const sql = new ScriptedSql([[
    { tenant_id: "tenant-a", namespace_id: "objects", state: "PROVISIONING" },
  ]]);
  const registry = new PostgresTenantControlRegistry(sql);
  const namespace = await registry.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  assert.equal(namespace.state, "PROVISIONING");
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
});

test("namespace registration fails closed when parent tenant is not eligible", async () => {
  const sql = new ScriptedSql([[], []]);
  const registry = new PostgresTenantControlRegistry(sql);
  await assert.rejects(
    () => registry.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" }),
    (error: unknown) => error instanceof TenantControlConflictError
      && error.code === "NAMESPACE_REGISTER_TARGET_INVALID",
  );
});

test("entitlement registration and activation require ACTIVE tenant and namespace", async () => {
  const entitlement = {
    entitlement_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "objects",
    capability: "object.write",
    state: "PROVISIONING",
  };
  const sql = new ScriptedSql([
    [entitlement],
    [{ ...entitlement, state: "ACTIVE" }],
  ]);
  const registry = new PostgresTenantControlRegistry(sql);
  const registered = await registry.registerEntitlement({
    tenantId: "tenant-a",
    namespaceId: "objects",
    capability: "object.write",
    entitlementId: entitlement.entitlement_id,
  });
  assert.equal(registered.state, "PROVISIONING");
  assert.match(sql.calls[0].text, /n\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
  const active = await registry.activateEntitlement(entitlement.entitlement_id);
  assert.equal(active.state, "ACTIVE");
  assert.match(sql.calls[1].text, /e\.state = 'PROVISIONING'/);
});

test("invalid entitlement capability is rejected before SQL", async () => {
  const sql = new ScriptedSql([]);
  const registry = new PostgresTenantControlRegistry(sql);
  await assert.rejects(
    () => registry.registerEntitlement({
      tenantId: "tenant-a",
      namespaceId: "objects",
      capability: "INVALID CAPABILITY",
    }),
    /ENTITLEMENT_CAPABILITY_INVALID/,
  );
  assert.equal(sql.calls.length, 0);
});

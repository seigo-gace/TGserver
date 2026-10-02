import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  PostgresRouteProvisioningRegistry,
  RouteProvisioningConflictError,
} from "./route-provisioning";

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

function routeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    route_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "namespace-a",
    route_key: "event.info",
    pool_id: "22222222-2222-4222-8222-222222222222",
    state: "READ_ONLY",
    active_generation: 0,
    created_at: "2026-10-03T00:00:00.000Z",
    updated_at: "2026-10-03T00:00:00.000Z",
    ...overrides,
  };
}

test("route registration starts READ_ONLY and resolves pool by logical key", async () => {
  const sql = new ScriptedSql([[routeRow()]]);
  const registry = new PostgresRouteProvisioningRegistry(sql);
  const route = await registry.registerRoute({
    tenantId: "tenant-a",
    namespaceId: "namespace-a",
    routeKey: "event.info",
    poolKey: "event-hot",
    routeId: "11111111-1111-4111-8111-111111111111",
  });

  assert.equal(route.state, "READ_ONLY");
  assert.equal(route.activeGeneration, 0);
  assert.match(sql.calls[0].text, /'READ_ONLY'/);
  assert.match(sql.calls[0].text, /p\.pool_key = \$5/);
});

test("same route registration is idempotent when scope and pool match", async () => {
  const sql = new ScriptedSql([
    [],
    [routeRow()],
    [{ pool_id: "22222222-2222-4222-8222-222222222222" }],
  ]);
  const registry = new PostgresRouteProvisioningRegistry(sql);
  const route = await registry.registerRoute({
    tenantId: "tenant-a",
    namespaceId: "namespace-a",
    routeKey: "event.info",
    poolKey: "event-hot",
  });

  assert.equal(route.routeId, "11111111-1111-4111-8111-111111111111");
  assert.equal(sql.calls.length, 3);
});

test("same route scope cannot be rebound to a different pool by replay", async () => {
  const sql = new ScriptedSql([
    [],
    [routeRow()],
    [{ pool_id: "99999999-9999-4999-8999-999999999999" }],
  ]);
  const registry = new PostgresRouteProvisioningRegistry(sql);
  await assert.rejects(
    () => registry.registerRoute({
      tenantId: "tenant-a",
      namespaceId: "namespace-a",
      routeKey: "event.info",
      poolKey: "other-pool",
    }),
    (error: unknown) => error instanceof RouteProvisioningConflictError
      && error.code === "ROUTE_REGISTRATION_MISMATCH",
  );
});

test("route activation requires an ACTIVE pool and is separately replay-safe", async () => {
  const sql = new ScriptedSql([[routeRow({ state: "ACTIVE" })]]);
  const registry = new PostgresRouteProvisioningRegistry(sql);
  const route = await registry.activateRoute("11111111-1111-4111-8111-111111111111");
  assert.equal(route.state, "ACTIVE");
  assert.match(sql.calls[0].text, /p\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /r\.state = 'READ_ONLY'/);
});

test("activation replay returns an already ACTIVE route but rejects other states", async () => {
  const alreadyActiveSql = new ScriptedSql([[], [routeRow({ state: "ACTIVE" })]]);
  const active = await new PostgresRouteProvisioningRegistry(alreadyActiveSql)
    .activateRoute("11111111-1111-4111-8111-111111111111");
  assert.equal(active.state, "ACTIVE");

  const blockedSql = new ScriptedSql([[], [routeRow({ state: "QUARANTINED" })]]);
  await assert.rejects(
    () => new PostgresRouteProvisioningRegistry(blockedSql)
      .activateRoute("11111111-1111-4111-8111-111111111111"),
    (error: unknown) => error instanceof RouteProvisioningConflictError
      && error.code === "ROUTE_ACTIVATION_NOT_ALLOWED",
  );
});

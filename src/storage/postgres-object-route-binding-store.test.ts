import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ObjectRouteBindingConflictError,
  PostgresObjectRouteBindingStore,
} from "./postgres-object-route-binding-store";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const rows = this.responses.shift();
    if (!rows) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: rows as T[], rowCount: rows.length };
  }
}

const objectId = "11111111-1111-4111-8111-111111111111";
const binding = {
  object_id: objectId,
  tenant_id: "tenant-a",
  namespace_id: "objects",
  route_key: "object-lane-a",
};

const input = {
  objectId,
  tenantId: "tenant-a",
  namespaceId: "objects",
  routeKey: "object-lane-a",
};

test("bind accepts only an existing logical object and registered active/read-only route", async () => {
  const sql = new ScriptedSql([[binding]]);
  const result = await new PostgresObjectRouteBindingStore(sql).bind(input);
  assert.deepEqual(result, input);
  assert.match(sql.calls[0].text, /JOIN tgs_routes/);
  assert.match(sql.calls[0].text, /r\.state IN \('ACTIVE','READ_ONLY'\)/);
  assert.equal(sql.calls[0].text.includes("telegram"), false);
});

test("same Object→Route replay is idempotent", async () => {
  const sql = new ScriptedSql([[], [binding]]);
  const result = await new PostgresObjectRouteBindingStore(sql).bind(input);
  assert.deepEqual(result, input);
});

test("one logical object cannot silently move to a different route", async () => {
  const sql = new ScriptedSql([[], [binding]]);
  await assert.rejects(
    new PostgresObjectRouteBindingStore(sql).bind({ ...input, routeKey: "other-route" }),
    (error: unknown) => {
      assert.equal(error instanceof ObjectRouteBindingConflictError, true);
      assert.equal((error as ObjectRouteBindingConflictError).code, "OBJECT_ROUTE_BIND_MISMATCH");
      return true;
    },
  );
});

test("binding lookup is tenant and namespace scoped", async () => {
  const sql = new ScriptedSql([[binding]]);
  const result = await new PostgresObjectRouteBindingStore(sql).get({
    objectId,
    tenantId: "tenant-a",
    namespaceId: "objects",
  });
  assert.equal(result?.routeKey, "object-lane-a");
  assert.deepEqual(sql.calls[0].params, [objectId, "tenant-a", "objects"]);
});

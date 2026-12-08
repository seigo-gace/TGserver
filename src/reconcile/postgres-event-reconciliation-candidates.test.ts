import test from "node:test";
import assert from "node:assert/strict";
import { hashOperationRequest, InMemoryOperationLedger } from "../control/operation-ledger";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresEventReconciliationCandidateSource } from "./postgres-event-reconciliation-candidates";

class FakeSql implements SqlExecutor {
  queryText = "";
  params: readonly unknown[] = [];
  constructor(private readonly ids: string[]) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.queryText = text;
    this.params = params;
    return {
      rows: this.ids.map((operation_id) => ({ operation_id })) as unknown as T[],
    };
  }
}

test("event candidate source filters EVENT_INGEST in SQL before applying batch limit", async () => {
  const ledger = new InMemoryOperationLedger();
  const event = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: "event-1",
    requestHash: hashOperationRequest({ event: 1 }),
  });
  await ledger.transition({
    operationId: event.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
  });
  const sql = new FakeSql([event.record.operationId]);
  const source = new PostgresEventReconciliationCandidateSource(sql, ledger);
  const records = await source.list({
    states: ["DELIVERING", "AMBIGUOUS_PROVIDER_ACK"],
    updatedBefore: "2100-01-01T00:00:00.000Z",
    limit: 10,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "EVENT_INGEST");
  assert.match(sql.queryText, /operation_kind = 'EVENT_INGEST'/);
  assert.match(sql.queryText, /LIMIT \$3/);
  assert.equal(sql.params[2], 10);
});

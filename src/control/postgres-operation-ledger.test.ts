import test from "node:test";
import assert from "node:assert/strict";
import {
  hashOperationRequest,
  IdempotencyConflictError,
  OperationStateConflictError,
} from "./operation-ledger";
import {
  PostgresOperationLedger,
  SqlExecutor,
  SqlQueryResult,
} from "./postgres-operation-ledger";

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operation_id: "11111111-1111-4111-8111-111111111111",
    operation_kind: "EVENT_INGEST",
    tenant_id: "tenant-a",
    namespace_id: "logs",
    idempotency_key: "req-1",
    request_hash: hashOperationRequest({ message: "hello" }),
    state: "PENDING",
    attempt_count: 0,
    provider_id: null,
    bot_slot_id: null,
    chat_id: null,
    message_thread_id: null,
    message_id: null,
    telegram_file_id: null,
    telegram_file_unique_id: null,
    topic_generation: null,
    manifest_version: null,
    last_error_code: null,
    created_at: "2026-10-02T08:00:00.000Z",
    updated_at: "2026-10-02T08:00:00.000Z",
    ...overrides,
  };
}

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

test("PostgresOperationLedger begin returns inserted durable record", async () => {
  const inserted = row();
  const sql = new ScriptedSql([[inserted]]);
  const ledger = new PostgresOperationLedger(sql);
  const result = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: "req-1",
    requestHash: String(inserted.request_hash),
    operationId: String(inserted.operation_id),
  });

  assert.equal(result.created, true);
  assert.equal(result.record.state, "PENDING");
  assert.match(sql.calls[0].text, /ON CONFLICT/);
  assert.deepEqual(sql.calls[0].params.slice(1, 6), [
    "EVENT_INGEST",
    "tenant-a",
    "logs",
    "req-1",
    inserted.request_hash,
  ]);
});

test("PostgresOperationLedger rejects conflicting idempotency payload", async () => {
  const existing = row();
  const sql = new ScriptedSql([[], [existing]]);
  const ledger = new PostgresOperationLedger(sql);

  await assert.rejects(
    () => ledger.begin({
      kind: "EVENT_INGEST",
      scope: { tenantId: "tenant-a", namespaceId: "logs" },
      idempotencyKey: "req-1",
      requestHash: hashOperationRequest({ message: "different" }),
    }),
    IdempotencyConflictError,
  );
});

test("PostgresOperationLedger lists stale recovery states in deterministic order", async () => {
  const ambiguous = row({
    operation_id: "22222222-2222-4222-8222-222222222222",
    state: "AMBIGUOUS_PROVIDER_ACK",
    updated_at: "2026-10-02T08:02:00.000Z",
  });
  const delivering = row({
    operation_id: "11111111-1111-4111-8111-111111111111",
    state: "DELIVERING",
    updated_at: "2026-10-02T08:01:00.000Z",
  });
  const sql = new ScriptedSql([[delivering, ambiguous]]);
  const ledger = new PostgresOperationLedger(sql);

  const result = await ledger.list({
    states: ["DELIVERING", "AMBIGUOUS_PROVIDER_ACK"],
    updatedBefore: "2026-10-02T08:05:00.000Z",
    limit: 25,
  });

  assert.deepEqual(result.map((item) => item.state), [
    "DELIVERING",
    "AMBIGUOUS_PROVIDER_ACK",
  ]);
  assert.match(sql.calls[0].text, /ORDER BY updated_at ASC, operation_id ASC/);
  assert.deepEqual(sql.calls[0].params, [
    ["DELIVERING", "AMBIGUOUS_PROVIDER_ACK"],
    "2026-10-02T08:05:00.000Z",
    25,
  ]);
});

test("PostgresOperationLedger transition uses state compare-and-set", async () => {
  const current = row();
  const updated = row({
    state: "DELIVERING",
    attempt_count: 1,
    updated_at: "2026-10-02T08:01:00.000Z",
  });
  const sql = new ScriptedSql([[current], [updated]]);
  const ledger = new PostgresOperationLedger(sql);

  const result = await ledger.transition({
    operationId: String(current.operation_id),
    expected: "PENDING",
    to: "DELIVERING",
    incrementAttempt: true,
  });

  assert.equal(result.state, "DELIVERING");
  assert.equal(result.attemptCount, 1);
  assert.match(sql.calls[1].text, /state = ANY\(\$14::text\[\]\)/);
  assert.deepEqual(sql.calls[1].params[13], ["PENDING"]);
});

test("PostgresOperationLedger maps exact Telegram locator after commit", async () => {
  const current = row({ state: "DELIVERING", attempt_count: 1 });
  const updated = row({
    state: "TELEGRAM_COMMITTED",
    attempt_count: 1,
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    chat_id: "-1001",
    message_thread_id: "77",
    message_id: "9001",
    updated_at: "2026-10-02T08:01:00.000Z",
  });
  const sql = new ScriptedSql([[current], [updated]]);
  const ledger = new PostgresOperationLedger(sql);

  const result = await ledger.transition({
    operationId: String(current.operation_id),
    expected: "DELIVERING",
    to: "TELEGRAM_COMMITTED",
    locator: {
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: "-1001",
      messageThreadId: 77,
      messageId: 9001,
    },
  });

  assert.equal(result.state, "TELEGRAM_COMMITTED");
  assert.equal(result.locator?.chatId, "-1001");
  assert.equal(result.locator?.messageThreadId, 77);
  assert.equal(result.locator?.messageId, 9001);
});

test("PostgresOperationLedger reports latest state after a lost CAS race", async () => {
  const current = row();
  const latest = row({ state: "DELIVERING", attempt_count: 1 });
  const sql = new ScriptedSql([[current], [], [latest]]);
  const ledger = new PostgresOperationLedger(sql);

  await assert.rejects(
    () => ledger.transition({
      operationId: String(current.operation_id),
      expected: "PENDING",
      to: "DELIVERING",
      incrementAttempt: true,
    }),
    (error: unknown) => {
      assert.ok(error instanceof OperationStateConflictError);
      assert.equal(error.actual, "DELIVERING");
      return true;
    },
  );
});

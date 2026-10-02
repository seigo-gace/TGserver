import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { ProviderReceiptConflictError } from "./provider-receipt-store";
import { PostgresProviderReceiptStore } from "./postgres-provider-receipt-store";

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operation_id: "11111111-1111-4111-8111-111111111111",
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    chat_id: "-1001",
    message_thread_id: "77",
    message_id: "9001",
    telegram_file_id: null,
    telegram_file_unique_id: null,
    topic_generation: null,
    manifest_version: null,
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

const locator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 9001,
};

test("provider receipt store persists exact locator with insert-once semantics", async () => {
  const sql = new ScriptedSql([[row()]]);
  const store = new PostgresProviderReceiptStore(sql);
  await store.record("11111111-1111-4111-8111-111111111111", locator);
  assert.match(sql.calls[0].text, /ON CONFLICT \(operation_id\) DO NOTHING/);
  assert.deepEqual(sql.calls[0].params.slice(0, 6), [
    "11111111-1111-4111-8111-111111111111",
    "hosted",
    "bot-a",
    "-1001",
    77,
    9001,
  ]);
});

test("same receipt is idempotent after conflict", async () => {
  const sql = new ScriptedSql([[], [row()]]);
  const store = new PostgresProviderReceiptStore(sql);
  await store.record("11111111-1111-4111-8111-111111111111", locator);
  assert.equal(sql.calls.length, 2);
});

test("different receipt for same operation fails closed", async () => {
  const sql = new ScriptedSql([[], [row({ message_id: "9002" })]]);
  const store = new PostgresProviderReceiptStore(sql);
  await assert.rejects(
    () => store.record("11111111-1111-4111-8111-111111111111", locator),
    ProviderReceiptConflictError,
  );
});

test("provider receipt store maps durable locator", async () => {
  const sql = new ScriptedSql([[row()]]);
  const store = new PostgresProviderReceiptStore(sql);
  const stored = await store.get("11111111-1111-4111-8111-111111111111");
  assert.ok(stored);
  assert.equal(stored.providerId, locator.providerId);
  assert.equal(stored.botSlotId, locator.botSlotId);
  assert.equal(stored.chatId, locator.chatId);
  assert.equal(stored.messageThreadId, locator.messageThreadId);
  assert.equal(stored.messageId, locator.messageId);
  assert.equal(stored.fileId, undefined);
  assert.equal(stored.fileUniqueId, undefined);
  assert.equal(stored.generation, undefined);
  assert.equal(stored.manifestVersion, undefined);
});

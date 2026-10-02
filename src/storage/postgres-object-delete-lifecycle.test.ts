import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ObjectDeleteLifecycleConflictError,
  PostgresObjectDeleteLifecycle,
} from "./postgres-object-delete-lifecycle";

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

function chunk(index: number, messageId: number) {
  return {
    object_id: objectId,
    version: "1",
    chunk_index: String(index),
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    chat_id: "-1001",
    message_thread_id: "77",
    message_id: String(messageId),
    telegram_file_id: `file-${index}`,
    telegram_file_unique_id: `unique-${index}`,
  };
}

test("begin tombstones logical object and snapshots ordered primary locators", async () => {
  const sql = new ScriptedSql([[chunk(1, 901), chunk(2, 902)]]);
  const target = await new PostgresObjectDeleteLifecycle(sql).begin({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
  });
  assert.equal(target.objectId, objectId);
  assert.equal(target.version, 1);
  assert.equal(target.chunks.length, 2);
  assert.equal(target.chunks[0].locator.messageId, 901);
  assert.equal(target.chunks[1].locator.fileId, "file-2");
  assert.match(sql.calls[0].text, /state = 'TOMBSTONED'/);
  assert.match(sql.calls[0].text, /v\.state = 'COMMITTED'/);
});

test("zero-byte committed object can enter tombstone with no physical chunks", async () => {
  const sql = new ScriptedSql([[
    {
      object_id: objectId,
      version: "1",
      chunk_index: null,
      provider_id: null,
      bot_slot_id: null,
      chat_id: null,
      message_thread_id: null,
      message_id: null,
      telegram_file_id: null,
      telegram_file_unique_id: null,
    },
  ]]);
  const target = await new PostgresObjectDeleteLifecycle(sql).begin({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
  });
  assert.deepEqual(target.chunks, []);
});

test("finalize requires all primary delete attempts proven and replicas retired", async () => {
  const sql = new ScriptedSql([[{ object_id: objectId }]]);
  await new PostgresObjectDeleteLifecycle(sql).finalize({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
  });
  assert.match(sql.calls[0].text, /d\.state NOT IN \('DELETED','CLEANED'\)/);
  assert.match(sql.calls[0].text, /r\.state <> 'RETIRED'/);
  assert.match(sql.calls[0].text, /SET state = 'DELETED'/);
});

test("finalize replay is idempotent after object is already deleted", async () => {
  const sql = new ScriptedSql([[], [{ state: "DELETED", current_version: "1" }]]);
  await new PostgresObjectDeleteLifecycle(sql).finalize({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
  });
  assert.equal(sql.calls.length, 2);
});

test("finalize refuses unresolved physical deletion or replica state", async () => {
  const sql = new ScriptedSql([[], [{ state: "TOMBSTONED", current_version: "1" }]]);
  await assert.rejects(
    new PostgresObjectDeleteLifecycle(sql).finalize({
      tenantId: "tenant-a",
      namespaceId: "objects",
      objectId,
      version: 1,
    }),
    (error: unknown) => {
      assert.equal(error instanceof ObjectDeleteLifecycleConflictError, true);
      assert.equal((error as ObjectDeleteLifecycleConflictError).code, "OBJECT_DELETE_FINALIZE_NOT_READY");
      return true;
    },
  );
});

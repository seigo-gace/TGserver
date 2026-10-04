import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresObjectReplicaReadStore } from "./postgres-object-replica-read-store";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly rows: Array<Record<string, unknown>>) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    return { rows: this.rows as T[], rowCount: this.rows.length };
  }
}

const objectId = "11111111-1111-4111-8111-111111111111";
const replicaA = "22222222-2222-4222-8222-222222222222";
const replicaB = "33333333-3333-4333-8333-333333333333";

function row(replicaId: string, replicaIndex: number, chunkIndex: number, fileId: string) {
  return {
    replica_id: replicaId,
    replica_index: replicaIndex,
    chunk_count: 2,
    chunk_index: chunkIndex,
    chunk_bytes: 3,
    chunk_sha256: (chunkIndex === 1 ? "a" : "b").repeat(64),
    provider_id: "hosted",
    bot_slot_id: "bot-b",
    chat_id: "-1002",
    message_thread_id: 88,
    message_id: 900 + chunkIndex + replicaIndex * 10,
    telegram_file_id: fileId,
    telegram_file_unique_id: null,
  };
}

test("healthy replica read view returns deterministic replica/chunk order", async () => {
  const sql = new ScriptedSql([
    row(replicaA, 1, 1, "a1"),
    row(replicaA, 1, 2, "a2"),
    row(replicaB, 2, 1, "b1"),
    row(replicaB, 2, 2, "b2"),
  ]);
  const candidates = await new PostgresObjectReplicaReadStore(sql).listHealthyCandidates({
    objectId,
    version: 1,
  });
  assert.deepEqual(candidates.map((item) => item.replicaIndex), [1, 2]);
  assert.deepEqual(candidates[0].chunks.map((chunk) => chunk.locator.fileId), ["a1", "a2"]);
  assert.match(sql.calls[0].text, /r\.state = 'HEALTHY'/);
  assert.match(sql.calls[0].text, /v\.state = 'COMMITTED'/);
});

test("incomplete HEALTHY replica is rejected rather than partially read", async () => {
  const sql = new ScriptedSql([row(replicaA, 1, 1, "a1")]);
  await assert.rejects(
    new PostgresObjectReplicaReadStore(sql).listHealthyCandidates({ objectId, version: 1 }),
    /REPLICA_CHUNK_COUNT_MISMATCH/,
  );
});

test("zero-chunk replica candidate is valid for zero-byte object", async () => {
  const sql = new ScriptedSql([{
    replica_id: replicaA,
    replica_index: 1,
    chunk_count: 0,
    chunk_index: null,
    chunk_bytes: null,
    chunk_sha256: null,
    provider_id: null,
    bot_slot_id: null,
    chat_id: null,
    message_thread_id: null,
    message_id: null,
    telegram_file_id: null,
    telegram_file_unique_id: null,
  }]);
  const candidates = await new PostgresObjectReplicaReadStore(sql).listHealthyCandidates({
    objectId,
    version: 1,
  });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].chunks, []);
});

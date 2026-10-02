import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  PostgresVNextObjectReplicaStore,
  VNextObjectReplicaConflictError,
} from "./postgres-object-replica-store";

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

const replicaId = "11111111-1111-4111-8111-111111111111";
const objectId = "22222222-2222-4222-8222-222222222222";
const createdAt = "2026-10-03T00:00:00.000Z";

function row(state = "STAGING"): Record<string, unknown> {
  return {
    replica_id: replicaId,
    object_id: objectId,
    version: 1,
    replica_index: 1,
    state,
    target_class: "REPLICA",
    last_error_code: null,
    created_at: createdAt,
    verified_at: state === "HEALTHY" ? createdAt : null,
    updated_at: createdAt,
  };
}

test("registerReplica returns a durable staged replica record", async () => {
  const sql = new ScriptedSql([[row()]]);
  const store = new PostgresVNextObjectReplicaStore(sql);
  const replica = await store.registerReplica({
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    targetClass: "REPLICA",
  });
  assert.equal(replica.replicaId, replicaId);
  assert.equal(replica.objectId, objectId);
  assert.equal(replica.state, "STAGING");
  assert.equal(sql.calls.length, 1);
});

test("registerReplica fails closed when a logical replay changes durable identity", async () => {
  const sql = new ScriptedSql([[], [row()]]);
  const store = new PostgresVNextObjectReplicaStore(sql);
  await assert.rejects(
    () => store.registerReplica({
      replicaId: "33333333-3333-4333-8333-333333333333",
      objectId,
      version: 1,
      replicaIndex: 1,
      targetClass: "REPLICA",
    }),
    (error: unknown) => error instanceof VNextObjectReplicaConflictError
      && error.code === "REPLICA_REPLAY_MISMATCH",
  );
});

test("stageChunks rejects non-contiguous replica chunk order before SQL mutation", async () => {
  const sql = new ScriptedSql([]);
  const store = new PostgresVNextObjectReplicaStore(sql);
  await assert.rejects(
    () => store.stageChunks(replicaId, [{
      index: 2,
      bytes: 7,
      sha256: "a".repeat(64),
      locator: {
        providerId: "hosted",
        botSlotId: "bot-b",
        chatId: "-1002",
        messageThreadId: 88,
        messageId: 1001,
        fileId: "replica-file",
      },
    }]),
    (error: unknown) => error instanceof VNextObjectReplicaConflictError
      && error.code === "REPLICA_CHUNK_ORDER_INVALID",
  );
  assert.equal(sql.calls.length, 0);
});

test("markHealthy is idempotent after a replica has already passed verification", async () => {
  const sql = new ScriptedSql([[], [row("HEALTHY")]]);
  const store = new PostgresVNextObjectReplicaStore(sql);
  const replica = await store.markHealthy(replicaId);
  assert.equal(replica.state, "HEALTHY");
  assert.equal(replica.verifiedAt, createdAt);
});

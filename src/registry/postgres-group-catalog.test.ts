import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  GroupCatalogConflictError,
  PostgresGroupCatalog,
} from "./postgres-group-catalog";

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

const CREATED = "2026-10-02T14:00:00.000Z";

function poolRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pool_id: "11111111-1111-4111-8111-111111111111",
    pool_key: "event-default",
    storage_class: "EVENT",
    state: "VERIFYING",
    created_at: CREATED,
    updated_at: CREATED,
    ...overrides,
  };
}

function groupRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    group_id: "22222222-2222-4222-8222-222222222222",
    group_key: "TGS-VN-EVENT-01",
    pool_id: "11111111-1111-4111-8111-111111111111",
    provider_id: "hosted-vnext",
    bot_slot_id: "TGS-VN-BOT-A",
    telegram_chat_id: "-1003921210114",
    shard_key: "event-01",
    state: "VERIFYING",
    created_at: CREATED,
    updated_at: CREATED,
    ...overrides,
  };
}

test("registerPool creates a non-active pool and keeps storage class explicit", async () => {
  const sql = new ScriptedSql([[poolRow()]]);
  const catalog = new PostgresGroupCatalog(sql);
  const pool = await catalog.registerPool({
    poolId: "11111111-1111-4111-8111-111111111111",
    poolKey: "event-default",
    storageClass: "EVENT",
  });
  assert.equal(pool.state, "VERIFYING");
  assert.equal(pool.storageClass, "EVENT");
  assert.match(sql.calls[0].text, /ON CONFLICT \(pool_key\) DO NOTHING/);
});

test("pool registration replay is idempotent only for the same storage class", async () => {
  const sql = new ScriptedSql([[], [poolRow()]]);
  const catalog = new PostgresGroupCatalog(sql);
  const pool = await catalog.registerPool({
    poolKey: "event-default",
    storageClass: "EVENT",
  });
  assert.equal(pool.poolKey, "event-default");

  const mismatchSql = new ScriptedSql([[], [poolRow()]]);
  const mismatchCatalog = new PostgresGroupCatalog(mismatchSql);
  await assert.rejects(
    () => mismatchCatalog.registerPool({
      poolKey: "event-default",
      storageClass: "OBJECT",
    }),
    (error: unknown) => error instanceof GroupCatalogConflictError
      && error.code === "POOL_REGISTRATION_MISMATCH",
  );
});

test("registerGroup persists a stable logical group key and Telegram chat identity", async () => {
  const sql = new ScriptedSql([[poolRow({ state: "ACTIVE" })], [groupRow()]]);
  const catalog = new PostgresGroupCatalog(sql);
  const group = await catalog.registerGroup({
    groupId: "22222222-2222-4222-8222-222222222222",
    groupKey: "TGS-VN-EVENT-01",
    poolKey: "event-default",
    providerId: "hosted-vnext",
    botSlotId: "TGS-VN-BOT-A",
    telegramChatId: "-1003921210114",
    shardKey: "event-01",
  });
  assert.equal(group.groupKey, "TGS-VN-EVENT-01");
  assert.equal(group.telegramChatId, "-1003921210114");
  assert.equal(group.state, "VERIFYING");
  assert.match(sql.calls[1].text, /group_key/);
});

test("same logical group replay rejects changed physical identity", async () => {
  const sql = new ScriptedSql([
    [poolRow({ state: "ACTIVE" })],
    [],
    [groupRow()],
  ]);
  const catalog = new PostgresGroupCatalog(sql);
  await assert.rejects(
    () => catalog.registerGroup({
      groupKey: "TGS-VN-EVENT-01",
      poolKey: "event-default",
      providerId: "hosted-vnext",
      botSlotId: "TGS-VN-BOT-A",
      telegramChatId: "-1000000000000",
      shardKey: "event-01",
    }),
    (error: unknown) => error instanceof GroupCatalogConflictError
      && error.code === "GROUP_REGISTRATION_MISMATCH",
  );
});

test("one Telegram supergroup cannot be registered under two logical keys", async () => {
  const sql = new ScriptedSql([
    [poolRow({ state: "ACTIVE" })],
    [],
    [],
    [groupRow()],
  ]);
  const catalog = new PostgresGroupCatalog(sql);
  await assert.rejects(
    () => catalog.registerGroup({
      groupKey: "TGS-VN-EVENT-OTHER",
      poolKey: "event-default",
      providerId: "hosted-vnext",
      botSlotId: "TGS-VN-BOT-A",
      telegramChatId: "-1003921210114",
      shardKey: "event-02",
    }),
    (error: unknown) => error instanceof GroupCatalogConflictError
      && error.code === "TELEGRAM_CHAT_ID_ALREADY_REGISTERED",
  );
});

test("activation requires an ACTIVE pool and remains idempotent", async () => {
  const sql = new ScriptedSql([[groupRow({ state: "ACTIVE" })]]);
  const catalog = new PostgresGroupCatalog(sql);
  const group = await catalog.activateGroup("TGS-VN-EVENT-01");
  assert.equal(group.state, "ACTIVE");
  assert.match(sql.calls[0].text, /p\.state = 'ACTIVE'/);

  const replaySql = new ScriptedSql([[], [groupRow({ state: "ACTIVE" })]]);
  const replayCatalog = new PostgresGroupCatalog(replaySql);
  const replay = await replayCatalog.activateGroup("TGS-VN-EVENT-01");
  assert.equal(replay.state, "ACTIVE");
});

test("register state cannot bypass verification by inserting ACTIVE directly", async () => {
  const catalog = new PostgresGroupCatalog(new ScriptedSql([]));
  await assert.rejects(
    () => catalog.registerPool({
      poolKey: "event-default",
      storageClass: "EVENT",
      initialState: "ACTIVE",
    }),
    /GROUP_REGISTER_STATE_INVALID/,
  );
});

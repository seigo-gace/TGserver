import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  PostgresRoutingRegistry,
  RoutingRegistryConflictError,
} from "./postgres-routing-registry";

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

function bindingRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    route_id: "11111111-1111-4111-8111-111111111111",
    pool_id: "22222222-2222-4222-8222-222222222222",
    pool_key: "event-hot",
    storage_class: "EVENT",
    group_id: "33333333-3333-4333-8333-333333333333",
    shard_key: "shard-01",
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    telegram_chat_id: "-100900",
    telegram_thread_id: "77",
    generation: "2",
    ...overrides,
  };
}

function reservationRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    topic_generation_id: "44444444-4444-4444-8444-444444444444",
    route_id: "11111111-1111-4111-8111-111111111111",
    group_id: "33333333-3333-4333-8333-333333333333",
    generation: "2",
    reservation_key: "rotate-2",
    state: "PROVISIONING",
    telegram_thread_id: null,
    ...overrides,
  };
}

test("resolveActive returns exact purpose-pool shard and topic generation", async () => {
  const sql = new ScriptedSql([[bindingRow()]]);
  const registry = new PostgresRoutingRegistry(sql);
  const binding = await registry.resolveActive("tenant-a", "logs", "route-x");
  assert.deepEqual(binding, {
    routeId: "11111111-1111-4111-8111-111111111111",
    poolId: "22222222-2222-4222-8222-222222222222",
    poolKey: "event-hot",
    storageClass: "EVENT",
    groupId: "33333333-3333-4333-8333-333333333333",
    shardKey: "shard-01",
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-100900",
    messageThreadId: 77,
    generation: 2,
  });
  assert.match(sql.calls[0].text, /r\.active_generation/);
  assert.match(sql.calls[0].text, /p\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /g\.state = 'ACTIVE'/);
});

test("listActiveGroups exposes shard candidates without selecting by guessed thresholds", async () => {
  const sql = new ScriptedSql([[
    {
      group_id: "g1",
      pool_id: "p1",
      shard_key: "shard-01",
      provider_id: "hosted",
      bot_slot_id: "bot-a",
      telegram_chat_id: "-1001",
    },
    {
      group_id: "g2",
      pool_id: "p1",
      shard_key: "shard-02",
      provider_id: "hosted",
      bot_slot_id: "bot-b",
      telegram_chat_id: "-1002",
    },
  ]]);
  const registry = new PostgresRoutingRegistry(sql);
  const groups = await registry.listActiveGroups("p1");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].shardKey, "shard-01");
  assert.equal(groups[1].shardKey, "shard-02");
  assert.match(sql.calls[0].text, /ORDER BY shard_key ASC/);
});

test("reserveNextGeneration creates one PROVISIONING generation from active route", async () => {
  const sql = new ScriptedSql([[reservationRow()]]);
  const registry = new PostgresRoutingRegistry(sql);
  const reservation = await registry.reserveNextGeneration({
    routeId: "11111111-1111-4111-8111-111111111111",
    groupId: "33333333-3333-4333-8333-333333333333",
    reservationKey: "rotate-2",
    topicGenerationId: "44444444-4444-4444-8444-444444444444",
  });
  assert.equal(reservation.state, "PROVISIONING");
  assert.equal(reservation.generation, 2);
  assert.match(sql.calls[0].text, /FOR UPDATE/);
  assert.match(sql.calls[0].text, /active_generation \+ 1/);
});

test("same rotation reservation is idempotent", async () => {
  const sql = new ScriptedSql([[], [reservationRow()]]);
  const registry = new PostgresRoutingRegistry(sql);
  const reservation = await registry.reserveNextGeneration({
    routeId: "11111111-1111-4111-8111-111111111111",
    groupId: "33333333-3333-4333-8333-333333333333",
    reservationKey: "rotate-2",
  });
  assert.equal(reservation.topicGenerationId, "44444444-4444-4444-8444-444444444444");
  assert.equal(sql.calls.length, 2);
});

test("competing topic reservation fails closed instead of creating two active successors", async () => {
  const sql = new ScriptedSql([[], []]);
  const registry = new PostgresRoutingRegistry(sql);
  await assert.rejects(
    () => registry.reserveNextGeneration({
      routeId: "11111111-1111-4111-8111-111111111111",
      groupId: "33333333-3333-4333-8333-333333333333",
      reservationKey: "competing-rotation",
    }),
    (error: unknown) => {
      assert.ok(error instanceof RoutingRegistryConflictError);
      assert.equal(error.code, "TOPIC_PROVISIONING_BUSY");
      return true;
    },
  );
});

test("activateReservedGeneration atomically advances route generation", async () => {
  const sql = new ScriptedSql([[bindingRow()]]);
  const registry = new PostgresRoutingRegistry(sql);
  const binding = await registry.activateReservedGeneration({
    routeId: "11111111-1111-4111-8111-111111111111",
    reservationKey: "rotate-2",
    messageThreadId: 77,
  });
  assert.equal(binding.generation, 2);
  assert.equal(binding.messageThreadId, 77);
  assert.match(sql.calls[0].text, /previous_generation/);
  assert.match(sql.calls[0].text, /'SEALED'/);
  assert.match(sql.calls[0].text, /active_generation = c\.generation/);
});

test("activation retry returns the already active binding only for the same thread", async () => {
  const sql = new ScriptedSql([[], [bindingRow()]]);
  const registry = new PostgresRoutingRegistry(sql);
  const binding = await registry.activateReservedGeneration({
    routeId: "11111111-1111-4111-8111-111111111111",
    reservationKey: "rotate-2",
    messageThreadId: 77,
  });
  assert.equal(binding.messageThreadId, 77);
});

test("activation retry with a different Telegram thread fails closed", async () => {
  const sql = new ScriptedSql([[], [bindingRow({ telegram_thread_id: "88" })]]);
  const registry = new PostgresRoutingRegistry(sql);
  await assert.rejects(
    () => registry.activateReservedGeneration({
      routeId: "11111111-1111-4111-8111-111111111111",
      reservationKey: "rotate-2",
      messageThreadId: 77,
    }),
    (error: unknown) => {
      assert.ok(error instanceof RoutingRegistryConflictError);
      assert.equal(error.code, "TOPIC_THREAD_ID_MISMATCH");
      return true;
    },
  );
});

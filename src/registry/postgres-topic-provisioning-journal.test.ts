import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  PostgresTopicProvisioningJournal,
  TopicProvisioningJournalConflictError,
} from "./postgres-topic-provisioning-journal";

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

function attemptRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attempt_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    topic_generation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    route_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    group_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    reservation_key: "rotate-2",
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    telegram_chat_id: "-100900",
    topic_name: "route-x-g2",
    state: "REQUESTED",
    attempt_count: "1",
    telegram_thread_id: null,
    last_error_code: null,
    created_at: "2026-10-02T10:00:00.000Z",
    updated_at: "2026-10-02T10:00:00.000Z",
    ...overrides,
  };
}

const BEGIN_INPUT = {
  attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  topicGenerationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  routeId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  groupId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  reservationKey: "rotate-2",
  topicName: "route-x-g2",
};

test("begin durably snapshots Telegram create target before provider side effect", async () => {
  const sql = new ScriptedSql([[attemptRow()]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const result = await journal.begin(BEGIN_INPUT);
  assert.equal(result.createAllowed, true);
  assert.equal(result.attempt.providerId, "hosted");
  assert.equal(result.attempt.botSlotId, "bot-a");
  assert.equal(result.attempt.chatId, "-100900");
  assert.equal(result.attempt.topicName, "route-x-g2");
  assert.match(sql.calls[0].text, /JOIN tgs_groups/);
  assert.match(sql.calls[0].text, /ON CONFLICT \(topic_generation_id\) DO NOTHING/);
});

test("existing REQUESTED attempt never grants a second create claim", async () => {
  const sql = new ScriptedSql([[], [attemptRow()]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const result = await journal.begin(BEGIN_INPUT);
  assert.equal(result.createAllowed, false);
  assert.equal(result.attempt.state, "REQUESTED");
});

test("only one retry claimant can reopen explicit NOT_COMMITTED state", async () => {
  const sql = new ScriptedSql([[
    attemptRow({ state: "REQUESTED", attempt_count: "2" }),
  ]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const result = await journal.retryNotCommitted(BEGIN_INPUT.attemptId);
  assert.equal(result.createAllowed, true);
  assert.equal(result.attempt.attemptCount, 2);
  assert.match(sql.calls[0].text, /state = 'NOT_COMMITTED'/);
});

test("losing retry claimant receives createAllowed=false", async () => {
  const sql = new ScriptedSql([[], [attemptRow({ state: "REQUESTED", attempt_count: "2" })]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const result = await journal.retryNotCommitted(BEGIN_INPUT.attemptId);
  assert.equal(result.createAllowed, false);
  assert.equal(result.attempt.state, "REQUESTED");
});

test("recordCreated is idempotent only for the same Telegram thread", async () => {
  const sql = new ScriptedSql([[], [attemptRow({ state: "CREATED", telegram_thread_id: "77" })]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const result = await journal.recordCreated(BEGIN_INPUT.attemptId, 77);
  assert.equal(result.state, "CREATED");
  assert.equal(result.messageThreadId, 77);
});

test("recordCreated fails closed on a different Telegram thread", async () => {
  const sql = new ScriptedSql([[], [attemptRow({ state: "CREATED", telegram_thread_id: "88" })]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  await assert.rejects(
    () => journal.recordCreated(BEGIN_INPUT.attemptId, 77),
    (error: unknown) => {
      assert.ok(error instanceof TopicProvisioningJournalConflictError);
      assert.equal(error.code, "TOPIC_PROVISION_THREAD_ID_MISMATCH");
      return true;
    },
  );
});

test("reconciliation candidates are bounded and include uncertain/created attempts", async () => {
  const sql = new ScriptedSql([[
    attemptRow({ state: "AMBIGUOUS", last_error_code: "TOPIC_CREATE_ACK_UNKNOWN" }),
    attemptRow({
      attempt_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      state: "CREATED",
      telegram_thread_id: "77",
    }),
  ]]);
  const journal = new PostgresTopicProvisioningJournal(sql);
  const rows = await journal.listReconciliationCandidates(25);
  assert.equal(rows.length, 2);
  assert.match(sql.calls[0].text, /REQUESTED','CREATED','AMBIGUOUS/);
  assert.deepEqual(sql.calls[0].params, [25]);
});

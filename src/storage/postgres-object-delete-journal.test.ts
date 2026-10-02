import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ObjectDeleteJournalConflictError,
  PostgresObjectDeleteJournal,
} from "./postgres-object-delete-journal";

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

const attemptId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const objectId = "33333333-3333-4333-8333-333333333333";
const locator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 901,
  fileId: "file-1",
  fileUniqueId: "unique-1",
};

function row(state = "REQUESTED", attemptCount = 1, lastErrorCode: string | null = null) {
  return {
    attempt_id: attemptId,
    operation_id: operationId,
    object_id: objectId,
    version: "1",
    chunk_index: "1",
    provider_id: locator.providerId,
    bot_slot_id: locator.botSlotId,
    chat_id: locator.chatId,
    message_thread_id: String(locator.messageThreadId),
    message_id: String(locator.messageId),
    telegram_file_id: locator.fileId,
    telegram_file_unique_id: locator.fileUniqueId,
    state,
    attempt_count: String(attemptCount),
    last_error_code: lastErrorCode,
  };
}

function beginInput() {
  return {
    attemptId,
    operationId,
    objectId,
    version: 1,
    chunkIndex: 1,
    locator,
  };
}

test("delete journal snapshots exact committed chunk before destructive mutation", async () => {
  const sql = new ScriptedSql([[row()]]);
  const result = await new PostgresObjectDeleteJournal(sql).begin(beginInput());
  assert.equal(result.deleteAllowed, true);
  assert.deepEqual(result.attempt.locator, locator);
  assert.match(sql.calls[0].text, /operation_kind = 'OBJECT_DELETE'/);
  assert.match(sql.calls[0].text, /c\.message_id = \$10/);
});

test("same delete snapshot replay does not allow a second Telegram delete", async () => {
  const sql = new ScriptedSql([[], [row("REQUESTED")]]);
  const result = await new PostgresObjectDeleteJournal(sql).begin(beginInput());
  assert.equal(result.deleteAllowed, false);
  assert.equal(result.attempt.attemptId, attemptId);
});

test("replay with a different locator is rejected", async () => {
  const sql = new ScriptedSql([[], [row("REQUESTED")]]);
  await assert.rejects(
    new PostgresObjectDeleteJournal(sql).begin({
      ...beginInput(),
      locator: { ...locator, messageId: 902 },
    }),
    (error: unknown) => {
      assert.equal(error instanceof ObjectDeleteJournalConflictError, true);
      assert.equal((error as ObjectDeleteJournalConflictError).code, "OBJECT_DELETE_ATTEMPT_MISMATCH");
      return true;
    },
  );
});

test("only proven NOT_COMMITTED delete attempts are retryable", async () => {
  const retrySql = new ScriptedSql([[row("REQUESTED", 2)]]);
  const retry = await new PostgresObjectDeleteJournal(retrySql).retryNotCommitted(attemptId);
  assert.equal(retry.deleteAllowed, true);
  assert.equal(retry.attempt.attemptCount, 2);

  const ambiguousSql = new ScriptedSql([[], [row("AMBIGUOUS", 1, "TELEGRAM_ACK_UNKNOWN")]]);
  const ambiguous = await new PostgresObjectDeleteJournal(ambiguousSql).retryNotCommitted(attemptId);
  assert.equal(ambiguous.deleteAllowed, false);
  assert.equal(ambiguous.attempt.state, "AMBIGUOUS");
});

test("ambiguous outcomes remain reconciliation candidates and cannot be blindly cleaned", async () => {
  const markSql = new ScriptedSql([[row("AMBIGUOUS", 1, "TELEGRAM_ACK_UNKNOWN")]]);
  const marked = await new PostgresObjectDeleteJournal(markSql).recordAmbiguous(
    attemptId,
    "TELEGRAM_ACK_UNKNOWN",
  );
  assert.equal(marked.state, "AMBIGUOUS");

  const listSql = new ScriptedSql([[
    row("AMBIGUOUS", 1, "TELEGRAM_ACK_UNKNOWN"),
    row("REQUESTED", 1),
  ]]);
  const candidates = await new PostgresObjectDeleteJournal(listSql).listReconciliationCandidates(10);
  assert.equal(candidates.length, 2);
  assert.match(listSql.calls[0].text, /state IN \('REQUESTED','AMBIGUOUS'\)/);
});

test("delete acknowledgement is idempotent and cleanup requires DELETED", async () => {
  const deletedSql = new ScriptedSql([[row("DELETED")]]);
  const deleted = await new PostgresObjectDeleteJournal(deletedSql).recordDeleted(attemptId);
  assert.equal(deleted.state, "DELETED");

  const replaySql = new ScriptedSql([[], [row("DELETED")]]);
  const replay = await new PostgresObjectDeleteJournal(replaySql).recordDeleted(attemptId);
  assert.equal(replay.state, "DELETED");

  const cleanSql = new ScriptedSql([[row("CLEANED")]]);
  const cleaned = await new PostgresObjectDeleteJournal(cleanSql).recordCleaned(attemptId);
  assert.equal(cleaned.state, "CLEANED");
});

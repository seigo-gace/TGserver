import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ObjectChunkJournalConflictError,
  PostgresObjectChunkJournal,
} from "./postgres-object-chunk-journal";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const rows = this.responses.shift();
    if (!rows) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: rows as T[], rowCount: rows.length };
  }
}

const attemptId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const objectId = "33333333-3333-4333-8333-333333333333";
const now = "2026-10-03T00:00:00.000Z";

function row(state = "REQUESTED", overrides: Record<string, unknown> = {}) {
  return {
    attempt_id: attemptId,
    operation_id: operationId,
    object_id: objectId,
    version: "1",
    chunk_index: "1",
    bytes: "7",
    sha256: "a".repeat(64),
    provider_id: "hosted",
    bot_slot_id: "bot-a",
    chat_id: "-1001",
    message_thread_id: "77",
    state,
    attempt_count: "1",
    message_id: null,
    telegram_file_id: null,
    telegram_file_unique_id: null,
    last_error_code: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

const beginInput = {
  attemptId,
  operationId,
  objectId,
  version: 1,
  chunkIndex: 1,
  bytes: 7,
  sha256: "a".repeat(64),
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
};

test("begin persists REQUESTED evidence before provider I/O and permits only the new attempt", async () => {
  const sql = new ScriptedSql([[row()]]);
  const journal = new PostgresObjectChunkJournal(sql);
  const result = await journal.begin(beginInput);
  assert.equal(result.uploadAllowed, true);
  assert.equal(result.attempt.state, "REQUESTED");
  assert.match(sql.calls[0].text, /op\.operation_kind = 'OBJECT_PUT'/);
  assert.match(sql.calls[0].text, /o\.tenant_id = op\.tenant_id/);
  assert.match(sql.calls[0].text, /ON CONFLICT \(object_id, version, chunk_index\) DO NOTHING/);
});

test("replayed REQUESTED attempt never blindly allows another upload", async () => {
  const sql = new ScriptedSql([[], [row()]]);
  const journal = new PostgresObjectChunkJournal(sql);
  const result = await journal.begin(beginInput);
  assert.equal(result.uploadAllowed, false);
  assert.equal(result.attempt.state, "REQUESTED");
});

test("attempt snapshot mismatch is rejected rather than reusing another physical plan", async () => {
  const sql = new ScriptedSql([[], [row()]]);
  const journal = new PostgresObjectChunkJournal(sql);
  await assert.rejects(
    () => journal.begin({ ...beginInput, bytes: 8 }),
    (error: unknown) => error instanceof ObjectChunkJournalConflictError
      && error.code === "OBJECT_CHUNK_ATTEMPT_MISMATCH",
  );
});

test("only explicit NOT_COMMITTED state can reopen provider I/O", async () => {
  const sql = new ScriptedSql([[row("REQUESTED", { state: "REQUESTED", attempt_count: "2" })]]);
  const journal = new PostgresObjectChunkJournal(sql);
  const result = await journal.retryNotCommitted(attemptId);
  assert.equal(result.uploadAllowed, true);
  assert.equal(result.attempt.attemptCount, 2);
  assert.match(sql.calls[0].text, /state = 'NOT_COMMITTED'/);
});

test("committed locator must match immutable provider bot chat topic snapshot", async () => {
  const committed = row("COMMITTED", {
    message_id: "901",
    telegram_file_id: "file-1",
  });
  const sql = new ScriptedSql([[committed]]);
  const journal = new PostgresObjectChunkJournal(sql);
  const result = await journal.recordCommitted(attemptId, {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1001",
    messageThreadId: 77,
    messageId: 901,
    fileId: "file-1",
  });
  assert.equal(result.state, "COMMITTED");
  assert.equal(result.locator?.messageId, 901);
  assert.match(sql.calls[0].text, /provider_id = \$2 AND bot_slot_id = \$3 AND chat_id = \$4/);
});

test("ambiguous failure is durable and selected for bounded reconciliation", async () => {
  const ambiguous = row("AMBIGUOUS", { last_error_code: "TELEGRAM_ACK_UNKNOWN" });
  const sql = new ScriptedSql([
    [ambiguous],
    [ambiguous],
  ]);
  const journal = new PostgresObjectChunkJournal(sql);
  const recorded = await journal.recordAmbiguous(attemptId, "TELEGRAM_ACK_UNKNOWN");
  assert.equal(recorded.state, "AMBIGUOUS");
  const candidates = await journal.listReconciliationCandidates({
    limit: 10,
    updatedBefore: "2026-10-03T01:00:00Z",
  });
  assert.equal(candidates.length, 1);
  assert.match(sql.calls[1].text, /state IN \('REQUESTED','AMBIGUOUS'\)/);
  assert.match(sql.calls[1].text, /ORDER BY updated_at ASC, attempt_id ASC/);
});

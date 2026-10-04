import { randomUUID } from "crypto";
import { normalizeTelegramLocator, TelegramLocator } from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ObjectDeleteAttemptState =
  | "REQUESTED"
  | "NOT_COMMITTED"
  | "DELETED"
  | "AMBIGUOUS"
  | "CLEANED"
  | "QUARANTINED";

export type ObjectDeleteAttempt = {
  attemptId: string;
  operationId: string;
  objectId: string;
  version: number;
  chunkIndex: number;
  state: ObjectDeleteAttemptState;
  attemptCount: number;
  locator: TelegramLocator;
  lastErrorCode?: string;
};

export type BeginObjectDeleteAttemptInput = {
  attemptId?: string;
  operationId: string;
  objectId: string;
  version: number;
  chunkIndex: number;
  locator: TelegramLocator;
};

export type ObjectDeleteStartResult = {
  deleteAllowed: boolean;
  attempt: ObjectDeleteAttempt;
};

export class ObjectDeleteJournalConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectDeleteJournalConflictError";
  }
}

type Row = Record<string, unknown>;

const STATES = new Set<ObjectDeleteAttemptState>([
  "REQUESTED",
  "NOT_COMMITTED",
  "DELETED",
  "AMBIGUOUS",
  "CLEANED",
  "QUARANTINED",
]);

const SELECT_COLUMNS = `
  attempt_id, operation_id, object_id, version, chunk_index,
  provider_id, bot_slot_id, chat_id, message_thread_id, message_id,
  telegram_file_id, telegram_file_unique_id, state, attempt_count, last_error_code
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectDeleteJournalConflictError(code);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectDeleteJournalConflictError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ObjectDeleteJournalConflictError(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
}

function state(value: unknown): ObjectDeleteAttemptState {
  const normalized = text(value, "OBJECT_DELETE_STATE_INVALID") as ObjectDeleteAttemptState;
  if (!STATES.has(normalized)) throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_STATE_INVALID");
  return normalized;
}

function attemptFromRow(row: Row): ObjectDeleteAttempt {
  const providerId = text(row.provider_id, "PROVIDER_ID_INVALID");
  const botSlotId = text(row.bot_slot_id, "BOT_SLOT_ID_INVALID");
  const chatId = text(row.chat_id, "CHAT_ID_INVALID");
  const messageThreadId = optionalPositiveInt(row.message_thread_id, "MESSAGE_THREAD_ID_INVALID");
  const locator = normalizeTelegramLocator({
    providerId,
    botSlotId,
    chatId,
    ...(messageThreadId === undefined ? {} : { messageThreadId }),
    messageId: positiveInt(row.message_id, "MESSAGE_ID_INVALID"),
    ...(optionalText(row.telegram_file_id) ? { fileId: optionalText(row.telegram_file_id) } : {}),
    ...(optionalText(row.telegram_file_unique_id)
      ? { fileUniqueId: optionalText(row.telegram_file_unique_id) }
      : {}),
  });
  return {
    attemptId: uuid(row.attempt_id, "OBJECT_DELETE_ATTEMPT_ID_INVALID"),
    operationId: uuid(row.operation_id, "OPERATION_ID_INVALID"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    chunkIndex: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
    state: state(row.state),
    attemptCount: positiveInt(row.attempt_count, "OBJECT_DELETE_ATTEMPT_COUNT_INVALID"),
    locator,
    ...(optionalText(row.last_error_code) ? { lastErrorCode: optionalText(row.last_error_code) } : {}),
  };
}

function sameLocator(a: TelegramLocator, b: TelegramLocator): boolean {
  return a.providerId === b.providerId
    && a.botSlotId === b.botSlotId
    && a.chatId === b.chatId
    && a.messageThreadId === b.messageThreadId
    && a.messageId === b.messageId
    && a.fileId === b.fileId
    && a.fileUniqueId === b.fileUniqueId;
}

export class PostgresObjectDeleteJournal {
  constructor(private readonly sql: SqlExecutor) {}

  private async getByAttemptId(attemptId: string): Promise<ObjectDeleteAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_object_delete_attempts WHERE attempt_id = $1 LIMIT 1`,
      [uuid(attemptId, "OBJECT_DELETE_ATTEMPT_ID_INVALID")],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  private async getByChunk(objectId: string, version: number, chunkIndex: number): Promise<ObjectDeleteAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_delete_attempts
       WHERE object_id = $1 AND version = $2 AND chunk_index = $3
       LIMIT 1`,
      [objectId, version, chunkIndex],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  async begin(input: BeginObjectDeleteAttemptInput): Promise<ObjectDeleteStartResult> {
    const attemptId = input.attemptId
      ? uuid(input.attemptId, "OBJECT_DELETE_ATTEMPT_ID_INVALID")
      : randomUUID();
    const operationId = uuid(input.operationId, "OPERATION_ID_INVALID");
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const chunkIndex = positiveInt(input.chunkIndex, "OBJECT_CHUNK_INDEX_INVALID");
    const locator = normalizeTelegramLocator(input.locator);
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_delete_attempts (
         attempt_id, operation_id, object_id, version, chunk_index,
         provider_id, bot_slot_id, chat_id, message_thread_id, message_id,
         telegram_file_id, telegram_file_unique_id, state, attempt_count
       )
       SELECT $1, op.operation_id, c.object_id, c.version, c.chunk_index,
              c.provider_id, c.bot_slot_id, c.chat_id, c.message_thread_id, c.message_id,
              c.telegram_file_id, c.telegram_file_unique_id, 'REQUESTED', 1
       FROM tgs_operations op
       JOIN tgs_objects o ON o.tenant_id = op.tenant_id AND o.namespace_id = op.namespace_id
       JOIN tgs_object_chunks c ON c.object_id = o.object_id
       WHERE op.operation_id = $2 AND op.operation_kind = 'OBJECT_DELETE'
         AND o.object_id = $3 AND o.state IN ('ACTIVE','TOMBSTONED')
         AND c.version = $4 AND c.chunk_index = $5
         AND c.provider_id = $6 AND c.bot_slot_id = $7 AND c.chat_id = $8
         AND c.message_thread_id IS NOT DISTINCT FROM $9 AND c.message_id = $10
         AND c.telegram_file_id IS NOT DISTINCT FROM $11
         AND c.telegram_file_unique_id IS NOT DISTINCT FROM $12
       ON CONFLICT (object_id, version, chunk_index) DO NOTHING
       RETURNING ${SELECT_COLUMNS}`,
      [
        attemptId,
        operationId,
        objectId,
        version,
        chunkIndex,
        locator.providerId,
        locator.botSlotId,
        locator.chatId,
        locator.messageThreadId ?? null,
        locator.messageId,
        locator.fileId ?? null,
        locator.fileUniqueId ?? null,
      ],
    );
    if (inserted.rows[0]) return { deleteAllowed: true, attempt: attemptFromRow(inserted.rows[0]) };
    const existing = await this.getByChunk(objectId, version, chunkIndex);
    if (!existing) throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_TARGET_INVALID");
    if (existing.operationId !== operationId || !sameLocator(existing.locator, locator)) {
      throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_MISMATCH");
    }
    return { deleteAllowed: false, attempt: existing };
  }

  async retryNotCommitted(attemptIdInput: string): Promise<ObjectDeleteStartResult> {
    const attemptId = uuid(attemptIdInput, "OBJECT_DELETE_ATTEMPT_ID_INVALID");
    const result = await this.sql.query<Row>(
      `UPDATE tgs_object_delete_attempts
       SET state = 'REQUESTED', attempt_count = attempt_count + 1,
           last_error_code = NULL, updated_at = now()
       WHERE attempt_id = $1 AND state = 'NOT_COMMITTED'
       RETURNING ${SELECT_COLUMNS}`,
      [attemptId],
    );
    if (result.rows[0]) return { deleteAllowed: true, attempt: attemptFromRow(result.rows[0]) };
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_NOT_FOUND");
    return { deleteAllowed: false, attempt: existing };
  }

  async recordDeleted(attemptIdInput: string): Promise<ObjectDeleteAttempt> {
    return this.transition(attemptIdInput, "DELETED", undefined);
  }

  async recordNotCommitted(attemptIdInput: string, errorCode: string): Promise<ObjectDeleteAttempt> {
    return this.transition(attemptIdInput, "NOT_COMMITTED", text(errorCode, "OBJECT_DELETE_ERROR_CODE_REQUIRED"));
  }

  async recordAmbiguous(attemptIdInput: string, errorCode: string): Promise<ObjectDeleteAttempt> {
    return this.transition(attemptIdInput, "AMBIGUOUS", text(errorCode, "OBJECT_DELETE_ERROR_CODE_REQUIRED"));
  }

  async recordCleaned(attemptIdInput: string): Promise<ObjectDeleteAttempt> {
    const attemptId = uuid(attemptIdInput, "OBJECT_DELETE_ATTEMPT_ID_INVALID");
    const result = await this.sql.query<Row>(
      `UPDATE tgs_object_delete_attempts
       SET state = 'CLEANED', last_error_code = NULL, updated_at = now()
       WHERE attempt_id = $1 AND state = 'DELETED'
       RETURNING ${SELECT_COLUMNS}`,
      [attemptId],
    );
    if (result.rows[0]) return attemptFromRow(result.rows[0]);
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_NOT_FOUND");
    if (existing.state === "CLEANED") return existing;
    throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_CLEANUP_STATE_CONFLICT");
  }

  private async transition(
    attemptIdInput: string,
    target: "NOT_COMMITTED" | "DELETED" | "AMBIGUOUS",
    errorCode: string | undefined,
  ): Promise<ObjectDeleteAttempt> {
    const attemptId = uuid(attemptIdInput, "OBJECT_DELETE_ATTEMPT_ID_INVALID");
    const result = await this.sql.query<Row>(
      `UPDATE tgs_object_delete_attempts
       SET state = $2, last_error_code = $3, updated_at = now()
       WHERE attempt_id = $1 AND state = 'REQUESTED'
       RETURNING ${SELECT_COLUMNS}`,
      [attemptId, target, errorCode ?? null],
    );
    if (result.rows[0]) return attemptFromRow(result.rows[0]);
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_NOT_FOUND");
    if (existing.state === target && existing.lastErrorCode === errorCode) return existing;
    if (target === "DELETED" && existing.state === "DELETED") return existing;
    throw new ObjectDeleteJournalConflictError("OBJECT_DELETE_ATTEMPT_STATE_CONFLICT");
  }

  async listReconciliationCandidates(limitInput: number): Promise<ObjectDeleteAttempt[]> {
    const limit = positiveInt(limitInput, "OBJECT_DELETE_RECONCILE_LIMIT_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_delete_attempts
       WHERE state IN ('REQUESTED','AMBIGUOUS')
       ORDER BY updated_at ASC, attempt_id ASC
       LIMIT $1`,
      [limit],
    );
    return result.rows.map(attemptFromRow);
  }
}

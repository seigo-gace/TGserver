import { randomUUID } from "crypto";
import {
  normalizeTelegramLocator,
  TelegramLocator,
} from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ObjectChunkAttemptState =
  | "REQUESTED"
  | "NOT_COMMITTED"
  | "COMMITTED"
  | "AMBIGUOUS"
  | "CLEANED"
  | "QUARANTINED";

export type ObjectChunkAttempt = {
  attemptId: string;
  operationId: string;
  objectId: string;
  version: number;
  chunkIndex: number;
  bytes: number;
  sha256: string;
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId?: number;
  state: ObjectChunkAttemptState;
  attemptCount: number;
  locator?: TelegramLocator;
  lastErrorCode?: string;
  createdAt: string;
  updatedAt: string;
};

export type BeginObjectChunkAttemptInput = {
  attemptId?: string;
  operationId: string;
  objectId: string;
  version: number;
  chunkIndex: number;
  bytes: number;
  sha256: string;
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId?: number;
};

export type ObjectChunkStartResult = {
  uploadAllowed: boolean;
  attempt: ObjectChunkAttempt;
};

export class ObjectChunkJournalConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectChunkJournalConflictError";
  }
}

type Row = Record<string, unknown>;

const STATES = new Set<ObjectChunkAttemptState>([
  "REQUESTED",
  "NOT_COMMITTED",
  "COMMITTED",
  "AMBIGUOUS",
  "CLEANED",
  "QUARANTINED",
]);

const SELECT_COLUMNS = `
  attempt_id, operation_id, object_id, version, chunk_index, bytes, sha256,
  provider_id, bot_slot_id, chat_id, message_thread_id, state, attempt_count,
  message_id, telegram_file_id, telegram_file_unique_id, last_error_code,
  created_at, updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectChunkJournalConflictError(code);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectChunkJournalConflictError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ObjectChunkJournalConflictError(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
}

function hash(value: unknown): string {
  const normalized = text(value, "OBJECT_CHUNK_SHA256_INVALID").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) {
    throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_SHA256_INVALID");
  }
  return normalized;
}

function iso(value: unknown, code: string): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new ObjectChunkJournalConflictError(code);
}

function state(value: unknown): ObjectChunkAttemptState {
  const normalized = text(value, "OBJECT_CHUNK_ATTEMPT_STATE_INVALID") as ObjectChunkAttemptState;
  if (!STATES.has(normalized)) throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_STATE_INVALID");
  return normalized;
}

function attemptFromRow(row: Row): ObjectChunkAttempt {
  const messageId = optionalPositiveInt(row.message_id, "OBJECT_CHUNK_MESSAGE_ID_INVALID");
  const messageThreadId = optionalPositiveInt(row.message_thread_id, "OBJECT_CHUNK_THREAD_ID_INVALID");
  const providerId = text(row.provider_id, "PROVIDER_ID_INVALID");
  const botSlotId = text(row.bot_slot_id, "BOT_SLOT_ID_INVALID");
  const chatId = text(row.chat_id, "CHAT_ID_INVALID");
  const attemptState = state(row.state);
  const locator = messageId === undefined ? undefined : normalizeTelegramLocator({
    providerId,
    botSlotId,
    chatId,
    ...(messageThreadId === undefined ? {} : { messageThreadId }),
    messageId,
    ...(optionalText(row.telegram_file_id) ? { fileId: optionalText(row.telegram_file_id) } : {}),
    ...(optionalText(row.telegram_file_unique_id)
      ? { fileUniqueId: optionalText(row.telegram_file_unique_id) }
      : {}),
  });
  if (attemptState === "COMMITTED" && !locator) {
    throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_COMMITTED_LOCATOR_MISSING");
  }
  return {
    attemptId: uuid(row.attempt_id, "OBJECT_CHUNK_ATTEMPT_ID_INVALID"),
    operationId: uuid(row.operation_id, "OPERATION_ID_INVALID"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    chunkIndex: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
    bytes: positiveInt(row.bytes, "OBJECT_CHUNK_BYTES_INVALID"),
    sha256: hash(row.sha256),
    providerId,
    botSlotId,
    chatId,
    ...(messageThreadId === undefined ? {} : { messageThreadId }),
    state: attemptState,
    attemptCount: positiveInt(row.attempt_count, "OBJECT_CHUNK_ATTEMPT_COUNT_INVALID"),
    ...(locator ? { locator } : {}),
    ...(optionalText(row.last_error_code) ? { lastErrorCode: optionalText(row.last_error_code) } : {}),
    createdAt: iso(row.created_at, "OBJECT_CHUNK_CREATED_AT_INVALID"),
    updatedAt: iso(row.updated_at, "OBJECT_CHUNK_UPDATED_AT_INVALID"),
  };
}

function normalizeBegin(input: BeginObjectChunkAttemptInput): BeginObjectChunkAttemptInput {
  return {
    attemptId: input.attemptId ? uuid(input.attemptId, "OBJECT_CHUNK_ATTEMPT_ID_INVALID") : undefined,
    operationId: uuid(input.operationId, "OPERATION_ID_INVALID"),
    objectId: uuid(input.objectId, "OBJECT_ID_INVALID"),
    version: positiveInt(input.version, "OBJECT_VERSION_INVALID"),
    chunkIndex: positiveInt(input.chunkIndex, "OBJECT_CHUNK_INDEX_INVALID"),
    bytes: positiveInt(input.bytes, "OBJECT_CHUNK_BYTES_INVALID"),
    sha256: hash(input.sha256),
    providerId: text(input.providerId, "PROVIDER_ID_REQUIRED"),
    botSlotId: text(input.botSlotId, "BOT_SLOT_ID_REQUIRED"),
    chatId: text(input.chatId, "CHAT_ID_REQUIRED"),
    messageThreadId: input.messageThreadId === undefined
      ? undefined
      : positiveInt(input.messageThreadId, "OBJECT_CHUNK_THREAD_ID_INVALID"),
  };
}

function sameSnapshot(attempt: ObjectChunkAttempt, input: BeginObjectChunkAttemptInput): boolean {
  return attempt.operationId === input.operationId
    && attempt.objectId === input.objectId
    && attempt.version === input.version
    && attempt.chunkIndex === input.chunkIndex
    && attempt.bytes === input.bytes
    && attempt.sha256 === input.sha256
    && attempt.providerId === input.providerId
    && attempt.botSlotId === input.botSlotId
    && attempt.chatId === input.chatId
    && attempt.messageThreadId === input.messageThreadId;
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

export class PostgresObjectChunkJournal {
  constructor(private readonly sql: SqlExecutor) {}

  private async getByAttemptId(attemptId: string): Promise<ObjectChunkAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_object_chunk_attempts WHERE attempt_id = $1 LIMIT 1`,
      [uuid(attemptId, "OBJECT_CHUNK_ATTEMPT_ID_INVALID")],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  private async getByChunk(objectId: string, version: number, chunkIndex: number): Promise<ObjectChunkAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_chunk_attempts
       WHERE object_id = $1 AND version = $2 AND chunk_index = $3
       LIMIT 1`,
      [objectId, version, chunkIndex],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  async begin(input: BeginObjectChunkAttemptInput): Promise<ObjectChunkStartResult> {
    const normalized = normalizeBegin(input);
    const attemptId = normalized.attemptId ?? randomUUID();
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_chunk_attempts (
         attempt_id, operation_id, object_id, version, chunk_index, bytes, sha256,
         provider_id, bot_slot_id, chat_id, message_thread_id, state, attempt_count
       )
       SELECT $1, op.operation_id, o.object_id, $4, $5, $6, $7, $8, $9, $10, $11, 'REQUESTED', 1
       FROM tgs_operations op
       JOIN tgs_objects o
         ON o.tenant_id = op.tenant_id AND o.namespace_id = op.namespace_id
       WHERE op.operation_id = $2 AND op.operation_kind = 'OBJECT_PUT'
         AND o.object_id = $3 AND o.state IN ('STAGING','ACTIVE')
       ON CONFLICT (object_id, version, chunk_index) DO NOTHING
       RETURNING ${SELECT_COLUMNS}`,
      [
        attemptId,
        normalized.operationId,
        normalized.objectId,
        normalized.version,
        normalized.chunkIndex,
        normalized.bytes,
        normalized.sha256,
        normalized.providerId,
        normalized.botSlotId,
        normalized.chatId,
        normalized.messageThreadId ?? null,
      ],
    );
    if (inserted.rows[0]) return { uploadAllowed: true, attempt: attemptFromRow(inserted.rows[0]) };

    const existing = await this.getByChunk(normalized.objectId, normalized.version, normalized.chunkIndex);
    if (!existing) throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_TARGET_INVALID");
    if (!sameSnapshot(existing, normalized)) {
      throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_MISMATCH");
    }
    return { uploadAllowed: false, attempt: existing };
  }

  async retryNotCommitted(attemptIdInput: string): Promise<ObjectChunkStartResult> {
    const attemptId = uuid(attemptIdInput, "OBJECT_CHUNK_ATTEMPT_ID_INVALID");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_chunk_attempts
       SET state = 'REQUESTED', attempt_count = attempt_count + 1,
           message_id = NULL, telegram_file_id = NULL, telegram_file_unique_id = NULL,
           last_error_code = NULL, updated_at = now()
       WHERE attempt_id = $1 AND state = 'NOT_COMMITTED'
       RETURNING ${SELECT_COLUMNS}`,
      [attemptId],
    );
    if (updated.rows[0]) return { uploadAllowed: true, attempt: attemptFromRow(updated.rows[0]) };
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_NOT_FOUND");
    return { uploadAllowed: false, attempt: existing };
  }

  async recordCommitted(attemptIdInput: string, locatorInput: TelegramLocator): Promise<ObjectChunkAttempt> {
    const attemptId = uuid(attemptIdInput, "OBJECT_CHUNK_ATTEMPT_ID_INVALID");
    const locator = normalizeTelegramLocator(locatorInput);
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_chunk_attempts
       SET state = 'COMMITTED', message_id = $6, telegram_file_id = $7,
           telegram_file_unique_id = $8, last_error_code = NULL, updated_at = now()
       WHERE attempt_id = $1 AND state = 'REQUESTED'
         AND provider_id = $2 AND bot_slot_id = $3 AND chat_id = $4
         AND message_thread_id IS NOT DISTINCT FROM $5
       RETURNING ${SELECT_COLUMNS}`,
      [
        attemptId,
        locator.providerId,
        locator.botSlotId,
        locator.chatId,
        locator.messageThreadId ?? null,
        locator.messageId,
        locator.fileId ?? null,
        locator.fileUniqueId ?? null,
      ],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_NOT_FOUND");
    if (existing.locator && existing.state === "COMMITTED" && sameLocator(existing.locator, locator)) return existing;
    throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_COMMIT_MISMATCH");
  }

  async recordNotCommitted(attemptIdInput: string, errorCodeInput: string): Promise<ObjectChunkAttempt> {
    return this.recordFailure(attemptIdInput, "NOT_COMMITTED", errorCodeInput);
  }

  async recordAmbiguous(attemptIdInput: string, errorCodeInput: string): Promise<ObjectChunkAttempt> {
    return this.recordFailure(attemptIdInput, "AMBIGUOUS", errorCodeInput);
  }

  private async recordFailure(
    attemptIdInput: string,
    target: "NOT_COMMITTED" | "AMBIGUOUS",
    errorCodeInput: string,
  ): Promise<ObjectChunkAttempt> {
    const attemptId = uuid(attemptIdInput, "OBJECT_CHUNK_ATTEMPT_ID_INVALID");
    const errorCode = text(errorCodeInput, "OBJECT_CHUNK_ERROR_CODE_REQUIRED");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_chunk_attempts
       SET state = $2, last_error_code = $3, updated_at = now()
       WHERE attempt_id = $1 AND state = 'REQUESTED'
       RETURNING ${SELECT_COLUMNS}`,
      [attemptId, target, errorCode],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);
    const existing = await this.getByAttemptId(attemptId);
    if (!existing) throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_ATTEMPT_NOT_FOUND");
    if (existing.state === target && existing.lastErrorCode === errorCode) return existing;
    throw new ObjectChunkJournalConflictError("OBJECT_CHUNK_FAILURE_STATE_CONFLICT");
  }

  async listReconciliationCandidates(input: {
    limit: number;
    updatedBefore?: string;
  }): Promise<ObjectChunkAttempt[]> {
    const limit = positiveInt(input.limit, "OBJECT_CHUNK_RECONCILE_LIMIT_INVALID");
    const updatedBefore = input.updatedBefore === undefined
      ? undefined
      : iso(input.updatedBefore, "OBJECT_CHUNK_RECONCILE_TIME_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_chunk_attempts
       WHERE state IN ('REQUESTED','AMBIGUOUS')
         AND ($1::timestamptz IS NULL OR updated_at <= $1::timestamptz)
       ORDER BY updated_at ASC, attempt_id ASC
       LIMIT $2`,
      [updatedBefore ?? null, limit],
    );
    return result.rows.map(attemptFromRow);
  }
}

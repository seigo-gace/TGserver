import { normalizeTelegramLocator, TelegramLocator } from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  ObjectDeleteAttemptEvidence,
  ObjectOperationRecoveryStore,
  ObjectPutAttemptEvidence,
  ObjectRecoveryIntent,
  ObjectRecoveryOperationState,
} from "./object-operation-reconciler";

type Row = Record<string, unknown>;

const RECOVERY_STATES = new Set<ObjectRecoveryOperationState>([
  "DELIVERING",
  "AMBIGUOUS_PROVIDER_ACK",
  "TELEGRAM_COMMITTED",
  "INDEX_PENDING",
]);

const PUT_ATTEMPT_STATES = new Set<ObjectPutAttemptEvidence["state"]>([
  "REQUESTED", "NOT_COMMITTED", "COMMITTED", "AMBIGUOUS", "CLEANED", "QUARANTINED",
]);

const DELETE_ATTEMPT_STATES = new Set<ObjectDeleteAttemptEvidence["state"]>([
  "REQUESTED", "NOT_COMMITTED", "DELETED", "AMBIGUOUS", "CLEANED", "QUARANTINED",
]);

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new Error(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
}

function sha256(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new Error(code);
  return normalized;
}

function recoveryState(value: unknown): ObjectRecoveryOperationState {
  const normalized = text(value, "OBJECT_RECOVERY_STATE_INVALID") as ObjectRecoveryOperationState;
  if (!RECOVERY_STATES.has(normalized)) throw new Error("OBJECT_RECOVERY_STATE_INVALID");
  return normalized;
}

function locatorFromRow(row: Row, required: boolean): TelegramLocator | undefined {
  const messageId = optionalPositiveInt(row.message_id, "MESSAGE_ID_INVALID");
  if (messageId === undefined) {
    if (required) throw new Error("OBJECT_RECOVERY_LOCATOR_REQUIRED");
    return undefined;
  }
  const threadId = optionalPositiveInt(row.message_thread_id, "MESSAGE_THREAD_ID_INVALID");
  return normalizeTelegramLocator({
    providerId: text(row.provider_id, "PROVIDER_ID_REQUIRED"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_REQUIRED"),
    chatId: text(row.chat_id, "CHAT_ID_REQUIRED"),
    ...(threadId === undefined ? {} : { messageThreadId: threadId }),
    messageId,
    ...(optionalText(row.telegram_file_id) ? { fileId: optionalText(row.telegram_file_id) } : {}),
    ...(optionalText(row.telegram_file_unique_id)
      ? { fileUniqueId: optionalText(row.telegram_file_unique_id) }
      : {}),
  });
}

function candidateFromRow(row: Row): ObjectRecoveryIntent {
  const operationId = uuid(row.operation_id, "OPERATION_ID_INVALID");
  const kind = text(row.operation_kind, "OBJECT_RECOVERY_KIND_INVALID");
  const common = {
    operationId,
    state: recoveryState(row.state),
    tenantId: text(row.tenant_id, "TENANT_ID_REQUIRED"),
    namespaceId: text(row.namespace_id, "NAMESPACE_ID_REQUIRED"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    expectedChunks: nonNegativeInt(row.expected_chunks, "OBJECT_INTENT_CHUNK_COUNT_INVALID"),
  };
  if (kind === "OBJECT_DELETE") return { ...common, kind };
  if (kind !== "OBJECT_PUT") throw new Error("OBJECT_RECOVERY_KIND_INVALID");
  const layout = text(row.layout, "OBJECT_INTENT_LAYOUT_INVALID");
  if (layout !== "direct" && layout !== "chunked") throw new Error("OBJECT_INTENT_LAYOUT_INVALID");
  const keyId = optionalText(row.encryption_key_id);
  return {
    ...common,
    kind,
    logicalBytes: nonNegativeInt(row.logical_bytes, "OBJECT_LOGICAL_BYTES_INVALID"),
    sha256: sha256(row.sha256, "OBJECT_INTENT_SHA256_INVALID"),
    encryption: {
      profile: text(row.encryption_profile, "OBJECT_ENCRYPTION_PROFILE_REQUIRED"),
      ...(keyId ? { keyId } : {}),
    },
    layout,
  };
}

/** PostgreSQL evidence adapter for Object-operation recovery only. */
export class PostgresObjectOperationRecoveryStore implements ObjectOperationRecoveryStore {
  constructor(private readonly sql: SqlExecutor) {}

  async listCandidates(input: { updatedBefore: string; limit: number }): Promise<ObjectRecoveryIntent[]> {
    const parsed = new Date(input.updatedBefore);
    if (Number.isNaN(parsed.getTime())) throw new Error("OBJECT_RECOVERY_CUTOFF_INVALID");
    const limit = positiveInt(input.limit, "OBJECT_RECOVERY_LIMIT_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT op.operation_id, op.operation_kind, op.state, op.tenant_id, op.namespace_id,
              i.object_id, i.version, i.expected_chunks, i.logical_bytes, i.sha256,
              i.encryption_profile, i.encryption_key_id, i.layout
       FROM tgs_operations op
       JOIN tgs_object_operation_intents i ON i.operation_id = op.operation_id
       WHERE op.operation_kind IN ('OBJECT_PUT','OBJECT_DELETE')
         AND op.state IN ('DELIVERING','AMBIGUOUS_PROVIDER_ACK','TELEGRAM_COMMITTED','INDEX_PENDING')
         AND op.updated_at <= $1::timestamptz
       ORDER BY op.updated_at ASC, op.operation_id ASC
       LIMIT $2`,
      [parsed.toISOString(), limit],
    );
    return result.rows.map(candidateFromRow);
  }

  async listPutAttempts(operationIdInput: string): Promise<ObjectPutAttemptEvidence[]> {
    const operationId = uuid(operationIdInput, "OPERATION_ID_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT chunk_index, state, bytes, sha256,
              provider_id, bot_slot_id, chat_id, message_thread_id, message_id,
              telegram_file_id, telegram_file_unique_id
       FROM tgs_object_chunk_attempts
       WHERE operation_id = $1
       ORDER BY chunk_index ASC`,
      [operationId],
    );
    return result.rows.map((row) => {
      const state = text(row.state, "OBJECT_CHUNK_ATTEMPT_STATE_INVALID") as ObjectPutAttemptEvidence["state"];
      if (!PUT_ATTEMPT_STATES.has(state)) throw new Error("OBJECT_CHUNK_ATTEMPT_STATE_INVALID");
      const locator = locatorFromRow(row, state === "COMMITTED");
      return {
        chunkIndex: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
        state,
        bytes: positiveInt(row.bytes, "OBJECT_CHUNK_BYTES_INVALID"),
        sha256: sha256(row.sha256, "OBJECT_CHUNK_SHA256_INVALID"),
        ...(locator ? { locator } : {}),
      };
    });
  }

  async listDeleteAttempts(operationIdInput: string): Promise<ObjectDeleteAttemptEvidence[]> {
    const operationId = uuid(operationIdInput, "OPERATION_ID_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT chunk_index, state,
              provider_id, bot_slot_id, chat_id, message_thread_id, message_id,
              telegram_file_id, telegram_file_unique_id
       FROM tgs_object_delete_attempts
       WHERE operation_id = $1
       ORDER BY chunk_index ASC`,
      [operationId],
    );
    return result.rows.map((row) => {
      const state = text(row.state, "OBJECT_DELETE_STATE_INVALID") as ObjectDeleteAttemptEvidence["state"];
      if (!DELETE_ATTEMPT_STATES.has(state)) throw new Error("OBJECT_DELETE_STATE_INVALID");
      return {
        chunkIndex: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
        state,
        locator: locatorFromRow(row, true) as TelegramLocator,
      };
    });
  }
}

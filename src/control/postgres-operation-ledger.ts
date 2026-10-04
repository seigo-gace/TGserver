import { randomUUID } from "crypto";
import {
  BeginOperationInput,
  BeginOperationResult,
  IdempotencyConflictError,
  isOperationTransitionAllowed,
  ListOperationsInput,
  normalizeListOperationsInput,
  normalizeTelegramLocator,
  OperationKind,
  OperationLedger,
  OperationRecord,
  OperationState,
  OperationStateConflictError,
  TelegramLocator,
  TransitionOperationInput,
} from "./operation-ledger";

export type SqlQueryResult<T> = {
  rows: T[];
  rowCount?: number | null;
};

/**
 * Minimal adapter boundary. A future `pg.Pool` wrapper can satisfy this without
 * coupling the ledger domain model to a specific PostgreSQL client package.
 */
export interface SqlExecutor {
  query<T extends Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<SqlQueryResult<T>>;
}

type OperationRow = Record<string, unknown> & {
  operation_id: unknown;
  operation_kind: unknown;
  tenant_id: unknown;
  namespace_id: unknown;
  idempotency_key: unknown;
  request_hash: unknown;
  state: unknown;
  attempt_count: unknown;
  provider_id: unknown;
  bot_slot_id: unknown;
  chat_id: unknown;
  message_thread_id: unknown;
  message_id: unknown;
  telegram_file_id: unknown;
  telegram_file_unique_id: unknown;
  topic_generation: unknown;
  manifest_version: unknown;
  last_error_code: unknown;
  created_at: unknown;
  updated_at: unknown;
};

const OPERATION_KINDS = new Set<OperationKind>([
  "EVENT_INGEST",
  "OBJECT_PUT",
  "OBJECT_DELETE",
  "RECONCILE",
]);

const OPERATION_STATES = new Set<OperationState>([
  "PENDING",
  "DELIVERING",
  "TELEGRAM_COMMITTED",
  "INDEX_PENDING",
  "COMPLETED",
  "FAILED_RETRYABLE",
  "AMBIGUOUS_PROVIDER_ACK",
]);

const FAILURE_STATES = new Set<OperationState>([
  "FAILED_RETRYABLE",
  "AMBIGUOUS_PROVIDER_ACK",
  "INDEX_PENDING",
]);

const SELECT_COLUMNS = `
  operation_id,
  operation_kind,
  tenant_id,
  namespace_id,
  idempotency_key,
  request_hash,
  state,
  attempt_count,
  provider_id,
  bot_slot_id,
  chat_id,
  message_thread_id,
  message_id,
  telegram_file_id,
  telegram_file_unique_id,
  topic_generation,
  manifest_version,
  last_error_code,
  created_at,
  updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function nullableText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function positiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function isoDate(value: unknown, code: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(code);
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new Error(code);
    return parsed.toISOString();
  }
  throw new Error(code);
}

function parseKind(value: unknown): OperationKind {
  const kind = text(value, "OPERATION_KIND_INVALID") as OperationKind;
  if (!OPERATION_KINDS.has(kind)) throw new Error("OPERATION_KIND_INVALID");
  return kind;
}

function parseState(value: unknown): OperationState {
  const state = text(value, "OPERATION_STATE_INVALID") as OperationState;
  if (!OPERATION_STATES.has(state)) throw new Error("OPERATION_STATE_INVALID");
  return state;
}

function locatorFromRow(row: OperationRow): TelegramLocator | undefined {
  const messageId = positiveInt(row.message_id, "MESSAGE_ID_INVALID");
  if (messageId === undefined) return undefined;
  return normalizeTelegramLocator({
    providerId: text(row.provider_id, "PROVIDER_ID_REQUIRED"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_REQUIRED"),
    chatId: text(row.chat_id, "CHAT_ID_REQUIRED"),
    messageThreadId: positiveInt(row.message_thread_id, "MESSAGE_THREAD_ID_INVALID"),
    messageId,
    fileId: nullableText(row.telegram_file_id),
    fileUniqueId: nullableText(row.telegram_file_unique_id),
    generation: positiveInt(row.topic_generation, "GENERATION_INVALID"),
    manifestVersion: positiveInt(row.manifest_version, "MANIFEST_VERSION_INVALID"),
  });
}

function rowToRecord(row: OperationRow): OperationRecord {
  return {
    operationId: text(row.operation_id, "OPERATION_ID_INVALID"),
    kind: parseKind(row.operation_kind),
    scope: {
      tenantId: text(row.tenant_id, "TENANT_ID_REQUIRED"),
      namespaceId: text(row.namespace_id, "NAMESPACE_ID_REQUIRED"),
    },
    idempotencyKey: text(row.idempotency_key, "IDEMPOTENCY_KEY_REQUIRED"),
    requestHash: text(row.request_hash, "REQUEST_HASH_INVALID"),
    state: parseState(row.state),
    attemptCount: nonNegativeInt(row.attempt_count, "ATTEMPT_COUNT_INVALID"),
    locator: locatorFromRow(row),
    lastErrorCode: nullableText(row.last_error_code),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function validateBegin(input: BeginOperationInput): void {
  if (!input.scope.tenantId.trim()) throw new Error("TENANT_ID_REQUIRED");
  if (!input.scope.namespaceId.trim()) throw new Error("NAMESPACE_ID_REQUIRED");
  if (!input.idempotencyKey.trim()) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
  if (!/^[a-f0-9]{64}$/.test(input.requestHash)) throw new Error("REQUEST_HASH_INVALID");
}

/** PostgreSQL-backed durable OperationLedger for the managed vNext profile. */
export class PostgresOperationLedger implements OperationLedger {
  constructor(private readonly sql: SqlExecutor) {}

  async begin(input: BeginOperationInput): Promise<BeginOperationResult> {
    validateBegin(input);
    const operationId = input.operationId ?? randomUUID();
    const inserted = await this.sql.query<OperationRow>(
      `
      INSERT INTO tgs_operations (
        operation_id,
        operation_kind,
        tenant_id,
        namespace_id,
        idempotency_key,
        request_hash,
        state
      ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
      ON CONFLICT (
        tenant_id,
        namespace_id,
        operation_kind,
        idempotency_key
      ) DO NOTHING
      RETURNING ${SELECT_COLUMNS}
      `,
      [
        operationId,
        input.kind,
        input.scope.tenantId.trim(),
        input.scope.namespaceId.trim(),
        input.idempotencyKey.trim(),
        input.requestHash,
      ],
    );

    if (inserted.rows[0]) {
      return { created: true, record: rowToRecord(inserted.rows[0]) };
    }

    const existing = await this.sql.query<OperationRow>(
      `
      SELECT ${SELECT_COLUMNS}
      FROM tgs_operations
      WHERE tenant_id = $1
        AND namespace_id = $2
        AND operation_kind = $3
        AND idempotency_key = $4
      LIMIT 1
      `,
      [
        input.scope.tenantId.trim(),
        input.scope.namespaceId.trim(),
        input.kind,
        input.idempotencyKey.trim(),
      ],
    );
    const row = existing.rows[0];
    if (!row) throw new Error("LEDGER_IDEMPOTENCY_LOOKUP_FAILED");
    const record = rowToRecord(row);
    if (record.requestHash !== input.requestHash) throw new IdempotencyConflictError();
    return { created: false, record };
  }

  async get(operationId: string): Promise<OperationRecord | null> {
    const id = operationId.trim();
    if (!id) throw new Error("OPERATION_ID_REQUIRED");
    const result = await this.sql.query<OperationRow>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_operations WHERE operation_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ? rowToRecord(result.rows[0]) : null;
  }

  async list(input: ListOperationsInput): Promise<OperationRecord[]> {
    const normalized = normalizeListOperationsInput(input);
    const result = await this.sql.query<OperationRow>(
      `
      SELECT ${SELECT_COLUMNS}
      FROM tgs_operations
      WHERE state = ANY($1::text[])
        AND ($2::timestamptz IS NULL OR updated_at <= $2::timestamptz)
      ORDER BY updated_at ASC, operation_id ASC
      LIMIT $3
      `,
      [
        normalized.states,
        normalized.updatedBefore ?? null,
        normalized.limit,
      ],
    );
    return result.rows.map(rowToRecord);
  }

  async transition(input: TransitionOperationInput): Promise<OperationRecord> {
    const current = await this.get(input.operationId);
    if (!current) throw new Error("OPERATION_NOT_FOUND");
    const expected = Array.isArray(input.expected) ? input.expected : [input.expected];
    if (!expected.includes(current.state)) {
      throw new OperationStateConflictError(current.operationId, current.state, expected);
    }
    if (!isOperationTransitionAllowed(current.state, input.to)) {
      throw new Error(`OPERATION_TRANSITION_INVALID:${current.state}->${input.to}`);
    }

    const locator = input.locator ? normalizeTelegramLocator(input.locator) : undefined;
    const errorCode = FAILURE_STATES.has(input.to)
      ? (input.errorCode?.trim() || current.lastErrorCode || "OPERATION_FAILED")
      : null;

    const result = await this.sql.query<OperationRow>(
      `
      UPDATE tgs_operations
      SET
        state = $2,
        attempt_count = attempt_count + $3,
        provider_id = COALESCE($4, provider_id),
        bot_slot_id = COALESCE($5, bot_slot_id),
        chat_id = COALESCE($6, chat_id),
        message_thread_id = COALESCE($7, message_thread_id),
        message_id = COALESCE($8, message_id),
        telegram_file_id = COALESCE($9, telegram_file_id),
        telegram_file_unique_id = COALESCE($10, telegram_file_unique_id),
        topic_generation = COALESCE($11, topic_generation),
        manifest_version = COALESCE($12, manifest_version),
        last_error_code = $13,
        updated_at = now()
      WHERE operation_id = $1
        AND state = ANY($14::text[])
      RETURNING ${SELECT_COLUMNS}
      `,
      [
        input.operationId,
        input.to,
        input.incrementAttempt ? 1 : 0,
        locator?.providerId ?? null,
        locator?.botSlotId ?? null,
        locator?.chatId ?? null,
        locator?.messageThreadId ?? null,
        locator?.messageId ?? null,
        locator?.fileId ?? null,
        locator?.fileUniqueId ?? null,
        locator?.generation ?? null,
        locator?.manifestVersion ?? null,
        errorCode,
        expected,
      ],
    );

    if (result.rows[0]) return rowToRecord(result.rows[0]);

    const latest = await this.get(input.operationId);
    if (!latest) throw new Error("OPERATION_NOT_FOUND");
    throw new OperationStateConflictError(latest.operationId, latest.state, expected);
  }
}

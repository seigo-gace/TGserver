import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  BeginTopicProvisionInput,
  TopicProvisionAttempt,
  TopicProvisionAttemptState,
  TopicProvisioningJournal,
  TopicProvisionStartResult,
} from "./topic-provisioning-journal";

export class TopicProvisioningJournalConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "TopicProvisioningJournalConflictError";
  }
}

type Row = Record<string, unknown>;

const STATES = new Set<TopicProvisionAttemptState>([
  "REQUESTED",
  "NOT_COMMITTED",
  "CREATED",
  "ACTIVATED",
  "AMBIGUOUS",
]);

const SELECT_COLUMNS = `
  attempt_id,
  topic_generation_id,
  route_id,
  group_id,
  reservation_key,
  provider_id,
  bot_slot_id,
  telegram_chat_id,
  topic_name,
  state,
  attempt_count,
  telegram_thread_id,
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

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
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

function state(value: unknown): TopicProvisionAttemptState {
  const parsed = text(value, "TOPIC_PROVISION_STATE_INVALID") as TopicProvisionAttemptState;
  if (!STATES.has(parsed)) throw new Error("TOPIC_PROVISION_STATE_INVALID");
  return parsed;
}

function attemptFromRow(row: Row): TopicProvisionAttempt {
  return {
    attemptId: text(row.attempt_id, "TOPIC_PROVISION_ATTEMPT_ID_INVALID"),
    topicGenerationId: text(row.topic_generation_id, "TOPIC_GENERATION_ID_INVALID"),
    routeId: text(row.route_id, "ROUTE_ID_INVALID"),
    groupId: text(row.group_id, "GROUP_ID_INVALID"),
    reservationKey: text(row.reservation_key, "RESERVATION_KEY_INVALID"),
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    chatId: text(row.telegram_chat_id, "TELEGRAM_CHAT_ID_INVALID"),
    topicName: text(row.topic_name, "TOPIC_NAME_INVALID"),
    state: state(row.state),
    attemptCount: positiveInt(row.attempt_count, "TOPIC_PROVISION_ATTEMPT_COUNT_INVALID"),
    messageThreadId: optionalPositiveInt(row.telegram_thread_id, "MESSAGE_THREAD_ID_INVALID"),
    lastErrorCode: nullableText(row.last_error_code),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function requiredInput(input: BeginTopicProvisionInput): BeginTopicProvisionInput {
  return {
    ...input,
    topicGenerationId: text(input.topicGenerationId, "TOPIC_GENERATION_ID_REQUIRED"),
    routeId: text(input.routeId, "ROUTE_ID_REQUIRED"),
    groupId: text(input.groupId, "GROUP_ID_REQUIRED"),
    reservationKey: text(input.reservationKey, "RESERVATION_KEY_REQUIRED"),
    topicName: text(input.topicName, "TOPIC_NAME_REQUIRED"),
    attemptId: input.attemptId ? text(input.attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED") : undefined,
  };
}

export class PostgresTopicProvisioningJournal implements TopicProvisioningJournal {
  constructor(private readonly sql: SqlExecutor) {}

  private async getByAttemptId(attemptId: string): Promise<TopicProvisionAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_topic_provision_attempts WHERE attempt_id = $1 LIMIT 1`,
      [text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED")],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  private async getByGenerationId(topicGenerationId: string): Promise<TopicProvisionAttempt | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_topic_provision_attempts WHERE topic_generation_id = $1 LIMIT 1`,
      [text(topicGenerationId, "TOPIC_GENERATION_ID_REQUIRED")],
    );
    return result.rows[0] ? attemptFromRow(result.rows[0]) : null;
  }

  async begin(input: BeginTopicProvisionInput): Promise<TopicProvisionStartResult> {
    const normalized = requiredInput(input);
    const attemptId = normalized.attemptId ?? randomUUID();
    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_topic_provision_attempts (
        attempt_id,
        topic_generation_id,
        route_id,
        group_id,
        reservation_key,
        provider_id,
        bot_slot_id,
        telegram_chat_id,
        topic_name,
        state,
        attempt_count,
        telegram_thread_id
      )
      SELECT
        $1,
        t.topic_generation_id,
        t.route_id,
        t.group_id,
        t.reservation_key,
        g.provider_id,
        g.bot_slot_id,
        g.telegram_chat_id,
        $6,
        CASE
          WHEN t.state = 'ACTIVE' AND t.telegram_thread_id IS NOT NULL THEN 'ACTIVATED'
          ELSE 'REQUESTED'
        END,
        1,
        t.telegram_thread_id
      FROM tgs_topic_generations t
      JOIN tgs_groups g ON g.group_id = t.group_id
      WHERE t.topic_generation_id = $2
        AND t.route_id = $3
        AND t.reservation_key = $4
        AND t.group_id = $5
        AND t.state IN ('PROVISIONING','ACTIVE')
      ON CONFLICT (topic_generation_id) DO NOTHING
      RETURNING ${SELECT_COLUMNS}
      `,
      [
        attemptId,
        normalized.topicGenerationId,
        normalized.routeId,
        normalized.reservationKey,
        normalized.groupId,
        normalized.topicName,
      ],
    );
    if (inserted.rows[0]) {
      const attempt = attemptFromRow(inserted.rows[0]);
      return { createAllowed: attempt.state === "REQUESTED" && attempt.messageThreadId === undefined, attempt };
    }

    const existing = await this.getByGenerationId(normalized.topicGenerationId);
    if (!existing) {
      throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_TARGET_INVALID");
    }
    if (
      existing.routeId !== normalized.routeId
      || existing.groupId !== normalized.groupId
      || existing.reservationKey !== normalized.reservationKey
      || existing.topicName !== normalized.topicName
    ) {
      throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_MISMATCH");
    }
    return { createAllowed: false, attempt: existing };
  }

  async retryNotCommitted(attemptId: string): Promise<TopicProvisionStartResult> {
    const id = text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_topic_provision_attempts
      SET
        state = 'REQUESTED',
        attempt_count = attempt_count + 1,
        telegram_thread_id = NULL,
        last_error_code = NULL,
        updated_at = now()
      WHERE attempt_id = $1 AND state = 'NOT_COMMITTED'
      RETURNING ${SELECT_COLUMNS}
      `,
      [id],
    );
    if (updated.rows[0]) return { createAllowed: true, attempt: attemptFromRow(updated.rows[0]) };

    const existing = await this.getByAttemptId(id);
    if (!existing) throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_NOT_FOUND");
    return { createAllowed: false, attempt: existing };
  }

  async recordCreated(attemptId: string, messageThreadId: number): Promise<TopicProvisionAttempt> {
    const id = text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED");
    const threadId = positiveInt(messageThreadId, "MESSAGE_THREAD_ID_INVALID");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_topic_provision_attempts
      SET
        state = 'CREATED',
        telegram_thread_id = $2,
        last_error_code = NULL,
        updated_at = now()
      WHERE attempt_id = $1 AND state = 'REQUESTED'
      RETURNING ${SELECT_COLUMNS}
      `,
      [id, threadId],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);

    const existing = await this.getByAttemptId(id);
    if (!existing) throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_NOT_FOUND");
    if (
      existing.messageThreadId === threadId
      && (existing.state === "CREATED" || existing.state === "ACTIVATED" || existing.state === "AMBIGUOUS")
    ) {
      return existing;
    }
    if (existing.messageThreadId !== undefined && existing.messageThreadId !== threadId) {
      throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_THREAD_ID_MISMATCH");
    }
    throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_RECORD_CREATED_CONFLICT");
  }

  async markNotCommitted(attemptId: string, errorCode: string): Promise<TopicProvisionAttempt> {
    const id = text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED");
    const code = text(errorCode, "TOPIC_PROVISION_ERROR_CODE_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_topic_provision_attempts
      SET
        state = 'NOT_COMMITTED',
        telegram_thread_id = NULL,
        last_error_code = $2,
        updated_at = now()
      WHERE attempt_id = $1 AND state = 'REQUESTED'
      RETURNING ${SELECT_COLUMNS}
      `,
      [id, code],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);

    const existing = await this.getByAttemptId(id);
    if (!existing) throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_NOT_FOUND");
    if (existing.state === "NOT_COMMITTED") return existing;
    throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_NOT_COMMITTED_CONFLICT");
  }

  async markAmbiguous(
    attemptId: string,
    errorCode: string,
    messageThreadId?: number,
  ): Promise<TopicProvisionAttempt> {
    const id = text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED");
    const code = text(errorCode, "TOPIC_PROVISION_ERROR_CODE_REQUIRED");
    const threadId = messageThreadId === undefined
      ? undefined
      : positiveInt(messageThreadId, "MESSAGE_THREAD_ID_INVALID");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_topic_provision_attempts
      SET
        state = 'AMBIGUOUS',
        telegram_thread_id = COALESCE($3, telegram_thread_id),
        last_error_code = $2,
        updated_at = now()
      WHERE attempt_id = $1 AND state = 'REQUESTED'
      RETURNING ${SELECT_COLUMNS}
      `,
      [id, code, threadId ?? null],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);

    const existing = await this.getByAttemptId(id);
    if (!existing) throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_NOT_FOUND");
    if (existing.state === "AMBIGUOUS") {
      if (
        threadId !== undefined
        && existing.messageThreadId !== undefined
        && existing.messageThreadId !== threadId
      ) {
        throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_THREAD_ID_MISMATCH");
      }
      return existing;
    }
    throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_AMBIGUOUS_CONFLICT");
  }

  async markActivated(attemptId: string): Promise<TopicProvisionAttempt> {
    const id = text(attemptId, "TOPIC_PROVISION_ATTEMPT_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_topic_provision_attempts
      SET state = 'ACTIVATED', last_error_code = NULL, updated_at = now()
      WHERE attempt_id = $1
        AND state IN ('REQUESTED','CREATED','AMBIGUOUS')
        AND telegram_thread_id IS NOT NULL
      RETURNING ${SELECT_COLUMNS}
      `,
      [id],
    );
    if (updated.rows[0]) return attemptFromRow(updated.rows[0]);

    const existing = await this.getByAttemptId(id);
    if (!existing) throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ATTEMPT_NOT_FOUND");
    if (existing.state === "ACTIVATED" && existing.messageThreadId !== undefined) return existing;
    throw new TopicProvisioningJournalConflictError("TOPIC_PROVISION_ACTIVATION_JOURNAL_CONFLICT");
  }

  async listReconciliationCandidates(limit: number): Promise<TopicProvisionAttempt[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 1000) {
      throw new Error("TOPIC_PROVISION_RECONCILE_LIMIT_INVALID");
    }
    const result = await this.sql.query<Row>(
      `
      SELECT ${SELECT_COLUMNS}
      FROM tgs_topic_provision_attempts
      WHERE state IN ('REQUESTED','CREATED','AMBIGUOUS')
      ORDER BY updated_at ASC, attempt_id ASC
      LIMIT $1
      `,
      [limit],
    );
    return result.rows.map(attemptFromRow);
  }
}

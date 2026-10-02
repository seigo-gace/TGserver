import { normalizeTelegramLocator, TelegramLocator } from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ObjectDeleteTarget = {
  objectId: string;
  version: number;
  chunks: Array<{ chunkIndex: number; locator: TelegramLocator }>;
};

export class ObjectDeleteLifecycleConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectDeleteLifecycleConflictError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectDeleteLifecycleConflictError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectDeleteLifecycleConflictError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ObjectDeleteLifecycleConflictError(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Coordinates the logical tombstone/finalize boundary for vNext objects.
 *
 * Physical Telegram deletion is deliberately performed outside this class through
 * the crash-safe ObjectDeleteJournal. Finalization is refused while any primary
 * chunk delete is unproven or any replica remains non-RETIRED.
 */
export class PostgresObjectDeleteLifecycle {
  constructor(private readonly sql: SqlExecutor) {}

  async begin(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
  }): Promise<ObjectDeleteTarget> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const result = await this.sql.query<Row>(
      `WITH target AS (
         UPDATE tgs_objects
         SET state = 'TOMBSTONED',
             updated_at = CASE WHEN state = 'ACTIVE' THEN now() ELSE updated_at END
         WHERE object_id = $1 AND tenant_id = $2 AND namespace_id = $3
           AND state IN ('ACTIVE','TOMBSTONED') AND current_version > 0
         RETURNING object_id, current_version
       )
       SELECT t.object_id, t.current_version AS version,
              c.chunk_index, c.provider_id, c.bot_slot_id, c.chat_id,
              c.message_thread_id, c.message_id, c.telegram_file_id,
              c.telegram_file_unique_id
       FROM target t
       JOIN tgs_object_versions v
         ON v.object_id = t.object_id AND v.version = t.current_version
        AND v.state = 'COMMITTED'
       LEFT JOIN tgs_object_chunks c
         ON c.object_id = v.object_id AND c.version = v.version
       ORDER BY c.chunk_index ASC NULLS LAST`,
      [objectId, tenantId, namespaceId],
    );
    if (!result.rows[0]) throw new ObjectDeleteLifecycleConflictError("OBJECT_DELETE_TARGET_INVALID");
    const version = positiveInt(result.rows[0].version, "OBJECT_VERSION_INVALID");
    const chunks = result.rows
      .filter((row) => row.chunk_index !== null && row.chunk_index !== undefined)
      .map((row) => {
        const messageThreadId = optionalPositiveInt(row.message_thread_id, "MESSAGE_THREAD_ID_INVALID");
        return {
          chunkIndex: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
          locator: normalizeTelegramLocator({
            providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
            botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
            chatId: text(row.chat_id, "CHAT_ID_INVALID"),
            ...(messageThreadId === undefined ? {} : { messageThreadId }),
            messageId: positiveInt(row.message_id, "MESSAGE_ID_INVALID"),
            ...(optionalText(row.telegram_file_id) ? { fileId: optionalText(row.telegram_file_id) } : {}),
            ...(optionalText(row.telegram_file_unique_id)
              ? { fileUniqueId: optionalText(row.telegram_file_unique_id) }
              : {}),
          }),
        };
      });
    return { objectId: uuid(result.rows[0].object_id, "OBJECT_ID_INVALID"), version, chunks };
  }

  async finalize(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    version: number;
  }): Promise<void> {
    const tenantId = text(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = text(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const result = await this.sql.query<Row>(
      `WITH ready AS (
         SELECT o.object_id, o.current_version
         FROM tgs_objects o
         WHERE o.object_id = $1 AND o.tenant_id = $2 AND o.namespace_id = $3
           AND o.state = 'TOMBSTONED' AND o.current_version = $4
           AND NOT EXISTS (
             SELECT 1
             FROM tgs_object_chunks c
             LEFT JOIN tgs_object_delete_attempts d
               ON d.object_id = c.object_id
              AND d.version = c.version
              AND d.chunk_index = c.chunk_index
             WHERE c.object_id = o.object_id AND c.version = o.current_version
               AND (d.attempt_id IS NULL OR d.state NOT IN ('DELETED','CLEANED'))
           )
           AND NOT EXISTS (
             SELECT 1 FROM tgs_object_replicas r
             WHERE r.object_id = o.object_id AND r.version = o.current_version
               AND r.state <> 'RETIRED'
           )
         FOR UPDATE OF o
       ), version_tombstone AS (
         UPDATE tgs_object_versions v
         SET state = 'TOMBSTONED'
         FROM ready r
         WHERE v.object_id = r.object_id AND v.version = r.current_version
           AND v.state = 'COMMITTED'
         RETURNING v.object_id, v.version
       )
       UPDATE tgs_objects o
       SET state = 'DELETED', updated_at = now()
       FROM version_tombstone v
       WHERE o.object_id = v.object_id AND o.current_version = v.version
       RETURNING o.object_id`,
      [objectId, tenantId, namespaceId, version],
    );
    if (!result.rows[0]) {
      const current = await this.sql.query<Row>(
        `SELECT state, current_version FROM tgs_objects
         WHERE object_id = $1 AND tenant_id = $2 AND namespace_id = $3 LIMIT 1`,
        [objectId, tenantId, namespaceId],
      );
      if (current.rows[0]
        && current.rows[0].state === "DELETED"
        && Number(current.rows[0].current_version) === version) return;
      throw new ObjectDeleteLifecycleConflictError("OBJECT_DELETE_FINALIZE_NOT_READY");
    }
  }
}

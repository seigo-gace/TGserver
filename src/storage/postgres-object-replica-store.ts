import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import { VNextManifestChunk } from "./vnext-object-manifest";

export type VNextObjectReplicaState =
  | "STAGING"
  | "HEALTHY"
  | "DEGRADED"
  | "REPAIRING"
  | "QUARANTINED"
  | "RETIRED";

export type VNextObjectReplicaRecord = {
  replicaId: string;
  objectId: string;
  version: number;
  replicaIndex: number;
  state: VNextObjectReplicaState;
  targetClass: string;
  lastErrorCode?: string;
  createdAt: string;
  verifiedAt?: string;
  updatedAt: string;
};

export class VNextObjectReplicaConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectReplicaConflictError";
  }
}

type Row = Record<string, unknown>;

const STATES = new Set<VNextObjectReplicaState>([
  "STAGING", "HEALTHY", "DEGRADED", "REPAIRING", "QUARANTINED", "RETIRED",
]);

const SELECT_COLUMNS = `
  replica_id, object_id, version, replica_index, state, target_class,
  last_error_code, created_at, verified_at, updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextObjectReplicaConflictError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new VNextObjectReplicaConflictError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextObjectReplicaConflictError(code);
  return parsed;
}

function hash(value: unknown): string {
  const normalized = text(value, "REPLICA_CHUNK_SHA256_INVALID").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new VNextObjectReplicaConflictError("REPLICA_CHUNK_SHA256_INVALID");
  return normalized;
}

function iso(value: unknown, code: string): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new VNextObjectReplicaConflictError(code);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalIso(value: unknown, code: string): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return iso(value, code);
}

function replicaState(value: unknown): VNextObjectReplicaState {
  const normalized = text(value, "REPLICA_STATE_INVALID") as VNextObjectReplicaState;
  if (!STATES.has(normalized)) throw new VNextObjectReplicaConflictError("REPLICA_STATE_INVALID");
  return normalized;
}

function recordFromRow(row: Row): VNextObjectReplicaRecord {
  return {
    replicaId: uuid(row.replica_id, "REPLICA_ID_INVALID"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    replicaIndex: positiveInt(row.replica_index, "REPLICA_INDEX_INVALID"),
    state: replicaState(row.state),
    targetClass: text(row.target_class, "REPLICA_TARGET_CLASS_INVALID"),
    ...(optionalText(row.last_error_code) ? { lastErrorCode: optionalText(row.last_error_code) } : {}),
    createdAt: iso(row.created_at, "REPLICA_CREATED_AT_INVALID"),
    ...(optionalIso(row.verified_at, "REPLICA_VERIFIED_AT_INVALID")
      ? { verifiedAt: optionalIso(row.verified_at, "REPLICA_VERIFIED_AT_INVALID") }
      : {}),
    updatedAt: iso(row.updated_at, "REPLICA_UPDATED_AT_INVALID"),
  };
}

function normalizeChunk(chunk: VNextManifestChunk, expectedIndex: number): VNextManifestChunk {
  const index = positiveInt(chunk.index, "REPLICA_CHUNK_INDEX_INVALID");
  if (index !== expectedIndex) throw new VNextObjectReplicaConflictError("REPLICA_CHUNK_ORDER_INVALID");
  const bytes = positiveInt(chunk.bytes, "REPLICA_CHUNK_BYTES_INVALID");
  const providerId = text(chunk.locator.providerId, "REPLICA_PROVIDER_ID_REQUIRED");
  const botSlotId = text(chunk.locator.botSlotId, "REPLICA_BOT_SLOT_ID_REQUIRED");
  const chatId = text(chunk.locator.chatId, "REPLICA_CHAT_ID_REQUIRED");
  const messageId = positiveInt(chunk.locator.messageId, "REPLICA_MESSAGE_ID_INVALID");
  const messageThreadId = chunk.locator.messageThreadId === undefined
    ? undefined
    : positiveInt(chunk.locator.messageThreadId, "REPLICA_THREAD_ID_INVALID");
  return {
    index,
    bytes,
    sha256: hash(chunk.sha256),
    locator: {
      providerId,
      botSlotId,
      chatId,
      ...(messageThreadId === undefined ? {} : { messageThreadId }),
      messageId,
      ...(chunk.locator.fileId ? { fileId: text(chunk.locator.fileId, "REPLICA_FILE_ID_INVALID") } : {}),
      ...(chunk.locator.fileUniqueId
        ? { fileUniqueId: text(chunk.locator.fileUniqueId, "REPLICA_FILE_UNIQUE_ID_INVALID") }
        : {}),
    },
  };
}

function chunksJson(chunks: readonly VNextManifestChunk[]): string {
  return JSON.stringify(chunks.map((chunk) => ({
    chunk_index: chunk.index,
    bytes: chunk.bytes,
    sha256: chunk.sha256,
    provider_id: chunk.locator.providerId,
    bot_slot_id: chunk.locator.botSlotId,
    chat_id: chunk.locator.chatId,
    message_thread_id: chunk.locator.messageThreadId ?? null,
    message_id: chunk.locator.messageId,
    telegram_file_id: chunk.locator.fileId ?? null,
    telegram_file_unique_id: chunk.locator.fileUniqueId ?? null,
  })));
}

export class PostgresVNextObjectReplicaStore {
  constructor(private readonly sql: SqlExecutor) {}

  private async getById(replicaId: string): Promise<VNextObjectReplicaRecord | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_object_replicas WHERE replica_id = $1 LIMIT 1`,
      [uuid(replicaId, "REPLICA_ID_INVALID")],
    );
    return result.rows[0] ? recordFromRow(result.rows[0]) : null;
  }

  private async getByLogicalKey(objectId: string, version: number, replicaIndex: number): Promise<VNextObjectReplicaRecord | null> {
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_replicas
       WHERE object_id = $1 AND version = $2 AND replica_index = $3
       LIMIT 1`,
      [objectId, version, replicaIndex],
    );
    return result.rows[0] ? recordFromRow(result.rows[0]) : null;
  }

  async registerReplica(input: {
    replicaId?: string;
    objectId: string;
    version: number;
    replicaIndex: number;
    targetClass: string;
  }): Promise<VNextObjectReplicaRecord> {
    const requestedReplicaId = input.replicaId ? uuid(input.replicaId, "REPLICA_ID_INVALID") : undefined;
    const replicaId = requestedReplicaId ?? randomUUID();
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const replicaIndex = positiveInt(input.replicaIndex, "REPLICA_INDEX_INVALID");
    const targetClass = text(input.targetClass, "REPLICA_TARGET_CLASS_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_replicas (
         replica_id, object_id, version, replica_index, state, target_class
       )
       SELECT $1, v.object_id, v.version, $4, 'STAGING', $5
       FROM tgs_object_versions v
       JOIN tgs_objects o ON o.object_id = v.object_id
       WHERE v.object_id = $2 AND v.version = $3 AND v.state = 'COMMITTED' AND o.state = 'ACTIVE'
       ON CONFLICT (object_id, version, replica_index) DO NOTHING
       RETURNING ${SELECT_COLUMNS}`,
      [replicaId, objectId, version, replicaIndex, targetClass],
    );
    if (inserted.rows[0]) return recordFromRow(inserted.rows[0]);
    const existing = await this.getByLogicalKey(objectId, version, replicaIndex);
    if (!existing) throw new VNextObjectReplicaConflictError("REPLICA_REGISTER_TARGET_INVALID");
    if (existing.targetClass !== targetClass || (requestedReplicaId && existing.replicaId !== requestedReplicaId)) {
      throw new VNextObjectReplicaConflictError("REPLICA_REPLAY_MISMATCH");
    }
    return existing;
  }

  async stageChunks(replicaIdInput: string, chunksInput: readonly VNextManifestChunk[]): Promise<number> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID");
    const chunks = chunksInput.map((chunk, offset) => normalizeChunk(chunk, offset + 1));
    if (chunks.length === 0) {
      const result = await this.sql.query<Row>(
        `WITH target AS (
           SELECT r.replica_id
           FROM tgs_object_replicas r
           JOIN tgs_object_versions v ON v.object_id = r.object_id AND v.version = r.version
           WHERE r.replica_id = $1 AND r.state IN ('STAGING','REPAIRING')
             AND v.state = 'COMMITTED' AND v.chunk_count = 0
           FOR UPDATE OF r
         ), removed AS (
           DELETE FROM tgs_object_replica_chunks c USING target t
           WHERE c.replica_id = t.replica_id
         )
         SELECT replica_id FROM target`,
        [replicaId],
      );
      if (!result.rows[0]) throw new VNextObjectReplicaConflictError("REPLICA_CHUNK_SET_INVALID");
      return 0;
    }

    const result = await this.sql.query<Row>(
      `WITH target AS (
         SELECT r.replica_id, r.object_id, r.version, v.chunk_count
         FROM tgs_object_replicas r
         JOIN tgs_object_versions v ON v.object_id = r.object_id AND v.version = r.version
         WHERE r.replica_id = $1 AND r.state IN ('STAGING','REPAIRING') AND v.state = 'COMMITTED'
         FOR UPDATE OF r
       ), input AS (
         SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(
           chunk_index integer, bytes bigint, sha256 text, provider_id text,
           bot_slot_id text, chat_id text, message_thread_id bigint, message_id bigint,
           telegram_file_id text, telegram_file_unique_id text
         )
       ), checked AS (
         SELECT t.replica_id
         FROM target t
         JOIN input i ON TRUE
         JOIN tgs_object_chunks p
           ON p.object_id = t.object_id AND p.version = t.version AND p.chunk_index = i.chunk_index
         WHERE NOT EXISTS (
           SELECT 1 FROM tgs_object_chunks any_primary
           WHERE any_primary.chat_id = i.chat_id AND any_primary.message_id = i.message_id
         )
         GROUP BY t.replica_id, t.chunk_count
         HAVING count(*) = t.chunk_count
            AND count(*) = (SELECT count(*) FROM input)
            AND bool_and(i.bytes = p.bytes AND i.sha256 = p.sha256)
       )
       INSERT INTO tgs_object_replica_chunks (
         replica_id, chunk_index, bytes, sha256, provider_id, bot_slot_id, chat_id,
         message_thread_id, message_id, telegram_file_id, telegram_file_unique_id
       )
       SELECT x.replica_id, i.chunk_index, i.bytes, i.sha256, i.provider_id, i.bot_slot_id,
              i.chat_id, i.message_thread_id, i.message_id, i.telegram_file_id,
              i.telegram_file_unique_id
       FROM checked x CROSS JOIN input i
       ON CONFLICT (replica_id, chunk_index) DO UPDATE SET
         bytes = EXCLUDED.bytes,
         sha256 = EXCLUDED.sha256,
         provider_id = EXCLUDED.provider_id,
         bot_slot_id = EXCLUDED.bot_slot_id,
         chat_id = EXCLUDED.chat_id,
         message_thread_id = EXCLUDED.message_thread_id,
         message_id = EXCLUDED.message_id,
         telegram_file_id = EXCLUDED.telegram_file_id,
         telegram_file_unique_id = EXCLUDED.telegram_file_unique_id
       RETURNING replica_id`,
      [replicaId, chunksJson(chunks)],
    );
    if (result.rows.length !== chunks.length) {
      throw new VNextObjectReplicaConflictError("REPLICA_CHUNK_SET_INVALID");
    }
    return result.rows.length;
  }

  async markHealthy(replicaIdInput: string): Promise<VNextObjectReplicaRecord> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_replicas r
       SET state = 'HEALTHY', last_error_code = NULL, verified_at = now(), updated_at = now()
       WHERE r.replica_id = $1 AND r.state IN ('STAGING','REPAIRING')
         AND EXISTS (
           SELECT 1
           FROM tgs_object_versions v
           WHERE v.object_id = r.object_id AND v.version = r.version AND v.state = 'COMMITTED'
             AND (SELECT count(*) FROM tgs_object_replica_chunks rc WHERE rc.replica_id = r.replica_id) = v.chunk_count
             AND NOT EXISTS (
               SELECT 1
               FROM tgs_object_chunks p
               LEFT JOIN tgs_object_replica_chunks rc
                 ON rc.replica_id = r.replica_id AND rc.chunk_index = p.chunk_index
               WHERE p.object_id = r.object_id AND p.version = r.version
                 AND (
                   rc.chunk_index IS NULL OR rc.bytes <> p.bytes OR rc.sha256 <> p.sha256
                   OR EXISTS (
                     SELECT 1 FROM tgs_object_chunks any_primary
                     WHERE any_primary.chat_id = rc.chat_id AND any_primary.message_id = rc.message_id
                   )
                 )
             )
         )
       RETURNING ${SELECT_COLUMNS}`,
      [replicaId],
    );
    if (updated.rows[0]) return recordFromRow(updated.rows[0]);
    const existing = await this.getById(replicaId);
    if (!existing) throw new VNextObjectReplicaConflictError("REPLICA_NOT_FOUND");
    if (existing.state === "HEALTHY") return existing;
    if (existing.state === "STAGING" || existing.state === "REPAIRING") {
      throw new VNextObjectReplicaConflictError("REPLICA_HEALTH_CHECK_FAILED");
    }
    throw new VNextObjectReplicaConflictError("REPLICA_STATE_TRANSITION_NOT_ALLOWED");
  }

  async markDegraded(replicaIdInput: string, errorCodeInput: string): Promise<VNextObjectReplicaRecord> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID");
    const errorCode = text(errorCodeInput, "REPLICA_ERROR_CODE_REQUIRED");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_replicas
       SET state = 'DEGRADED', last_error_code = $2, updated_at = now()
       WHERE replica_id = $1 AND state = 'HEALTHY'
       RETURNING ${SELECT_COLUMNS}`,
      [replicaId, errorCode],
    );
    if (updated.rows[0]) return recordFromRow(updated.rows[0]);
    const existing = await this.getById(replicaId);
    if (!existing) throw new VNextObjectReplicaConflictError("REPLICA_NOT_FOUND");
    if (existing.state === "DEGRADED" && existing.lastErrorCode === errorCode) return existing;
    throw new VNextObjectReplicaConflictError("REPLICA_STATE_TRANSITION_NOT_ALLOWED");
  }

  async beginRepair(replicaIdInput: string): Promise<VNextObjectReplicaRecord> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID");
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_replicas
       SET state = 'REPAIRING', updated_at = now()
       WHERE replica_id = $1 AND state = 'DEGRADED'
       RETURNING ${SELECT_COLUMNS}`,
      [replicaId],
    );
    if (updated.rows[0]) return recordFromRow(updated.rows[0]);
    const existing = await this.getById(replicaId);
    if (!existing) throw new VNextObjectReplicaConflictError("REPLICA_NOT_FOUND");
    if (existing.state === "REPAIRING") return existing;
    throw new VNextObjectReplicaConflictError("REPLICA_STATE_TRANSITION_NOT_ALLOWED");
  }

  async listHealthy(input: { objectId: string; version: number }): Promise<VNextObjectReplicaRecord[]> {
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_replicas
       WHERE object_id = $1 AND version = $2 AND state = 'HEALTHY'
       ORDER BY replica_index ASC`,
      [objectId, version],
    );
    return result.rows.map(recordFromRow);
  }
}

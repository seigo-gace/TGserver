import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  normalizeVNextObjectManifest,
  serializeVNextObjectManifest,
  VNextObjectManifest,
} from "./vnext-object-manifest";

export type VNextObjectState = "STAGING" | "ACTIVE" | "TOMBSTONED" | "DELETED" | "QUARANTINED";

export type VNextObjectRecord = {
  objectId: string;
  tenantId: string;
  namespaceId: string;
  objectKey: string;
  state: VNextObjectState;
  currentVersion: number;
};

export class VNextObjectStoreConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectStoreConflictError";
  }
}

type Row = Record<string, unknown>;

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextObjectStoreConflictError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = required(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new VNextObjectStoreConflictError(code);
  }
  return normalized;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new VNextObjectStoreConflictError(code);
  return parsed;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextObjectStoreConflictError(code);
  return parsed;
}

function nullableText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return required(value, "OBJECT_LOCATOR_TEXT_INVALID");
}

function objectState(value: unknown): VNextObjectState {
  const state = required(value, "OBJECT_STATE_INVALID") as VNextObjectState;
  if (!["STAGING", "ACTIVE", "TOMBSTONED", "DELETED", "QUARANTINED"].includes(state)) {
    throw new VNextObjectStoreConflictError("OBJECT_STATE_INVALID");
  }
  return state;
}

function objectFromRow(row: Row): VNextObjectRecord {
  return {
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    tenantId: required(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: required(row.namespace_id, "NAMESPACE_ID_INVALID"),
    objectKey: required(row.object_key, "OBJECT_KEY_INVALID"),
    state: objectState(row.state),
    currentVersion: nonNegativeInt(row.current_version, "OBJECT_CURRENT_VERSION_INVALID"),
  };
}

function normalizeManifest(manifest: VNextObjectManifest): VNextObjectManifest {
  return normalizeVNextObjectManifest(JSON.parse(serializeVNextObjectManifest(manifest)));
}

function chunkJson(manifest: VNextObjectManifest): string {
  return JSON.stringify(manifest.chunks.map((chunk) => ({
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

function manifestsEqual(a: VNextObjectManifest, b: VNextObjectManifest): boolean {
  return serializeVNextObjectManifest(a) === serializeVNextObjectManifest(b);
}

/**
 * Durable generic object metadata store.
 *
 * Physical Telegram chunks become logically visible only after commitVersion().
 * Staging writes are atomic at the SQL-statement level, and committed manifests
 * are reconstructed from durable metadata rather than caller-supplied locators.
 */
export class PostgresVNextObjectStore {
  constructor(private readonly sql: SqlExecutor) {}

  async registerObject(input: {
    tenantId: string;
    namespaceId: string;
    objectKey: string;
    objectId?: string;
  }): Promise<VNextObjectRecord> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectKey = required(input.objectKey, "OBJECT_KEY_REQUIRED");
    const objectId = input.objectId ? uuid(input.objectId, "OBJECT_ID_INVALID") : randomUUID();
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_objects (object_id, tenant_id, namespace_id, object_key, state)
       SELECT $1, n.tenant_id, n.namespace_id, $4, 'STAGING'
       FROM tgs_namespaces n
       JOIN tgs_tenants t ON t.tenant_id = n.tenant_id
       WHERE n.tenant_id = $2 AND n.namespace_id = $3
         AND n.state = 'ACTIVE' AND t.state = 'ACTIVE'
       ON CONFLICT (tenant_id, namespace_id, object_key) DO NOTHING
       RETURNING object_id, tenant_id, namespace_id, object_key, state, current_version`,
      [objectId, tenantId, namespaceId, objectKey],
    );
    if (inserted.rows[0]) return objectFromRow(inserted.rows[0]);
    const existing = await this.sql.query<Row>(
      `SELECT object_id, tenant_id, namespace_id, object_key, state, current_version
       FROM tgs_objects
       WHERE tenant_id = $1 AND namespace_id = $2 AND object_key = $3
       LIMIT 1`,
      [tenantId, namespaceId, objectKey],
    );
    if (!existing.rows[0]) throw new VNextObjectStoreConflictError("OBJECT_REGISTER_TARGET_INVALID");
    return objectFromRow(existing.rows[0]);
  }

  async stageVersion(input: {
    tenantId: string;
    namespaceId: string;
    manifest: VNextObjectManifest;
  }): Promise<VNextObjectManifest> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const manifest = normalizeManifest(input.manifest);
    const objectId = uuid(manifest.objectId, "OBJECT_ID_INVALID");
    const inserted = await this.sql.query<Row>(
      `WITH target AS (
         SELECT o.object_id
         FROM tgs_objects o
         JOIN tgs_namespaces n ON n.tenant_id = o.tenant_id AND n.namespace_id = o.namespace_id
         JOIN tgs_tenants t ON t.tenant_id = o.tenant_id
         WHERE o.object_id = $1 AND o.tenant_id = $2 AND o.namespace_id = $3
           AND o.state IN ('STAGING','ACTIVE')
           AND n.state = 'ACTIVE' AND t.state = 'ACTIVE'
           AND $4 = o.current_version + 1
         FOR UPDATE OF o
       ), inserted_version AS (
         INSERT INTO tgs_object_versions (
           object_id, version, state, logical_bytes, sha256,
           encryption_profile, encryption_key_id, layout, chunk_count
         )
         SELECT object_id, $4, 'STAGING', $5, $6, $7, $8, $9, $10 FROM target
         ON CONFLICT (object_id, version) DO NOTHING
         RETURNING object_id, version
       ), chunk_input AS (
         SELECT * FROM jsonb_to_recordset($11::jsonb) AS x(
           chunk_index integer, bytes bigint, sha256 text, provider_id text,
           bot_slot_id text, chat_id text, message_thread_id bigint, message_id bigint,
           telegram_file_id text, telegram_file_unique_id text
         )
       ), inserted_chunks AS (
         INSERT INTO tgs_object_chunks (
           object_id, version, chunk_index, bytes, sha256, provider_id, bot_slot_id,
           chat_id, message_thread_id, message_id, telegram_file_id, telegram_file_unique_id
         )
         SELECT v.object_id, v.version, c.chunk_index, c.bytes, c.sha256, c.provider_id,
                c.bot_slot_id, c.chat_id, c.message_thread_id, c.message_id,
                c.telegram_file_id, c.telegram_file_unique_id
         FROM inserted_version v CROSS JOIN chunk_input c
         RETURNING object_id
       )
       SELECT v.object_id, v.version,
              (SELECT count(*) FROM inserted_chunks) AS inserted_chunk_count
       FROM inserted_version v`,
      [
        objectId,
        tenantId,
        namespaceId,
        manifest.version,
        manifest.logicalBytes,
        manifest.sha256,
        manifest.encryption.profile,
        manifest.encryption.keyId ?? null,
        manifest.layout,
        manifest.chunks.length,
        chunkJson(manifest),
      ],
    );
    if (inserted.rows[0]) {
      const count = nonNegativeInt(inserted.rows[0].inserted_chunk_count, "OBJECT_CHUNK_COUNT_INVALID");
      if (count !== manifest.chunks.length) {
        throw new VNextObjectStoreConflictError("OBJECT_CHUNK_COUNT_MISMATCH");
      }
      return manifest;
    }

    const existing = await this.getVersionManifest({
      tenantId,
      namespaceId,
      objectId,
      version: manifest.version,
    });
    if (!existing) throw new VNextObjectStoreConflictError("OBJECT_VERSION_STAGE_TARGET_INVALID");
    if (!manifestsEqual(existing, manifest)) {
      throw new VNextObjectStoreConflictError("OBJECT_VERSION_REPLAY_MISMATCH");
    }
    return existing;
  }

  async commitVersion(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    version: number;
  }): Promise<VNextObjectRecord> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const result = await this.sql.query<Row>(
      `WITH locked_object AS (
         SELECT o.object_id, o.current_version
         FROM tgs_objects o
         JOIN tgs_namespaces n ON n.tenant_id = o.tenant_id AND n.namespace_id = o.namespace_id
         JOIN tgs_tenants t ON t.tenant_id = o.tenant_id
         WHERE o.object_id = $1 AND o.tenant_id = $2 AND o.namespace_id = $3
           AND o.state IN ('STAGING','ACTIVE')
           AND n.state = 'ACTIVE' AND t.state = 'ACTIVE'
         FOR UPDATE OF o
       ), valid_version AS (
         SELECT v.object_id, v.version
         FROM tgs_object_versions v
         JOIN locked_object o ON o.object_id = v.object_id
         LEFT JOIN tgs_object_chunks c ON c.object_id = v.object_id AND c.version = v.version
         WHERE v.version = $4 AND v.state = 'STAGING'
           AND v.version = o.current_version + 1
         GROUP BY v.object_id, v.version, v.logical_bytes, v.chunk_count, v.layout
         HAVING count(c.chunk_index) = v.chunk_count
            AND COALESCE(sum(c.bytes), 0) = v.logical_bytes
            AND (v.layout <> 'direct' OR count(c.chunk_index) <= 1)
       ), committed AS (
         UPDATE tgs_object_versions v
         SET state = 'COMMITTED', committed_at = now()
         FROM valid_version x
         WHERE v.object_id = x.object_id AND v.version = x.version
         RETURNING v.object_id, v.version
       )
       UPDATE tgs_objects o
       SET state = 'ACTIVE', current_version = c.version, updated_at = now()
       FROM committed c
       WHERE o.object_id = c.object_id
       RETURNING o.object_id, o.tenant_id, o.namespace_id, o.object_key, o.state, o.current_version`,
      [objectId, tenantId, namespaceId, version],
    );
    if (result.rows[0]) return objectFromRow(result.rows[0]);

    const current = await this.sql.query<Row>(
      `SELECT object_id, tenant_id, namespace_id, object_key, state, current_version
       FROM tgs_objects
       WHERE object_id = $1 AND tenant_id = $2 AND namespace_id = $3
       LIMIT 1`,
      [objectId, tenantId, namespaceId],
    );
    if (!current.rows[0]) throw new VNextObjectStoreConflictError("OBJECT_NOT_FOUND");
    const record = objectFromRow(current.rows[0]);
    if (record.state === "ACTIVE" && record.currentVersion === version) return record;
    throw new VNextObjectStoreConflictError("OBJECT_VERSION_COMMIT_NOT_ALLOWED");
  }

  async getCurrentManifest(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
  }): Promise<VNextObjectManifest | null> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const current = await this.sql.query<Row>(
      `SELECT current_version
       FROM tgs_objects
       WHERE object_id = $1 AND tenant_id = $2 AND namespace_id = $3 AND state = 'ACTIVE'
       LIMIT 1`,
      [objectId, tenantId, namespaceId],
    );
    if (!current.rows[0]) return null;
    const version = positiveInt(current.rows[0].current_version, "OBJECT_CURRENT_VERSION_INVALID");
    return this.getVersionManifest({ tenantId, namespaceId, objectId, version });
  }

  private async getVersionManifest(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    version: number;
  }): Promise<VNextObjectManifest | null> {
    const rows = await this.sql.query<Row>(
      `SELECT v.object_id, v.version, v.logical_bytes, v.sha256, v.encryption_profile,
              v.encryption_key_id, v.layout, v.chunk_count, v.state AS version_state,
              c.chunk_index, c.bytes AS chunk_bytes, c.sha256 AS chunk_sha256,
              c.provider_id, c.bot_slot_id, c.chat_id, c.message_thread_id,
              c.message_id, c.telegram_file_id, c.telegram_file_unique_id
       FROM tgs_object_versions v
       JOIN tgs_objects o ON o.object_id = v.object_id
       LEFT JOIN tgs_object_chunks c ON c.object_id = v.object_id AND c.version = v.version
       WHERE v.object_id = $1 AND v.version = $2
         AND o.tenant_id = $3 AND o.namespace_id = $4
       ORDER BY c.chunk_index ASC NULLS LAST`,
      [input.objectId, input.version, input.tenantId, input.namespaceId],
    );
    if (!rows.rows[0]) return null;
    const first = rows.rows[0];
    const expectedCount = nonNegativeInt(first.chunk_count, "OBJECT_CHUNK_COUNT_INVALID");
    const chunks = rows.rows
      .filter((row) => row.chunk_index !== null && row.chunk_index !== undefined)
      .map((row) => {
        const fileId = nullableText(row.telegram_file_id);
        const fileUniqueId = nullableText(row.telegram_file_unique_id);
        return {
          index: positiveInt(row.chunk_index, "OBJECT_CHUNK_INDEX_INVALID"),
          bytes: positiveInt(row.chunk_bytes, "OBJECT_CHUNK_BYTES_INVALID"),
          sha256: required(row.chunk_sha256, "OBJECT_CHUNK_SHA256_INVALID"),
          locator: {
            providerId: required(row.provider_id, "OBJECT_PROVIDER_ID_INVALID"),
            botSlotId: required(row.bot_slot_id, "OBJECT_BOT_SLOT_ID_INVALID"),
            chatId: required(row.chat_id, "OBJECT_CHAT_ID_INVALID"),
            ...(row.message_thread_id === null || row.message_thread_id === undefined
              ? {}
              : { messageThreadId: positiveInt(row.message_thread_id, "OBJECT_THREAD_ID_INVALID") }),
            messageId: positiveInt(row.message_id, "OBJECT_MESSAGE_ID_INVALID"),
            ...(fileId ? { fileId } : {}),
            ...(fileUniqueId ? { fileUniqueId } : {}),
          },
        };
      });
    if (chunks.length !== expectedCount) {
      throw new VNextObjectStoreConflictError("OBJECT_CHUNK_COUNT_MISMATCH");
    }
    const encryptionKeyId = nullableText(first.encryption_key_id);
    return normalizeVNextObjectManifest({
      schema: "tgs.object.manifest.v2",
      object_id: uuid(first.object_id, "OBJECT_ID_INVALID"),
      version: positiveInt(first.version, "OBJECT_VERSION_INVALID"),
      logical_bytes: nonNegativeInt(first.logical_bytes, "OBJECT_LOGICAL_BYTES_INVALID"),
      sha256: required(first.sha256, "OBJECT_SHA256_INVALID"),
      encryption: {
        profile: required(first.encryption_profile, "OBJECT_ENCRYPTION_PROFILE_INVALID"),
        ...(encryptionKeyId ? { key_id: encryptionKeyId } : {}),
      },
      layout: required(first.layout, "OBJECT_LAYOUT_INVALID"),
      chunks: chunks.map((chunk) => ({
        index: chunk.index,
        bytes: chunk.bytes,
        sha256: chunk.sha256,
        locator: {
          provider_id: chunk.locator.providerId,
          bot_slot_id: chunk.locator.botSlotId,
          chat_id: chunk.locator.chatId,
          ...(chunk.locator.messageThreadId ? { message_thread_id: chunk.locator.messageThreadId } : {}),
          message_id: chunk.locator.messageId,
          ...(chunk.locator.fileId ? { file_id: chunk.locator.fileId } : {}),
          ...(chunk.locator.fileUniqueId ? { file_unique_id: chunk.locator.fileUniqueId } : {}),
        },
      })),
    });
  }
}

import { SqlExecutor } from "../control/postgres-operation-ledger";
import { VNextManifestChunk } from "./vnext-object-manifest";

export type HealthyReplicaReadCandidate = {
  replicaId: string;
  replicaIndex: number;
  chunks: VNextManifestChunk[];
};

export class ObjectReplicaReadStoreError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectReplicaReadStoreError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectReplicaReadStoreError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectReplicaReadStoreError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ObjectReplicaReadStoreError(code);
  return parsed;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new ObjectReplicaReadStoreError(code);
  return parsed;
}

function hash(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new ObjectReplicaReadStoreError(code);
  return normalized;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return positiveInt(value, code);
}

/** Read-only durable view of HEALTHY replica chunks for one committed Object version. */
export class PostgresObjectReplicaReadStore {
  constructor(private readonly sql: SqlExecutor) {}

  async listHealthyCandidates(input: {
    objectId: string;
    version: number;
  }): Promise<HealthyReplicaReadCandidate[]> {
    const objectId = uuid(input.objectId, "OBJECT_ID_INVALID");
    const version = positiveInt(input.version, "OBJECT_VERSION_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT
         r.replica_id,
         r.replica_index,
         v.chunk_count,
         rc.chunk_index,
         rc.bytes AS chunk_bytes,
         rc.sha256 AS chunk_sha256,
         rc.provider_id,
         rc.bot_slot_id,
         rc.chat_id,
         rc.message_thread_id,
         rc.message_id,
         rc.telegram_file_id,
         rc.telegram_file_unique_id
       FROM tgs_object_replicas r
       JOIN tgs_object_versions v
         ON v.object_id = r.object_id AND v.version = r.version
       LEFT JOIN tgs_object_replica_chunks rc ON rc.replica_id = r.replica_id
       WHERE r.object_id = $1 AND r.version = $2
         AND r.state = 'HEALTHY' AND v.state = 'COMMITTED'
       ORDER BY r.replica_index ASC, rc.chunk_index ASC NULLS LAST`,
      [objectId, version],
    );

    const grouped = new Map<string, {
      replicaId: string;
      replicaIndex: number;
      expectedChunks: number;
      chunks: VNextManifestChunk[];
    }>();
    for (const row of result.rows) {
      const replicaId = uuid(row.replica_id, "REPLICA_ID_INVALID");
      const replicaIndex = positiveInt(row.replica_index, "REPLICA_INDEX_INVALID");
      const expectedChunks = nonNegativeInt(row.chunk_count, "REPLICA_CHUNK_COUNT_INVALID");
      const existing = grouped.get(replicaId) ?? {
        replicaId,
        replicaIndex,
        expectedChunks,
        chunks: [],
      };
      if (existing.replicaIndex !== replicaIndex || existing.expectedChunks !== expectedChunks) {
        throw new ObjectReplicaReadStoreError("REPLICA_READ_METADATA_INCONSISTENT");
      }
      if (row.chunk_index !== null && row.chunk_index !== undefined) {
        const index = positiveInt(row.chunk_index, "REPLICA_CHUNK_INDEX_INVALID");
        if (index !== existing.chunks.length + 1) {
          throw new ObjectReplicaReadStoreError("REPLICA_CHUNK_ORDER_INVALID");
        }
        const messageThreadId = optionalPositiveInt(row.message_thread_id, "REPLICA_THREAD_ID_INVALID");
        const fileId = optionalText(row.telegram_file_id);
        const fileUniqueId = optionalText(row.telegram_file_unique_id);
        existing.chunks.push({
          index,
          bytes: positiveInt(row.chunk_bytes, "REPLICA_CHUNK_BYTES_INVALID"),
          sha256: hash(row.chunk_sha256, "REPLICA_CHUNK_SHA256_INVALID"),
          locator: {
            providerId: text(row.provider_id, "REPLICA_PROVIDER_ID_INVALID"),
            botSlotId: text(row.bot_slot_id, "REPLICA_BOT_SLOT_ID_INVALID"),
            chatId: text(row.chat_id, "REPLICA_CHAT_ID_INVALID"),
            ...(messageThreadId === undefined ? {} : { messageThreadId }),
            messageId: positiveInt(row.message_id, "REPLICA_MESSAGE_ID_INVALID"),
            ...(fileId ? { fileId } : {}),
            ...(fileUniqueId ? { fileUniqueId } : {}),
          },
        });
      }
      grouped.set(replicaId, existing);
    }

    return [...grouped.values()]
      .sort((a, b) => a.replicaIndex - b.replicaIndex || a.replicaId.localeCompare(b.replicaId))
      .map((candidate) => {
        if (candidate.chunks.length !== candidate.expectedChunks) {
          throw new ObjectReplicaReadStoreError("REPLICA_CHUNK_COUNT_MISMATCH");
        }
        return {
          replicaId: candidate.replicaId,
          replicaIndex: candidate.replicaIndex,
          chunks: candidate.chunks,
        };
      });
  }
}

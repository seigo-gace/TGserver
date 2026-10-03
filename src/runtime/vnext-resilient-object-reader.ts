import { createHash } from "crypto";
import { mapBoundedOrdered } from "../cache/vnext-object-cache";
import { TelegramLocator } from "../control/operation-ledger";
import { PostgresObjectReplicaReadStore } from "../storage/postgres-object-replica-read-store";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import {
  ObjectLocatorTransportResolver,
  VNextObjectReadCoordinator,
  VNextObjectReadCoordinatorError,
  VNextObjectReadRange,
  VNextObjectReadResult,
} from "./vnext-object-read-coordinator";

type ObjectStore = Pick<PostgresVNextObjectStore, "getCurrentManifest">;
type ReplicaStore = Pick<PostgresObjectReplicaReadStore, "listHealthyCandidates">;
type ReplicaHealthStore = Pick<PostgresVNextObjectReplicaStore, "markDegraded">;
type PrimaryReader = Pick<VNextObjectReadCoordinator, "read">;

export class VNextReplicaReadError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextReplicaReadError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextReplicaReadError(code);
  return normalized;
}

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new VNextReplicaReadError(code);
  return value;
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function replicaFailureCode(error: unknown): string {
  return error instanceof VNextReplicaReadError
    ? error.code
    : "OBJECT_REPLICA_READ_FAILED";
}

function applyRange(data: Buffer, range: VNextObjectReadRange | undefined) {
  if (!range) return { bytes: Buffer.from(data) };
  const total = data.length;
  if (total === 0) throw new VNextReplicaReadError("OBJECT_RANGE_NOT_SATISFIABLE");
  let start: number;
  let end: number;
  if ("suffixBytes" in range) {
    const suffix = positiveInt(range.suffixBytes, "OBJECT_RANGE_INVALID");
    const count = Math.min(total, suffix);
    start = total - count;
    end = total - 1;
  } else {
    if (!Number.isSafeInteger(range.start) || range.start < 0) {
      throw new VNextReplicaReadError("OBJECT_RANGE_INVALID");
    }
    if (range.start >= total) throw new VNextReplicaReadError("OBJECT_RANGE_NOT_SATISFIABLE");
    start = range.start;
    if (range.end === undefined) end = total - 1;
    else {
      if (!Number.isSafeInteger(range.end) || range.end < start) {
        throw new VNextReplicaReadError("OBJECT_RANGE_INVALID");
      }
      end = Math.min(range.end, total - 1);
    }
  }
  return {
    bytes: Buffer.from(data.subarray(start, end + 1)),
    range: { start, end, total },
  };
}

/** Reads a fully verified HEALTHY replica when the primary physical path is unavailable. */
export class VNextReplicaObjectReader {
  constructor(
    private readonly objects: ObjectStore,
    private readonly replicas: ReplicaStore,
    private readonly transports: ObjectLocatorTransportResolver,
    private readonly concurrency: number,
    private readonly health?: ReplicaHealthStore,
  ) {
    positiveInt(concurrency, "OBJECT_REPLICA_READ_CONCURRENCY_INVALID");
  }

  private async degrade(replicaId: string, error: unknown): Promise<void> {
    if (!this.health) return;
    try {
      await this.health.markDegraded(replicaId, replicaFailureCode(error));
    } catch {
      // Availability must not depend on health-state persistence. Another reader
      // may already have transitioned the replica, or the health store may be
      // temporarily unavailable. The failed candidate is still never returned.
    }
  }

  async read(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    range?: VNextObjectReadRange;
  }): Promise<VNextObjectReadResult> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = required(input.objectId, "OBJECT_ID_REQUIRED");
    const manifest = await this.objects.getCurrentManifest({ tenantId, namespaceId, objectId });
    if (!manifest) throw new VNextReplicaReadError("OBJECT_NOT_FOUND");
    const candidates = await this.replicas.listHealthyCandidates({
      objectId: manifest.objectId,
      version: manifest.version,
    });
    if (candidates.length === 0) throw new VNextReplicaReadError("OBJECT_REPLICA_UNAVAILABLE");

    for (const candidate of candidates) {
      let full: Buffer;
      try {
        if (candidate.chunks.length !== manifest.chunks.length) {
          throw new VNextReplicaReadError("OBJECT_REPLICA_CHUNK_COUNT_MISMATCH");
        }
        for (let index = 0; index < candidate.chunks.length; index++) {
          const replicaChunk = candidate.chunks[index];
          const canonical = manifest.chunks[index];
          if (
            replicaChunk.index !== canonical.index
            || replicaChunk.bytes !== canonical.bytes
            || replicaChunk.sha256 !== canonical.sha256
          ) {
            throw new VNextReplicaReadError("OBJECT_REPLICA_CANONICAL_MISMATCH");
          }
        }

        const chunks = await mapBoundedOrdered(
          candidate.chunks,
          this.concurrency,
          async (chunk) => {
            const fileId = chunk.locator.fileId?.trim();
            if (!fileId) throw new VNextReplicaReadError("OBJECT_REPLICA_FILE_ID_REQUIRED");
            const locator: TelegramLocator = {
              providerId: chunk.locator.providerId,
              botSlotId: chunk.locator.botSlotId,
              chatId: chunk.locator.chatId,
              ...(chunk.locator.messageThreadId === undefined
                ? {}
                : { messageThreadId: chunk.locator.messageThreadId }),
              messageId: chunk.locator.messageId,
              fileId,
              ...(chunk.locator.fileUniqueId === undefined
                ? {}
                : { fileUniqueId: chunk.locator.fileUniqueId }),
            };
            const transport = await this.transports.resolve(locator);
            const bytes = await transport.download(fileId);
            if (!Buffer.isBuffer(bytes)) throw new VNextReplicaReadError("OBJECT_REPLICA_DOWNLOAD_INVALID");
            if (bytes.length !== chunk.bytes) throw new VNextReplicaReadError("OBJECT_REPLICA_BYTES_MISMATCH");
            if (digest(bytes) !== chunk.sha256) throw new VNextReplicaReadError("OBJECT_REPLICA_HASH_MISMATCH");
            return Buffer.from(bytes);
          },
        );
        full = Buffer.concat(chunks);
        if (full.length !== manifest.logicalBytes) {
          throw new VNextReplicaReadError("OBJECT_REPLICA_LOGICAL_BYTES_MISMATCH");
        }
        if (digest(full) !== manifest.sha256) {
          throw new VNextReplicaReadError("OBJECT_REPLICA_OBJECT_HASH_MISMATCH");
        }
      } catch (error) {
        await this.degrade(candidate.replicaId, error);
        continue;
      }

      // Range validation is a caller/logical concern, not evidence that the
      // physical replica is unhealthy. Keep it outside the degradation block.
      const ranged = applyRange(full, input.range);
      return {
        objectId: manifest.objectId,
        version: manifest.version,
        logicalBytes: manifest.logicalBytes,
        sha256: manifest.sha256,
        bytes: ranged.bytes,
        ...(ranged.range ? { range: ranged.range } : {}),
      };
    }
    throw new VNextReplicaReadError("OBJECT_REPLICA_READ_FAILED");
  }
}

const LOGICAL_PRIMARY_ERRORS = new Set([
  "OBJECT_NOT_FOUND",
  "OBJECT_RANGE_INVALID",
  "OBJECT_RANGE_NOT_SATISFIABLE",
]);

/** Primary-first reader with verified HEALTHY-replica failover for physical read failures. */
export class VNextResilientObjectReader {
  constructor(
    private readonly primary: PrimaryReader,
    private readonly replica: Pick<VNextReplicaObjectReader, "read">,
  ) {}

  async read(input: Parameters<PrimaryReader["read"]>[0]): Promise<VNextObjectReadResult> {
    try {
      return await this.primary.read(input);
    } catch (error) {
      if (
        error instanceof VNextObjectReadCoordinatorError
        && LOGICAL_PRIMARY_ERRORS.has(error.code)
      ) {
        throw error;
      }
      return this.replica.read(input);
    }
  }
}

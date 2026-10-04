import { createHash } from "crypto";
import { TelegramLocator } from "../control/operation-ledger";
import {
  mapBoundedOrdered,
  VNextObjectCache,
  VNextObjectCacheKey,
} from "../cache/vnext-object-cache";
import { HostedTelegramObjectTransport } from "../providers/telegram/hosted-object-transport";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { VNextObjectManifest } from "../storage/vnext-object-manifest";

export type VNextObjectReadRange =
  | { start: number; end?: number }
  | { suffixBytes: number };

export type VNextObjectReadResult = {
  objectId: string;
  version: number;
  logicalBytes: number;
  sha256: string;
  bytes: Buffer;
  range?: { start: number; end: number; total: number };
};

export interface ObjectLocatorTransportResolver {
  resolve(locator: TelegramLocator): Promise<Pick<HostedTelegramObjectTransport, "download">>;
}

export class VNextObjectReadCoordinatorError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectReadCoordinatorError";
  }
}

type ObjectStore = Pick<PostgresVNextObjectStore, "getCurrentManifest">;

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextObjectReadCoordinatorError(code);
  return normalized;
}

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new VNextObjectReadCoordinatorError(code);
  return value;
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function cacheKey(input: {
  tenantId: string;
  namespaceId: string;
  manifest: VNextObjectManifest;
}): VNextObjectCacheKey {
  return {
    tenantId: input.tenantId,
    namespaceId: input.namespaceId,
    objectId: input.manifest.objectId,
    version: input.manifest.version,
    sha256: input.manifest.sha256,
  };
}

function applyRange(data: Buffer, range: VNextObjectReadRange | undefined): {
  bytes: Buffer;
  range?: { start: number; end: number; total: number };
} {
  if (!range) return { bytes: Buffer.from(data) };
  const total = data.length;
  if (total === 0) throw new VNextObjectReadCoordinatorError("OBJECT_RANGE_NOT_SATISFIABLE");

  let start: number;
  let end: number;
  if ("suffixBytes" in range) {
    const suffixBytes = positiveInt(range.suffixBytes, "OBJECT_RANGE_INVALID");
    const count = Math.min(total, suffixBytes);
    start = total - count;
    end = total - 1;
  } else {
    if (!Number.isSafeInteger(range.start) || range.start < 0) {
      throw new VNextObjectReadCoordinatorError("OBJECT_RANGE_INVALID");
    }
    if (range.start >= total) throw new VNextObjectReadCoordinatorError("OBJECT_RANGE_NOT_SATISFIABLE");
    start = range.start;
    if (range.end === undefined) {
      end = total - 1;
    } else {
      if (!Number.isSafeInteger(range.end) || range.end < start) {
        throw new VNextObjectReadCoordinatorError("OBJECT_RANGE_INVALID");
      }
      end = Math.min(range.end, total - 1);
    }
  }
  return {
    bytes: Buffer.from(data.subarray(start, end + 1)),
    range: { start, end, total },
  };
}

/**
 * Verified Native Object read coordinator.
 *
 * Telegram remains the physical payload authority while PostgreSQL Manifest v2
 * determines which exact chunks belong to the logical object. Every downloaded
 * chunk and the reconstructed object are hash-verified before data is returned.
 * Cache is rebuildable only: cache failure never becomes logical authority.
 */
export class VNextObjectReadCoordinator {
  constructor(
    private readonly objects: ObjectStore,
    private readonly transports: ObjectLocatorTransportResolver,
    private readonly concurrency: number,
    private readonly cache?: VNextObjectCache,
  ) {
    positiveInt(concurrency, "OBJECT_READ_CONCURRENCY_INVALID");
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
    if (!manifest) throw new VNextObjectReadCoordinatorError("OBJECT_NOT_FOUND");

    const key = cacheKey({ tenantId, namespaceId, manifest });
    let full: Buffer | null = null;
    if (this.cache) {
      try {
        const cached = await this.cache.get(key);
        if (cached && cached.length === manifest.logicalBytes && digest(cached) === manifest.sha256) {
          full = Buffer.from(cached);
        }
      } catch {
        full = null;
      }
    }

    if (!full) {
      if (manifest.logicalBytes === 0) {
        full = Buffer.alloc(0);
      } else {
        const chunks = await mapBoundedOrdered(
          manifest.chunks,
          this.concurrency,
          async (chunk) => {
            const fileId = chunk.locator.fileId?.trim();
            if (!fileId) throw new VNextObjectReadCoordinatorError("OBJECT_CHUNK_FILE_ID_REQUIRED");
            const transport = await this.transports.resolve({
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
            });
            const bytes = await transport.download(fileId);
            if (!Buffer.isBuffer(bytes)) throw new VNextObjectReadCoordinatorError("OBJECT_CHUNK_DOWNLOAD_INVALID");
            if (bytes.length !== chunk.bytes) throw new VNextObjectReadCoordinatorError("OBJECT_CHUNK_BYTES_MISMATCH");
            if (digest(bytes) !== chunk.sha256) throw new VNextObjectReadCoordinatorError("OBJECT_CHUNK_HASH_MISMATCH");
            return Buffer.from(bytes);
          },
        );
        full = Buffer.concat(chunks);
      }

      if (full.length !== manifest.logicalBytes) {
        throw new VNextObjectReadCoordinatorError("OBJECT_LOGICAL_BYTES_MISMATCH");
      }
      if (digest(full) !== manifest.sha256) {
        throw new VNextObjectReadCoordinatorError("OBJECT_HASH_MISMATCH");
      }
      if (this.cache) await this.cache.put(key, full).catch(() => false);
    }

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
}

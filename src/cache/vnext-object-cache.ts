import { createHash, randomUUID } from "crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import { join, resolve } from "path";

export type VNextObjectCacheKey = {
  tenantId: string;
  namespaceId: string;
  objectId: string;
  version: number;
  sha256: string;
};

export interface VNextObjectCache {
  get(key: VNextObjectCacheKey): Promise<Buffer | null>;
  put(key: VNextObjectCacheKey, data: Buffer): Promise<boolean>;
  invalidate(key: VNextObjectCacheKey): Promise<void>;
}

export class VNextObjectCacheError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectCacheError";
  }
}

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextObjectCacheError(code);
  return value.trim();
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextObjectCacheError(code);
  return parsed;
}

function expectedSha(value: unknown): string {
  const normalized = required(value, "CACHE_SHA256_INVALID").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new VNextObjectCacheError("CACHE_SHA256_INVALID");
  return normalized;
}

function normalizeKey(key: VNextObjectCacheKey): VNextObjectCacheKey {
  return {
    tenantId: required(key.tenantId, "CACHE_TENANT_ID_REQUIRED"),
    namespaceId: required(key.namespaceId, "CACHE_NAMESPACE_ID_REQUIRED"),
    objectId: required(key.objectId, "CACHE_OBJECT_ID_REQUIRED"),
    version: positiveInt(key.version, "CACHE_OBJECT_VERSION_INVALID"),
    sha256: expectedSha(key.sha256),
  };
}

function digestKey(key: VNextObjectCacheKey): string {
  const normalized = normalizeKey(key);
  return createHash("sha256")
    .update(normalized.tenantId).update("\0")
    .update(normalized.namespaceId).update("\0")
    .update(normalized.objectId).update("\0")
    .update(String(normalized.version)).update("\0")
    .update(normalized.sha256)
    .digest("hex");
}

function digestData(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function assertContent(key: VNextObjectCacheKey, data: Buffer): void {
  if (digestData(data) !== normalizeKey(key).sha256) {
    throw new VNextObjectCacheError("CACHE_CONTENT_HASH_MISMATCH");
  }
}

type MemoryEntry = { data: Buffer; bytes: number };

/** L1 rebuildable LRU cache. Capacity values are injected from measured policy. */
export class InMemoryVNextObjectCache implements VNextObjectCache {
  private readonly entries = new Map<string, MemoryEntry>();
  private bytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {
    positiveInt(maxEntries, "CACHE_MAX_ENTRIES_INVALID");
    positiveInt(maxBytes, "CACHE_MAX_BYTES_INVALID");
  }

  async get(key: VNextObjectCacheKey): Promise<Buffer | null> {
    const id = digestKey(key);
    const entry = this.entries.get(id);
    if (!entry) return null;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return Buffer.from(entry.data);
  }

  async put(key: VNextObjectCacheKey, data: Buffer): Promise<boolean> {
    assertContent(key, data);
    if (data.length > this.maxBytes) return false;
    const id = digestKey(key);
    const existing = this.entries.get(id);
    if (existing) {
      this.bytes -= existing.bytes;
      this.entries.delete(id);
    }
    const copy = Buffer.from(data);
    this.entries.set(id, { data: copy, bytes: copy.length });
    this.bytes += copy.length;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.entries().next().value as [string, MemoryEntry] | undefined;
      if (!oldest) break;
      this.entries.delete(oldest[0]);
      this.bytes -= oldest[1].bytes;
    }
    return this.entries.has(id);
  }

  async invalidate(key: VNextObjectCacheKey): Promise<void> {
    const id = digestKey(key);
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    this.bytes -= entry.bytes;
  }
}

/** L2 rebuildable filesystem cache with atomic replacement and hash verification. */
export class FileSystemVNextObjectCache implements VNextObjectCache {
  private readonly root: string;

  constructor(rootDir: string, private readonly maxEntryBytes: number) {
    this.root = resolve(required(rootDir, "CACHE_ROOT_REQUIRED"));
    positiveInt(maxEntryBytes, "CACHE_MAX_ENTRY_BYTES_INVALID");
  }

  private path(key: VNextObjectCacheKey): string {
    return join(this.root, `${digestKey(key)}.bin`);
  }

  async get(key: VNextObjectCacheKey): Promise<Buffer | null> {
    const path = this.path(key);
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (data.length > this.maxEntryBytes || digestData(data) !== normalizeKey(key).sha256) {
      await unlink(path).catch(() => undefined);
      return null;
    }
    return data;
  }

  async put(key: VNextObjectCacheKey, data: Buffer): Promise<boolean> {
    assertContent(key, data);
    if (data.length > this.maxEntryBytes) return false;
    await mkdir(this.root, { recursive: true });
    const finalPath = this.path(key);
    const tempPath = `${finalPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, data, { flag: "wx" });
      await rename(tempPath, finalPath);
    } finally {
      await unlink(tempPath).catch(() => undefined);
    }
    return true;
  }

  async invalidate(key: VNextObjectCacheKey): Promise<void> {
    await unlink(this.path(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export class TieredVNextObjectCache implements VNextObjectCache {
  constructor(
    private readonly l1: VNextObjectCache,
    private readonly l2: VNextObjectCache,
  ) {}

  async get(key: VNextObjectCacheKey): Promise<Buffer | null> {
    const hot = await this.l1.get(key);
    if (hot) return hot;
    const cold = await this.l2.get(key);
    if (!cold) return null;
    await this.l1.put(key, cold);
    return cold;
  }

  async put(key: VNextObjectCacheKey, data: Buffer): Promise<boolean> {
    const l2 = await this.l2.put(key, data);
    const l1 = await this.l1.put(key, data);
    return l1 || l2;
  }

  async invalidate(key: VNextObjectCacheKey): Promise<void> {
    await Promise.all([this.l1.invalidate(key), this.l2.invalidate(key)]);
  }
}

/** Ordered bounded concurrency helper for chunk/range reads. */
export async function mapBoundedOrdered<T, R>(
  items: readonly T[],
  concurrencyInput: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const concurrency = positiveInt(concurrencyInput, "BOUNDED_CONCURRENCY_INVALID");
  const results = new Array<R>(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (true) {
      const index = next;
      if (index >= items.length) return;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

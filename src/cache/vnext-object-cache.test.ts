import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  FileSystemVNextObjectCache,
  InMemoryVNextObjectCache,
  mapBoundedOrdered,
  TieredVNextObjectCache,
  VNextObjectCache,
  VNextObjectCacheKey,
} from "./vnext-object-cache";

function key(id: string, data: Buffer): VNextObjectCacheKey {
  return {
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId: id,
    version: 1,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}

test("L1 cache uses injected LRU entry capacity and defensive buffer copies", async () => {
  const cache = new InMemoryVNextObjectCache(2, 100);
  const a = Buffer.from("a");
  const b = Buffer.from("b");
  const c = Buffer.from("c");
  await cache.put(key("a", a), a);
  await cache.put(key("b", b), b);
  assert.equal((await cache.get(key("a", a)))?.toString(), "a");
  await cache.put(key("c", c), c);
  assert.equal(await cache.get(key("b", b)), null);
  const returned = await cache.get(key("a", a));
  assert.ok(returned);
  returned[0] = 0x7a;
  assert.equal((await cache.get(key("a", a)))?.toString(), "a");
});

test("cache rejects content whose bytes do not match the declared object hash", async () => {
  const cache = new InMemoryVNextObjectCache(2, 100);
  await assert.rejects(
    () => cache.put(key("a", Buffer.from("expected")), Buffer.from("wrong")),
    (error: unknown) => error instanceof Error && error.message === "CACHE_CONTENT_HASH_MISMATCH",
  );
});

test("L2 cache atomically persists data and discards corrupted rebuildable entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "tgs-vnext-cache-"));
  try {
    const cache = new FileSystemVNextObjectCache(root, 100);
    const data = Buffer.from("payload");
    const cacheKey = key("obj", data);
    assert.equal(await cache.put(cacheKey, data), true);
    assert.equal((await cache.get(cacheKey))?.toString(), "payload");
    const files = await readdir(root);
    assert.equal(files.length, 1);
    await writeFile(join(root, files[0]), Buffer.from("corrupt"));
    assert.equal(await cache.get(cacheKey), null);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("tiered cache promotes an L2 hit to L1", async () => {
  const data = Buffer.from("payload");
  const cacheKey = key("obj", data);
  let l1Value: Buffer | null = null;
  let l2Gets = 0;
  const l1: VNextObjectCache = {
    async get() { return l1Value ? Buffer.from(l1Value) : null; },
    async put(_key, value) { l1Value = Buffer.from(value); return true; },
    async invalidate() { l1Value = null; },
  };
  const l2: VNextObjectCache = {
    async get() { l2Gets += 1; return Buffer.from(data); },
    async put() { return true; },
    async invalidate() {},
  };
  const cache = new TieredVNextObjectCache(l1, l2);
  assert.equal((await cache.get(cacheKey))?.toString(), "payload");
  assert.equal((await cache.get(cacheKey))?.toString(), "payload");
  assert.equal(l2Gets, 1);
});

test("bounded ordered map never exceeds injected concurrency and preserves result order", async () => {
  let active = 0;
  let maxActive = 0;
  const result = await mapBoundedOrdered([3, 1, 2, 4], 2, async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, value));
    active -= 1;
    return value * 10;
  });
  assert.equal(maxActive <= 2, true);
  assert.deepEqual(result, [30, 10, 20, 40]);
});

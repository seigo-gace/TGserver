import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { TelegramLocator } from "../control/operation-ledger";
import { VNextObjectCache, VNextObjectCacheKey } from "../cache/vnext-object-cache";
import { VNextObjectManifest, VNEXT_OBJECT_MANIFEST_SCHEMA } from "../storage/vnext-object-manifest";
import {
  ObjectLocatorTransportResolver,
  VNextObjectReadCoordinator,
  VNextObjectReadCoordinatorError,
} from "./vnext-object-read-coordinator";

const objectId = "11111111-1111-4111-8111-111111111111";
const data = Buffer.from("abcdef");
const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");

function locator(index: number): TelegramLocator {
  return {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1001",
    messageThreadId: 77,
    messageId: 100 + index,
    fileId: `file-${index}`,
  };
}

function manifest(): VNextObjectManifest {
  const first = Buffer.from("abc");
  const second = Buffer.from("def");
  return {
    schema: VNEXT_OBJECT_MANIFEST_SCHEMA,
    objectId,
    version: 1,
    logicalBytes: data.length,
    sha256: sha(data),
    encryption: { profile: "none" },
    layout: "chunked",
    chunks: [
      { index: 1, bytes: first.length, sha256: sha(first), locator: locator(1) },
      { index: 2, bytes: second.length, sha256: sha(second), locator: locator(2) },
    ],
  };
}

class MemoryCache implements VNextObjectCache {
  value: Buffer | null = null;
  getCount = 0;
  putCount = 0;
  async get(_key: VNextObjectCacheKey) {
    this.getCount += 1;
    return this.value ? Buffer.from(this.value) : null;
  }
  async put(_key: VNextObjectCacheKey, value: Buffer) {
    this.putCount += 1;
    this.value = Buffer.from(value);
    return true;
  }
  async invalidate() { this.value = null; }
}

function makeReader(options?: { corruptSecond?: boolean; cache?: MemoryCache }) {
  const calls: string[] = [];
  const transports: ObjectLocatorTransportResolver = {
    async resolve(locatorInput) {
      calls.push(locatorInput.fileId ?? "");
      return {
        async download(fileId: string) {
          if (fileId === "file-1") return Buffer.from("abc");
          if (fileId === "file-2") return Buffer.from(options?.corruptSecond ? "xyz" : "def");
          throw new Error("UNKNOWN_FILE");
        },
      };
    },
  };
  const reader = new VNextObjectReadCoordinator(
    { async getCurrentManifest() { return manifest(); } },
    transports,
    2,
    options?.cache,
  );
  return { reader, calls };
}

const request = {
  tenantId: "tenant-a",
  namespaceId: "objects",
  objectId,
};

test("read reconstructs ordered chunks and verifies every chunk plus full object hash", async () => {
  const { reader, calls } = makeReader();
  const result = await reader.read(request);
  assert.equal(result.bytes.toString(), "abcdef");
  assert.equal(result.sha256, sha(data));
  assert.deepEqual(calls.sort(), ["file-1", "file-2"]);
});

test("read supports prefix/open-ended and suffix byte ranges after full integrity verification", async () => {
  const { reader } = makeReader();
  const middle = await reader.read({ ...request, range: { start: 1, end: 3 } });
  assert.equal(middle.bytes.toString(), "bcd");
  assert.deepEqual(middle.range, { start: 1, end: 3, total: 6 });

  const suffix = await reader.read({ ...request, range: { suffixBytes: 2 } });
  assert.equal(suffix.bytes.toString(), "ef");
  assert.deepEqual(suffix.range, { start: 4, end: 5, total: 6 });
});

test("corrupt Telegram chunk is rejected before any payload is returned or cached", async () => {
  const cache = new MemoryCache();
  const { reader } = makeReader({ corruptSecond: true, cache });
  await assert.rejects(
    reader.read(request),
    (error: unknown) => {
      assert.equal(error instanceof VNextObjectReadCoordinatorError, true);
      assert.equal((error as VNextObjectReadCoordinatorError).code, "OBJECT_CHUNK_HASH_MISMATCH");
      return true;
    },
  );
  assert.equal(cache.putCount, 0);
});

test("verified rebuildable cache can satisfy later reads without physical Telegram access", async () => {
  const cache = new MemoryCache();
  const first = makeReader({ cache });
  const firstResult = await first.reader.read(request);
  assert.equal(firstResult.bytes.toString(), "abcdef");
  assert.equal(cache.putCount, 1);

  const calls: string[] = [];
  const second = new VNextObjectReadCoordinator(
    { async getCurrentManifest() { return manifest(); } },
    { async resolve(locatorInput) { calls.push(locatorInput.fileId ?? ""); throw new Error("SHOULD_NOT_RESOLVE"); } },
    2,
    cache,
  );
  const secondResult = await second.read(request);
  assert.equal(secondResult.bytes.toString(), "abcdef");
  assert.deepEqual(calls, []);
});

test("unsatisfiable range and missing logical object fail closed", async () => {
  const { reader } = makeReader();
  await assert.rejects(reader.read({ ...request, range: { start: 99 } }), /OBJECT_RANGE_NOT_SATISFIABLE/);

  const missing = new VNextObjectReadCoordinator(
    { async getCurrentManifest() { return null; } },
    { async resolve() { throw new Error("SHOULD_NOT_RESOLVE"); } },
    1,
  );
  await assert.rejects(missing.read(request), /OBJECT_NOT_FOUND/);
});

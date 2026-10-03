import test from "node:test";
import assert from "node:assert/strict";
import {
  VNextObjectReadCoordinatorError,
} from "./vnext-object-read-coordinator";
import {
  VNextReplicaObjectReader,
  VNextReplicaReadError,
  VNextResilientObjectReader,
} from "./vnext-resilient-object-reader";

const objectId = "11111111-1111-4111-8111-111111111111";
const shaAbc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const shaDef = "cb8379ac2098aa165029e3938a51da0bcecfc008fd6795f401178647f96c5b34";
const shaAll = "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721";

function manifest() {
  return {
    schema: "tgs.object.manifest.v2" as const,
    objectId,
    version: 1,
    logicalBytes: 6,
    sha256: shaAll,
    encryption: { profile: "none" },
    layout: "chunked" as const,
    chunks: [
      {
        index: 1,
        bytes: 3,
        sha256: shaAbc,
        locator: { providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageId: 1, fileId: "primary-1" },
      },
      {
        index: 2,
        bytes: 3,
        sha256: shaDef,
        locator: { providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageId: 2, fileId: "primary-2" },
      },
    ],
  };
}

function replicaChunks(prefix: string, firstSha = shaAbc) {
  return [
    {
      index: 1,
      bytes: 3,
      sha256: firstSha,
      locator: { providerId: "hosted", botSlotId: "bot-b", chatId: "-1002", messageId: 11, fileId: `${prefix}-1` },
    },
    {
      index: 2,
      bytes: 3,
      sha256: shaDef,
      locator: { providerId: "hosted", botSlotId: "bot-b", chatId: "-1002", messageId: 12, fileId: `${prefix}-2` },
    },
  ];
}

test("replica reader verifies chunks and whole object before returning range", async () => {
  const downloaded: string[] = [];
  const reader = new VNextReplicaObjectReader(
    { async getCurrentManifest() { return manifest(); } },
    {
      async listHealthyCandidates() {
        return [{
          replicaId: "22222222-2222-4222-8222-222222222222",
          replicaIndex: 1,
          chunks: replicaChunks("replica"),
        }];
      },
    },
    {
      async resolve(locator) {
        const fileId = String(locator.fileId);
        return {
          async download() {
            downloaded.push(fileId);
            return Buffer.from(fileId.endsWith("-1") ? "abc" : "def");
          },
        };
      },
    },
    2,
  );
  const result = await reader.read({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    range: { start: 1, end: 4 },
  });
  assert.equal(result.bytes.toString(), "bcde");
  assert.deepEqual(result.range, { start: 1, end: 4, total: 6 });
  assert.deepEqual(downloaded.sort(), ["replica-1", "replica-2"]);
});

test("replica reader marks corrupted candidate degraded and uses next healthy candidate", async () => {
  const degraded: Array<{ replicaId: string; code: string }> = [];
  const reader = new VNextReplicaObjectReader(
    { async getCurrentManifest() { return manifest(); } },
    {
      async listHealthyCandidates() {
        return [
          {
            replicaId: "22222222-2222-4222-8222-222222222222",
            replicaIndex: 1,
            chunks: replicaChunks("bad", "0".repeat(64)),
          },
          {
            replicaId: "33333333-3333-4333-8333-333333333333",
            replicaIndex: 2,
            chunks: replicaChunks("good"),
          },
        ];
      },
    },
    {
      async resolve(locator) {
        const fileId = String(locator.fileId);
        return {
          async download() {
            return Buffer.from(fileId.endsWith("-1") ? "abc" : "def");
          },
        };
      },
    },
    2,
    {
      async markDegraded(replicaId, code) {
        degraded.push({ replicaId, code });
        return {
          replicaId,
          objectId,
          version: 1,
          replicaIndex: 1,
          state: "DEGRADED" as const,
          targetClass: "REPLICA",
          lastErrorCode: code,
          createdAt: "2026-10-03T00:00:00.000Z",
          updatedAt: "2026-10-03T00:00:00.000Z",
        };
      },
    },
  );
  const result = await reader.read({ tenantId: "tenant-a", namespaceId: "objects", objectId });
  assert.equal(result.bytes.toString(), "abcdef");
  assert.deepEqual(degraded, [{
    replicaId: "22222222-2222-4222-8222-222222222222",
    code: "OBJECT_REPLICA_CANONICAL_MISMATCH",
  }]);
});

test("caller range errors never degrade a physically healthy replica", async () => {
  const degraded: Array<{ replicaId: string; code: string }> = [];
  const reader = new VNextReplicaObjectReader(
    { async getCurrentManifest() { return manifest(); } },
    {
      async listHealthyCandidates() {
        return [{
          replicaId: "22222222-2222-4222-8222-222222222222",
          replicaIndex: 1,
          chunks: replicaChunks("good"),
        }];
      },
    },
    {
      async resolve(locator) {
        const fileId = String(locator.fileId);
        return {
          async download() {
            return Buffer.from(fileId.endsWith("-1") ? "abc" : "def");
          },
        };
      },
    },
    1,
    {
      async markDegraded(replicaId, code) {
        degraded.push({ replicaId, code });
        throw new Error("MUST_NOT_RUN");
      },
    },
  );
  await assert.rejects(
    reader.read({
      tenantId: "tenant-a",
      namespaceId: "objects",
      objectId,
      range: { start: 99 },
    }),
    (error: unknown) => error instanceof VNextReplicaReadError
      && error.code === "OBJECT_RANGE_NOT_SATISFIABLE",
  );
  assert.deepEqual(degraded, []);
});

test("replica health persistence failure does not block fallback to another verified copy", async () => {
  const reader = new VNextReplicaObjectReader(
    { async getCurrentManifest() { return manifest(); } },
    {
      async listHealthyCandidates() {
        return [
          {
            replicaId: "22222222-2222-4222-8222-222222222222",
            replicaIndex: 1,
            chunks: replicaChunks("bad", "0".repeat(64)),
          },
          {
            replicaId: "33333333-3333-4333-8333-333333333333",
            replicaIndex: 2,
            chunks: replicaChunks("good"),
          },
        ];
      },
    },
    {
      async resolve(locator) {
        const fileId = String(locator.fileId);
        return {
          async download() {
            return Buffer.from(fileId.endsWith("-1") ? "abc" : "def");
          },
        };
      },
    },
    1,
    {
      async markDegraded() {
        throw new Error("CONTROL_STORE_TEMPORARILY_UNAVAILABLE");
      },
    },
  );
  const result = await reader.read({ tenantId: "tenant-a", namespaceId: "objects", objectId });
  assert.equal(result.bytes.toString(), "abcdef");
});

test("replica reader fails closed when no verified replica can be read", async () => {
  const reader = new VNextReplicaObjectReader(
    { async getCurrentManifest() { return manifest(); } },
    { async listHealthyCandidates() { return []; } },
    { async resolve() { throw new Error("NOT_USED"); } },
    1,
  );
  await assert.rejects(
    reader.read({ tenantId: "tenant-a", namespaceId: "objects", objectId }),
    (error: unknown) => error instanceof VNextReplicaReadError
      && error.code === "OBJECT_REPLICA_UNAVAILABLE",
  );
});

test("resilient reader falls back only for physical primary failures", async () => {
  let replicaCalls = 0;
  const resilient = new VNextResilientObjectReader(
    { async read() { throw new Error("TELEGRAM_UNAVAILABLE"); } },
    {
      async read() {
        replicaCalls++;
        return {
          objectId,
          version: 1,
          logicalBytes: 3,
          sha256: shaAbc,
          bytes: Buffer.from("abc"),
        };
      },
    },
  );
  const result = await resilient.read({ tenantId: "tenant-a", namespaceId: "objects", objectId });
  assert.equal(result.bytes.toString(), "abc");
  assert.equal(replicaCalls, 1);

  const logical = new VNextResilientObjectReader(
    {
      async read() {
        throw new VNextObjectReadCoordinatorError("OBJECT_NOT_FOUND");
      },
    },
    {
      async read() {
        replicaCalls++;
        throw new Error("MUST_NOT_RUN");
      },
    },
  );
  await assert.rejects(
    logical.read({ tenantId: "tenant-a", namespaceId: "objects", objectId }),
    (error: unknown) => error instanceof VNextObjectReadCoordinatorError
      && error.code === "OBJECT_NOT_FOUND",
  );
  assert.equal(replicaCalls, 1);
});

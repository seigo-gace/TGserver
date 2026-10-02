import test from "node:test";
import assert from "node:assert/strict";
import { V1ObjectRuntime } from "../api/v1-objects";
import { VNextNativeObjectRuntime } from "./vnext-native-object-runtime";

const objectId = "11111111-1111-4111-8111-111111111111";

function fixture(bindingCreated = true) {
  const seen: Record<string, unknown> = {};
  const objects = {
    async registerObject(input: { tenantId: string; namespaceId: string; objectKey: string }) {
      seen.register = input;
      return {
        objectId,
        tenantId: input.tenantId,
        namespaceId: input.namespaceId,
        objectKey: input.objectKey,
        state: "STAGING" as const,
        currentVersion: 0,
      };
    },
  };
  const routeKeys = {
    async resolve(input: { tenantId: string; namespaceId: string; objectId: string; objectKey: string }) {
      seen.route = input;
      return "object-bucket-a";
    },
  };
  const routeBindings = {
    async bindWithStatus(input: { objectId: string; tenantId: string; namespaceId: string; routeKey: string }) {
      seen.binding = input;
      return { created: bindingCreated, binding: input };
    },
  };
  const writer = {
    async write(input: {
      tenantId: string; namespaceId: string; objectId: string; bytes: Buffer;
      contentType?: string; idempotencyKey: string; priority?: number;
    }) {
      seen.write = input;
      return {
        status: "committed" as const,
        objectId: input.objectId,
        version: 1,
        logicalBytes: input.bytes.length,
        sha256: "a".repeat(64),
        duplicate: false,
      };
    },
  };
  const reader = {
    async read(input: {
      tenantId: string; namespaceId: string; objectId: string;
      range?: { start: number; end?: number } | { suffixBytes: number };
    }) {
      seen.read = input;
      return {
        objectId: input.objectId,
        version: 1,
        logicalBytes: 3,
        sha256: "a".repeat(64),
        bytes: Buffer.from("abc"),
      };
    },
  };
  const deleter = {
    async remove(input: { tenantId: string; namespaceId: string; objectId: string; idempotencyKey: string }) {
      seen.remove = input;
      return { status: "deleted" as const, objectId: input.objectId, duplicate: false };
    },
  };
  const runtime = new VNextNativeObjectRuntime(
    objects,
    routeKeys,
    routeBindings,
    writer,
    reader,
    deleter,
  );
  return { runtime, seen };
}

test("registration completes one logical Object→Route binding without physical Telegram identity", async () => {
  const { runtime, seen } = fixture(true);
  const result = await runtime.register({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "folder/a.bin",
    idempotencyKey: "register-1",
  });
  assert.deepEqual(result, {
    objectId,
    state: "STAGING",
    currentVersion: 0,
    duplicate: false,
  });
  assert.deepEqual(seen.route, {
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    objectKey: "folder/a.bin",
  });
  assert.deepEqual(seen.binding, {
    objectId,
    tenantId: "tenant-a",
    namespaceId: "objects",
    routeKey: "object-bucket-a",
  });
  assert.equal(JSON.stringify(seen.binding).includes("chat"), false);
  assert.equal(JSON.stringify(seen.binding).includes("topic"), false);
  assert.equal(JSON.stringify(seen.binding).includes("bot"), false);
});

test("durable binding replay is reported as duplicate", async () => {
  const { runtime } = fixture(false);
  const result = await runtime.register({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "folder/a.bin",
    idempotencyKey: "register-1",
  });
  assert.equal(result.duplicate, true);
  assert.equal(result.objectId, objectId);
});

test("runtime structurally satisfies Native Object API and delegates write/read/delete", async () => {
  const { runtime, seen } = fixture();
  const apiRuntime: V1ObjectRuntime = runtime;
  const write = await apiRuntime.write({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    bytes: Buffer.from("abc"),
    contentType: "application/octet-stream",
    idempotencyKey: "write-1",
  });
  assert.equal(write.status, "committed");
  assert.equal((seen.write as { bytes: Buffer }).bytes.toString(), "abc");

  const read = await apiRuntime.read({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    range: { start: 1, end: 2 },
  });
  assert.equal(read.bytes.toString(), "abc");
  assert.deepEqual((seen.read as { range?: unknown }).range, { start: 1, end: 2 });

  const removed = await apiRuntime.remove({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    idempotencyKey: "delete-1",
  });
  assert.equal(removed.status, "deleted");
  assert.equal((seen.remove as { idempotencyKey: string }).idempotencyKey, "delete-1");
});

test("registration validates logical inputs before mutation", async () => {
  const { runtime, seen } = fixture();
  await assert.rejects(
    runtime.register({
      tenantId: "tenant-a",
      namespaceId: "objects",
      objectKey: "folder/a.bin",
      idempotencyKey: " ",
    }),
    /IDEMPOTENCY_KEY_REQUIRED/,
  );
  assert.equal(seen.register, undefined);
});

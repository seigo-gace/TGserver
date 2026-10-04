import test from "node:test";
import assert from "node:assert/strict";
import {
  GatedVNextRuntime,
  readVNextRuntimeGate,
  VNextRuntimeComponents,
  VNextRuntimeGateError,
} from "./vnext-runtime";

function components(calls: string[]): VNextRuntimeComponents {
  return {
    ingest: {
      async ingest() {
        calls.push("ingest");
        return {
          status: "retryable_failure",
          operationId: "op-1",
          hash: "hash-1",
          code: "TEST_ONLY",
        };
      },
    },
    objects: {
      async register(input) {
        calls.push("object.register");
        return {
          objectId: "11111111-1111-4111-8111-111111111111",
          state: "STAGING",
          currentVersion: 0,
          duplicate: input.idempotencyKey === "duplicate",
        };
      },
      async write(input) {
        calls.push("object.write");
        return {
          status: "committed",
          objectId: input.objectId,
          version: 1,
          logicalBytes: input.bytes.length,
          sha256: "a".repeat(64),
          duplicate: false,
        };
      },
      async read(input) {
        calls.push("object.read");
        return {
          objectId: input.objectId,
          version: 1,
          logicalBytes: 3,
          sha256: "a".repeat(64),
          bytes: Buffer.from("abc"),
        };
      },
      async remove(input) {
        calls.push("object.remove");
        return { status: "deleted", objectId: input.objectId, duplicate: false };
      },
    },
    reconciliation: {
      start() { calls.push("worker.start"); },
      stop() { calls.push("worker.stop"); },
    },
    async readiness() {
      calls.push("readiness");
      return { ready: true };
    },
  };
}

test("runtime gate is disabled by default", () => {
  assert.deepEqual(readVNextRuntimeGate({}), { enabled: false, profile: "disabled" });
  assert.deepEqual(
    readVNextRuntimeGate({ TGS_VNEXT_RUNTIME_ENABLED: "0" }),
    { enabled: false, profile: "disabled" },
  );
});

test("enabled runtime requires isolated profile and rejects ambiguous values", () => {
  assert.throws(
    () => readVNextRuntimeGate({ TGS_VNEXT_RUNTIME_ENABLED: "yes" }),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_ENABLED_INVALID",
  );
  assert.throws(
    () => readVNextRuntimeGate({ TGS_VNEXT_RUNTIME_ENABLED: "1" }),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_PROFILE_NOT_SUPPORTED",
  );
  assert.deepEqual(
    readVNextRuntimeGate({
      TGS_VNEXT_RUNTIME_ENABLED: "1",
      TGS_VNEXT_RUNTIME_PROFILE: "isolated",
    }),
    { enabled: true, profile: "isolated" },
  );
});

test("disabled runtime never constructs components or starts side effects", async () => {
  let factoryCalls = 0;
  const runtime = new GatedVNextRuntime(
    { enabled: false, profile: "disabled" },
    () => {
      factoryCalls++;
      return components([]);
    },
  );
  runtime.start();
  assert.equal(factoryCalls, 0);
  assert.equal(runtime.isStarted(), false);
  assert.deepEqual(await runtime.readiness(), { status: "disabled" });
  await assert.rejects(
    () => runtime.ingest({} as never),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_DISABLED",
  );
  await assert.rejects(
    () => runtime.readObject({} as never),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_DISABLED",
  );
  assert.equal(factoryCalls, 0);
});

test("enabled runtime constructs lazily, starts worker once, and stops cleanly", async () => {
  const calls: string[] = [];
  let factoryCalls = 0;
  const runtime = new GatedVNextRuntime(
    { enabled: true, profile: "isolated" },
    () => {
      factoryCalls++;
      return components(calls);
    },
  );

  assert.deepEqual(await runtime.readiness(), { status: "stopped" });
  runtime.start();
  runtime.start();
  assert.equal(factoryCalls, 1);
  assert.deepEqual(calls, ["worker.start"]);
  assert.deepEqual(await runtime.readiness(), { status: "ready" });

  const result = await runtime.ingest({} as never);
  assert.equal(result.status, "retryable_failure");
  assert.deepEqual(calls, ["worker.start", "readiness", "ingest"]);

  runtime.stop();
  runtime.stop();
  assert.equal(runtime.isStarted(), false);
  assert.deepEqual(calls, ["worker.start", "readiness", "ingest", "worker.stop"]);
});

test("enabled runtime exposes Native Object operations only after explicit start", async () => {
  const calls: string[] = [];
  const runtime = new GatedVNextRuntime(
    { enabled: true, profile: "isolated" },
    () => components(calls),
  );
  await assert.rejects(
    () => runtime.registerObject({} as never),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_NOT_STARTED",
  );

  runtime.start();
  const registered = await runtime.registerObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "a.bin",
    idempotencyKey: "register-1",
  });
  assert.equal(registered.state, "STAGING");
  const written = await runtime.writeObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId: registered.objectId,
    bytes: Buffer.from("abc"),
    idempotencyKey: "write-1",
  });
  assert.equal(written.status, "committed");
  const read = await runtime.readObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId: registered.objectId,
  });
  assert.equal(read.bytes.toString(), "abc");
  const removed = await runtime.removeObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId: registered.objectId,
    idempotencyKey: "delete-1",
  });
  assert.equal(removed.status, "deleted");
  assert.deepEqual(calls, [
    "worker.start",
    "object.register",
    "object.write",
    "object.read",
    "object.remove",
  ]);
});

test("enabled runtime rejects ingest until explicitly started", async () => {
  const runtime = new GatedVNextRuntime(
    { enabled: true, profile: "isolated" },
    () => components([]),
  );
  await assert.rejects(
    () => runtime.ingest({} as never),
    (error: unknown) => error instanceof VNextRuntimeGateError
      && error.code === "VNEXT_RUNTIME_NOT_STARTED",
  );
});

test("readiness exposes dependency failure without starting hidden fallback", async () => {
  const calls: string[] = [];
  const runtime = new GatedVNextRuntime(
    { enabled: true, profile: "isolated" },
    () => ({
      ...components(calls),
      async readiness() {
        calls.push("readiness");
        return { ready: false, code: "POSTGRES_NOT_READY" };
      },
    }),
  );
  runtime.start();
  assert.deepEqual(
    await runtime.readiness(),
    { status: "not_ready", code: "POSTGRES_NOT_READY" },
  );
});

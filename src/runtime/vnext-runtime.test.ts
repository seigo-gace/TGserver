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

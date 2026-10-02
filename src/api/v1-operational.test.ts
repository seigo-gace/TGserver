import test from "node:test";
import assert from "node:assert/strict";
import {
  V1CapabilitySnapshot,
  V1OperationalApi,
} from "./v1-operational";

const capabilities: V1CapabilitySnapshot = {
  schemaVersion: 1,
  nativeApi: { events: true, objects: true, search: true, control: true },
  providers: { hostedBotApi: true, localBotApi: false },
  storage: { replica: true, l1Cache: true, l2Cache: false, s3: false, webdav: false },
};

test("live and health do not claim dependency readiness", () => {
  const api = new V1OperationalApi(
    { async readiness() { return { status: "not_ready", code: "POSTGRES_NOT_READY" } as const; } },
    { snapshot: () => capabilities },
  );
  assert.deepEqual(api.live(), { statusCode: 200, body: { status: "live" } });
  assert.deepEqual(api.health(), { statusCode: 200, body: { status: "ok" } });
});

test("ready maps runtime dependency state without exposing internals", async () => {
  const api = new V1OperationalApi(
    { async readiness() { return { status: "not_ready", code: "POSTGRES_NOT_READY" } as const; } },
    { snapshot: () => capabilities },
  );
  assert.deepEqual(await api.ready(), {
    statusCode: 503,
    body: { status: "not_ready", code: "POSTGRES_NOT_READY" },
  });
});

test("disabled and stopped runtime are distinct readiness failures", async () => {
  const disabled = new V1OperationalApi(
    { async readiness() { return { status: "disabled" } as const; } },
    { snapshot: () => capabilities },
  );
  const stopped = new V1OperationalApi(
    { async readiness() { return { status: "stopped" } as const; } },
    { snapshot: () => capabilities },
  );
  assert.equal((await disabled.ready()).body.code, "VNEXT_RUNTIME_DISABLED");
  assert.equal((await stopped.ready()).body.code, "VNEXT_RUNTIME_NOT_STARTED");
});

test("capabilities expose only fixed logical feature facts", async () => {
  const api = new V1OperationalApi(
    { async readiness() { return { status: "ready" } as const; } },
    { snapshot: () => capabilities },
  );
  const result = await api.capabilitySnapshot();
  assert.deepEqual(result, {
    statusCode: 200,
    body: {
      schema_version: 1,
      native_api: capabilities.nativeApi,
      providers: capabilities.providers,
      storage: capabilities.storage,
    },
  });
  const encoded = JSON.stringify(result.body);
  assert.equal(encoded.includes("chat_id"), false);
  assert.equal(encoded.includes("bot_slot_id"), false);
  assert.equal(encoded.includes("credential"), false);
});

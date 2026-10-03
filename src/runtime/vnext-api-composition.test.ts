import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiCredentialPrincipal,
} from "../providers/api-credential-service";
import { GatedVNextRuntime, VNextRuntimeComponents } from "./vnext-runtime";
import { composeVNextApiBundle } from "./vnext-api-composition";

function components(): VNextRuntimeComponents {
  return {
    ingest: {
      async ingest() {
        return {
          status: "retryable_failure",
          operationId: "op-1",
          hash: "hash-1",
          code: "TEST_ONLY",
        };
      },
    },
    objects: {
      async register() {
        return {
          objectId: "11111111-1111-4111-8111-111111111111",
          state: "STAGING",
          currentVersion: 0,
          duplicate: false,
        };
      },
      async write(input) {
        return {
          status: "committed" as const,
          objectId: input.objectId,
          version: 1,
          logicalBytes: input.bytes.length,
          sha256: "a".repeat(64),
          duplicate: false,
        };
      },
      async read(input) {
        return {
          objectId: input.objectId,
          version: 1,
          logicalBytes: 0,
          sha256: "a".repeat(64),
          bytes: Buffer.alloc(0),
        };
      },
      async remove(input) {
        return { status: "deleted" as const, objectId: input.objectId, duplicate: false };
      },
    },
    reconciliation: { start() {}, stop() {} },
    async readiness() { return { ready: true }; },
  };
}

const principal: ApiCredentialPrincipal = {
  credentialId: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-a",
  namespaceId: "ns-a",
  scopes: ["event:write", "event:read", "object:write", "object:read"],
};

test("API composition uses one gated runtime and keeps bootstrap registration behind admin authorizer", async () => {
  const runtime = new GatedVNextRuntime(
    { enabled: false, profile: "disabled" },
    components,
  );
  const credentials = {
    async authenticate() { return principal; },
    async issue() { throw new Error("NOT_USED"); },
    async revoke() {},
  };
  let bootstrapCalls = 0;
  const bundle = composeVNextApiBundle({
    runtime,
    credentials,
    search: { async search() { return { hits: [], estimatedTotalHits: 0 }; } },
    controlAuthorizer: { async authorize() {} },
    adminAuthorizer: { async authorize() {} },
    bootstrapControl: {
      async register() {
        bootstrapCalls++;
        return { providers: [], botSlots: [], pools: [], groups: [] };
      },
    },
    tenantControl: {} as never,
    routeControl: {} as never,
    capabilities: {
      snapshot: () => ({
        schemaVersion: 1,
        nativeApi: { events: true, objects: true, search: true, control: true },
        providers: { hostedBotApi: true, localBotApi: false },
        storage: { replica: true, l1Cache: true, l2Cache: false, s3: false, webdav: false },
      }),
    },
    maxObjectBytes: 1024,
    maxSearchLimit: 100,
  });

  assert.equal(bundle.maxObjectBytes, 1024);
  assert.deepEqual(await bundle.operational.ready(), {
    statusCode: 503,
    body: { status: "not_ready", code: "VNEXT_RUNTIME_DISABLED" },
  });
  await assert.rejects(
    runtime.register({
      tenantId: "tenant-a",
      namespaceId: "ns-a",
      objectKey: "a.bin",
      idempotencyKey: "register-1",
    }),
    /VNEXT_RUNTIME_DISABLED/,
  );

  const admin = await bundle.admin.registerBootstrap("Bearer admin", {
    providers: [],
    bot_slots: [],
    pools: [],
    groups: [],
  });
  assert.equal(admin.statusCode, 201);
  assert.equal(admin.body.activation_performed, false);
  assert.equal(bootstrapCalls, 1);
});

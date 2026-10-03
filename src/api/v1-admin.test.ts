import test from "node:test";
import assert from "node:assert/strict";
import {
  V1AdminApi,
  V1AdminAuthorizationError,
} from "./v1-admin";
import { ProviderDeliveryError } from "../providers/provider-errors";

const now = "2026-10-03T00:00:00.000Z";

function body() {
  return {
    providers: [{ provider_id: "hosted-vnext", mode: "HOSTED_BOT_API" }],
    bot_slots: [{
      bot_slot_id: "bot-a",
      provider_id: "hosted-vnext",
      credential_ref: "tg-vnext-bot-a",
    }],
    pools: [{ pool_key: "object-primary", storage_class: "OBJECT" }],
    groups: [{
      group_key: "TGS-VN-OBJECT-01",
      pool_key: "object-primary",
      provider_id: "hosted-vnext",
      bootstrap_bot_slot_id: "bot-a",
      telegram_chat_id: "-1003909135302",
      shard_key: "object-01",
    }],
  };
}

function bootstrapControl() {
  return {
    async register() {
      return { providers: [], botSlots: [], pools: [], groups: [] };
    },
  };
}

test("admin bootstrap endpoint is authorization-gated and registration-only", async () => {
  const authorizations: unknown[] = [];
  const plans: unknown[] = [];
  const api = new V1AdminApi(
    {
      async authorize(input) { authorizations.push(input); },
    },
    {
      async register(plan) {
        plans.push(plan);
        return {
          providers: [{
            providerId: "hosted-vnext",
            mode: "HOSTED_BOT_API",
            state: "VERIFYING",
            capabilities: { schemaVersion: 1 },
            capabilityRevision: 0,
            createdAt: now,
            updatedAt: now,
          }],
          botSlots: [{
            botSlotId: "bot-a",
            providerId: "hosted-vnext",
            credentialRef: "tg-vnext-bot-a",
            state: "VERIFYING",
            createdAt: now,
            updatedAt: now,
          }],
          pools: [{
            poolId: "11111111-1111-4111-8111-111111111111",
            poolKey: "object-primary",
            storageClass: "OBJECT",
            state: "VERIFYING",
            createdAt: now,
            updatedAt: now,
          }],
          groups: [{
            groupId: "22222222-2222-4222-8222-222222222222",
            groupKey: "TGS-VN-OBJECT-01",
            poolId: "11111111-1111-4111-8111-111111111111",
            providerId: "hosted-vnext",
            botSlotId: "bot-a",
            telegramChatId: "-1003909135302",
            shardKey: "object-01",
            state: "VERIFYING",
            createdAt: now,
            updatedAt: now,
          }],
        };
      },
    },
  );

  const result = await api.registerBootstrap("Bearer admin", body());
  assert.equal(result.statusCode, 201);
  assert.equal(result.body.status, "registered_verifying");
  assert.equal(result.body.activation_performed, false);
  assert.deepEqual(authorizations, [{ authorization: "Bearer admin", action: "bootstrap:register" }]);
  assert.equal(plans.length, 1);
  assert.equal(JSON.stringify(result.body).includes("tg-vnext-bot-a"), false);
});

test("admin bootstrap rejects caller shape errors before mutation", async () => {
  let registerCalls = 0;
  const api = new V1AdminApi(
    { async authorize() {} },
    { async register() { registerCalls++; throw new Error("MUST_NOT_RUN"); } },
  );
  const result = await api.registerBootstrap("Bearer admin", { providers: [] });
  assert.equal(result.statusCode, 422);
  assert.equal(registerCalls, 0);
});

test("admin authorization failure returns forbidden without bootstrap mutation", async () => {
  let registerCalls = 0;
  const api = new V1AdminApi(
    {
      async authorize() { throw new V1AdminAuthorizationError("ADMIN_FORBIDDEN"); },
    },
    { async register() { registerCalls++; throw new Error("MUST_NOT_RUN"); } },
  );
  const result = await api.registerBootstrap("Bearer denied", body());
  assert.deepEqual(result, {
    statusCode: 403,
    body: { status: "rejected", code: "ADMIN_FORBIDDEN" },
  });
  assert.equal(registerCalls, 0);
});

test("topic provisioning is a separate explicit admin mutation and returns activated logical generation", async () => {
  const authorizations: unknown[] = [];
  const calls: unknown[] = [];
  const api = new V1AdminApi(
    { async authorize(input) { authorizations.push(input); } },
    bootstrapControl(),
    {
      async provision(input) {
        calls.push(input);
        return {
          routeId: input.routeId,
          poolId: "pool-r",
          poolKey: "replica-pool",
          storageClass: "REPLICA_RECOVERY",
          groupId: input.groupId,
          shardKey: "r-01",
          providerId: "hosted",
          botSlotId: "bot-b",
          chatId: "-1002",
          messageThreadId: 42,
          generation: 1,
        };
      },
    },
  );
  const result = await api.provisionTopic("Bearer admin", {
    route_id: "route-r",
    group_id: "group-r",
    reservation_key: "replica-route-r-g1",
    topic_name: "replica-route-r",
  });
  assert.equal(result.statusCode, 201);
  assert.deepEqual(result.body, {
    status: "topic_generation_activated",
    route_id: "route-r",
    group_id: "group-r",
    generation: 1,
    message_thread_id: 42,
    activation_performed: true,
  });
  assert.deepEqual(authorizations, [{ authorization: "Bearer admin", action: "topic:provision" }]);
  assert.deepEqual(calls, [{
    routeId: "route-r",
    groupId: "group-r",
    reservationKey: "replica-route-r-g1",
    topicName: "replica-route-r",
    topicGenerationId: undefined,
  }]);
  assert.equal("chat_id" in result.body, false);
  assert.equal("provider_id" in result.body, false);
});

test("topic provisioning exposes uncertain provider outcome without blind success", async () => {
  const api = new V1AdminApi(
    { async authorize() {} },
    bootstrapControl(),
    { async provision() { throw new ProviderDeliveryError("TOPIC_CREATE_ACK_UNKNOWN", "AMBIGUOUS"); } },
  );
  assert.deepEqual(await api.provisionTopic("Bearer admin", {
    route_id: "route-r",
    group_id: "group-r",
    reservation_key: "r1",
    topic_name: "replica-route-r",
  }), {
    statusCode: 409,
    body: { status: "uncertain", code: "TOPIC_CREATE_ACK_UNKNOWN" },
  });
});

test("topic provisioning fails closed when runtime wiring is absent", async () => {
  const api = new V1AdminApi({ async authorize() {} }, bootstrapControl());
  const result = await api.provisionTopic("Bearer admin", {
    route_id: "route-r",
    group_id: "group-r",
    reservation_key: "r1",
    topic_name: "replica-route-r",
  });
  assert.equal(result.statusCode, 422);
  assert.equal(result.body.code, "TOPIC_PROVISION_CONTROL_UNAVAILABLE");
});

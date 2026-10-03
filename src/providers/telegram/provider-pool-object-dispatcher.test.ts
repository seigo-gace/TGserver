import test from "node:test";
import assert from "node:assert/strict";
import { VNextRoutingDestination } from "../../ingest/vnext-pipeline";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import { MeasuredBotSelectionStrategy } from "../../scheduler/bot-selection";
import { EligibleBotSlot } from "../provider-registry";
import { ProviderDeliveryError } from "../provider-errors";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { ProviderPoolObjectUploadDispatcher } from "./provider-pool-object-dispatcher";
import { DurableTelegramReplicaRepairTargetResolver } from "./durable-replica-repair-target-resolver";

const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: { schemaVersion: 1, maxUploadBytes: 100, maxDownloadBytes: 100 },
  capabilityRevision: 1,
};

const destination: VNextRoutingDestination = {
  routeId: "route-1",
  groupId: "group-1",
  generation: 1,
  chatId: "-1001",
  topicId: 77,
  topicName: "object-topic",
};

const transport: HostedTelegramObjectTransport = {
  upload: async () => ({ providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageId: 1 }),
  download: async () => Buffer.from("x"),
  delete: async () => undefined,
};

function dispatcher(capacity = 10) {
  const seenGroups: string[] = [];
  const instance = new ProviderPoolObjectUploadDispatcher({
    providers: {
      async listEligibleBotSlotsForGroup(groupId) {
        seenGroups.push(groupId);
        return [slot];
      },
    },
    pressure: {
      async snapshots() {
        return [{
          botSlotId: "bot-a",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 1,
          telegramLatencyP95Ms: 2,
          recent429Count: 0,
          inFlight: 0,
        }];
      },
    },
    botSelection: new MeasuredBotSelectionStrategy((snapshot) => snapshot.inFlight),
    admission: new HierarchicalAdmissionController(() => ({
      capacity,
      refillTokensPerSecond: 0.001,
    })),
    transportResolver: { async resolve(selected) { assert.equal(selected.botSlotId, "bot-a"); return transport; } },
    now: () => 1000,
  });
  return { instance, seenGroups };
}

test("object upload dispatcher selects only from exact resolved group and admits OBJECT_WRITE", async () => {
  const { instance, seenGroups } = dispatcher();
  const result = await instance.resolve(destination, { tenantId: "tenant-a" });
  assert.equal(result.slot.botSlotId, "bot-a");
  assert.equal(result.transport, transport);
  assert.deepEqual(seenGroups, ["group-1"]);
});

test("object upload dispatcher preserves scheduler backpressure retry hint", async () => {
  const { instance } = dispatcher(1);
  await instance.resolve(destination, { tenantId: "tenant-a" });
  await assert.rejects(
    instance.resolve(destination, { tenantId: "tenant-a" }),
    (error: unknown) => {
      assert.equal(error instanceof ProviderDeliveryError, true);
      const delivery = error as ProviderDeliveryError;
      assert.equal(delivery.code, "SCHEDULER_BACKPRESSURE");
      assert.equal(delivery.certainty, "NOT_COMMITTED");
      assert.equal(typeof delivery.retryAfterMs, "number");
      return true;
    },
  );
});

test("object upload dispatcher fails closed when pressure evidence is missing", async () => {
  const instance = new ProviderPoolObjectUploadDispatcher({
    providers: { async listEligibleBotSlotsForGroup() { return [slot]; } },
    pressure: { async snapshots() { return []; } },
    botSelection: new MeasuredBotSelectionStrategy(() => 0),
    admission: new HierarchicalAdmissionController(() => ({ capacity: 1, refillTokensPerSecond: 1 })),
    transportResolver: { async resolve() { return transport; } },
    now: () => 1000,
  });
  await assert.rejects(
    instance.resolve(destination, { tenantId: "tenant-a" }),
    (error: unknown) => {
      assert.equal(error instanceof ProviderDeliveryError, true);
      assert.equal((error as ProviderDeliveryError).code, "NO_MEASURED_HEALTHY_BOT_SLOT");
      return true;
    },
  );
});

test("object upload dispatcher can reuse the same measured path for REPLICA and enforces upload capability", async () => {
  const classes: string[] = [];
  const instance = new ProviderPoolObjectUploadDispatcher({
    providers: { async listEligibleBotSlotsForGroup() { return [slot]; } },
    pressure: {
      async snapshots() {
        return [{
          botSlotId: "bot-a",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 0,
          telegramLatencyP95Ms: 1,
          recent429Count: 0,
          inFlight: 0,
        }];
      },
    },
    botSelection: new MeasuredBotSelectionStrategy(() => 0),
    admission: new HierarchicalAdmissionController((_scope, request) => {
      classes.push(request.classKey);
      return { capacity: 10, refillTokensPerSecond: 1 };
    }),
    transportResolver: { async resolve() { return transport; } },
    now: () => 1000,
  });
  const result = await instance.resolve(destination, {
    tenantId: "tenant-a",
    operationClass: "REPLICA",
    requiredUploadBytes: 3,
  });
  assert.equal(result.slot.botSlotId, "bot-a");
  assert.deepEqual(new Set(classes), new Set(["REPLICA"]));

  await assert.rejects(
    instance.resolve(destination, {
      tenantId: "tenant-a",
      operationClass: "REPLICA",
      requiredUploadBytes: 101,
    }),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "NO_CAPABLE_OBJECT_UPLOAD_BOT_SLOT",
  );
});

test("durable Replica target resolver uses explicit route binding and existing dispatcher path", async () => {
  const seen: string[] = [];
  const resolver = new DurableTelegramReplicaRepairTargetResolver(
    {
      async resolveForReplica(input) {
        seen.push(`binding:${input.targetClass}`);
        return {
          tenantId: "tenant-a",
          namespaceId: "objects",
          primaryRouteKey: "primary",
          targetClass: "REPLICA",
          targetRouteKey: "replica",
        };
      },
    },
    {
      async resolve(scope) {
        seen.push(`route:${scope.routeKey}`);
        return { routeId: "route-r", groupId: "group-r", generation: 2, chatId: "-2002", topicId: 22, topicName: "replica#g2" };
      },
    },
    {
      async resolve(resolvedDestination, context) {
        seen.push(`dispatch:${resolvedDestination.groupId}:${context.operationClass}:${context.requiredUploadBytes}`);
        return { slot, transport };
      },
    },
    { async listEligibleBotSlotsForGroup() { return [slot]; } },
    { async resolve() { return transport; } },
    () => 1000,
  );

  const result = await resolver.select({
    replica: {
      replicaId: "22222222-2222-4222-8222-222222222222",
      objectId: "11111111-1111-4111-8111-111111111111",
      version: 1,
      replicaIndex: 1,
      targetClass: "REPLICA",
      repairGeneration: 0,
      updatedAt: "2026-10-03T00:00:00.000Z",
    },
    chunk: {
      index: 1,
      bytes: 3,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      locator: { providerId: "hosted", botSlotId: "bot-p", chatId: "-1001", messageThreadId: 11, messageId: 20, fileId: "primary-file" },
    },
  });
  assert.equal(result.groupId, "group-r");
  assert.equal(result.chatId, "-2002");
  assert.equal(result.messageThreadId, 22);
  assert.deepEqual(seen, ["binding:REPLICA", "route:replica", "dispatch:group-r:REPLICA:3"]);
});

test("durable Replica target retry is pinned to the original group/bot/topic snapshot", async () => {
  const resolver = new DurableTelegramReplicaRepairTargetResolver(
    {
      async resolveForReplica() {
        return {
          tenantId: "tenant-a",
          namespaceId: "objects",
          primaryRouteKey: "primary",
          targetClass: "REPLICA",
          targetRouteKey: "replica",
        };
      },
    },
    { async resolve() { return { routeId: "route-r", groupId: "group-r", generation: 2, chatId: "-2002", topicId: 22, topicName: "replica#g2" }; } },
    { async resolve() { throw new Error("MUST_NOT_RUN"); } },
    { async listEligibleBotSlotsForGroup() { return [slot]; } },
    { async resolve(selected) { assert.equal(selected.botSlotId, "bot-a"); return transport; } },
    () => 1000,
  );
  const replica = {
    replicaId: "22222222-2222-4222-8222-222222222222",
    objectId: "11111111-1111-4111-8111-111111111111",
    version: 1,
    replicaIndex: 1,
    targetClass: "REPLICA",
    repairGeneration: 0,
    updatedAt: "2026-10-03T00:00:00.000Z",
  };
  assert.equal(await resolver.resolve({
    replica,
    targetGroupId: "group-r",
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-2002",
    messageThreadId: 22,
    bytes: 3,
  }), transport);

  await assert.rejects(
    resolver.resolve({
      replica,
      targetGroupId: "group-old",
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: "-2002",
      messageThreadId: 22,
      bytes: 3,
    }),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "REPLICA_TARGET_SNAPSHOT_STALE",
  );
});

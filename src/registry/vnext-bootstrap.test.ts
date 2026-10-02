import test from "node:test";
import assert from "node:assert/strict";
import {
  BotSlotRecord,
  ProviderRecord,
} from "../providers/provider-registry";
import {
  GroupCatalogRecord,
  GroupPoolRecord,
} from "./postgres-group-catalog";
import {
  BootstrapGroupRegistrar,
  BootstrapProviderRegistrar,
  normalizeVNextBootstrapPlan,
  VNextBootstrapPlan,
  VNextBootstrapPlanError,
  VNextBootstrapRegistrar,
} from "./vnext-bootstrap";

function plan(): VNextBootstrapPlan {
  return {
    providers: [{ providerId: "hosted", mode: "HOSTED_BOT_API" }],
    botSlots: [{
      botSlotId: "bot-a",
      providerId: "hosted",
      credentialRef: "tg-vnext-bot-a",
    }],
    pools: [{ poolKey: "pool-a", storageClass: "object" }],
    groups: [{
      groupKey: "group-a",
      poolKey: "pool-a",
      providerId: "hosted",
      bootstrapBotSlotId: "bot-a",
      telegramChatId: "-1001",
      shardKey: "group-a",
    }],
  };
}

class FakeProviderRegistry implements BootstrapProviderRegistrar {
  constructor(private readonly calls: string[]) {}

  async registerProvider(input: { providerId: string; mode: "HOSTED_BOT_API" | "LOCAL_BOT_API" }) {
    this.calls.push(`provider:${input.providerId}:${input.mode}`);
    return { providerId: input.providerId, mode: input.mode } as ProviderRecord;
  }

  async registerBotSlot(input: { botSlotId: string; providerId: string; credentialRef: string }) {
    this.calls.push(`bot:${input.botSlotId}:${input.providerId}:${input.credentialRef}`);
    return {
      botSlotId: input.botSlotId,
      providerId: input.providerId,
      credentialRef: input.credentialRef,
    } as BotSlotRecord;
  }
}

class FakeGroupCatalog implements BootstrapGroupRegistrar {
  constructor(private readonly calls: string[]) {}

  async registerPool(input: { poolKey: string; storageClass: string; initialState?: string }) {
    this.calls.push(`pool:${input.poolKey}:${input.storageClass}:${input.initialState}`);
    return {
      poolId: "11111111-1111-4111-8111-111111111111",
      poolKey: input.poolKey,
      storageClass: input.storageClass,
      state: input.initialState,
    } as GroupPoolRecord;
  }

  async registerGroup(input: {
    groupKey: string;
    poolKey: string;
    providerId: string;
    botSlotId: string;
    telegramChatId: string;
    shardKey: string;
    initialState?: string;
  }) {
    this.calls.push([
      "group",
      input.groupKey,
      input.poolKey,
      input.providerId,
      input.botSlotId,
      input.telegramChatId,
      input.shardKey,
      input.initialState,
    ].join(":"));
    return {
      groupId: "22222222-2222-4222-8222-222222222222",
      groupKey: input.groupKey,
      providerId: input.providerId,
      botSlotId: input.botSlotId,
      telegramChatId: input.telegramChatId,
      shardKey: input.shardKey,
      state: input.initialState,
    } as GroupCatalogRecord;
  }
}

test("bootstrap registration is deterministic and never activates resources", async () => {
  const calls: string[] = [];
  const registrar = new VNextBootstrapRegistrar(
    new FakeProviderRegistry(calls),
    new FakeGroupCatalog(calls),
  );
  const result = await registrar.register(plan());

  assert.equal(result.providers.length, 1);
  assert.equal(result.botSlots.length, 1);
  assert.equal(result.pools.length, 1);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(calls, [
    "provider:hosted:HOSTED_BOT_API",
    "bot:bot-a:hosted:tg-vnext-bot-a",
    "pool:pool-a:object:VERIFYING",
    "group:group-a:pool-a:hosted:bot-a:-1001:group-a:VERIFYING",
  ]);
  assert.equal(calls.some((call) => call.includes("ACTIVE")), false);
});

test("plan validation rejects duplicate Telegram chat identity before mutation", async () => {
  const invalid = plan();
  invalid.groups = [
    invalid.groups[0],
    { ...invalid.groups[0], groupKey: "group-b" },
  ];
  const calls: string[] = [];
  const registrar = new VNextBootstrapRegistrar(
    new FakeProviderRegistry(calls),
    new FakeGroupCatalog(calls),
  );
  await assert.rejects(
    registrar.register(invalid),
    (error: unknown) => error instanceof VNextBootstrapPlanError
      && error.code === "BOOTSTRAP_GROUP_CHAT_ID_DUPLICATE",
  );
  assert.deepEqual(calls, []);
});

test("plan validation rejects a Group bootstrap Bot from another Provider", () => {
  const invalid = plan();
  invalid.providers = [
    ...invalid.providers,
    { providerId: "local", mode: "LOCAL_BOT_API" },
  ];
  invalid.groups = [{ ...invalid.groups[0], providerId: "local" }];
  assert.throws(
    () => normalizeVNextBootstrapPlan(invalid),
    (error: unknown) => error instanceof VNextBootstrapPlanError
      && error.code === "BOOTSTRAP_GROUP_BOT_PROVIDER_MISMATCH",
  );
});

test("plan validation accepts logical credential refs and rejects secret-shaped refs", () => {
  assert.equal(normalizeVNextBootstrapPlan(plan()).botSlots[0].credentialRef, "tg-vnext-bot-a");
  const invalid = plan();
  invalid.botSlots = [{
    ...invalid.botSlots[0],
    credentialRef: "123456789:secret-token-value",
  }];
  assert.throws(
    () => normalizeVNextBootstrapPlan(invalid),
    (error: unknown) => error instanceof VNextBootstrapPlanError
      && error.code === "BOOTSTRAP_CREDENTIAL_REF_INVALID",
  );
});

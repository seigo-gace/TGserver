import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  normalizeProviderCapabilities,
  ProviderRegistryConflictError,
} from "./provider-registry";
import { PostgresProviderBotRegistry } from "./postgres-provider-registry";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];

  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const next = this.responses.shift();
    if (!next) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: next as T[], rowCount: next.length };
  }
}

const CREATED = "2026-10-02T10:00:00.000Z";

function providerRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider_id: "hosted-a",
    mode: "HOSTED_BOT_API",
    state: "VERIFYING",
    capabilities: { schemaVersion: 1 },
    capability_revision: "0",
    last_verified_at: null,
    created_at: CREATED,
    updated_at: CREATED,
    ...overrides,
  };
}

function botRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bot_slot_id: "bot-a",
    provider_id: "hosted-a",
    credential_ref: "vault:tgs/vnext/bot-a",
    state: "VERIFYING",
    cooldown_until: null,
    last_healthy_at: null,
    last_error_code: null,
    created_at: CREATED,
    updated_at: CREATED,
    ...overrides,
  };
}

test("capability normalization rejects unknown fields and invalid limits", () => {
  assert.throws(
    () => normalizeProviderCapabilities({ schemaVersion: 1, inventedLimit: 5 }),
    /PROVIDER_CAPABILITY_FIELD_UNKNOWN/,
  );
  assert.throws(
    () => normalizeProviderCapabilities({ schemaVersion: 1, maxUploadBytes: 0 }),
    /PROVIDER_MAX_UPLOAD_BYTES_INVALID/,
  );
});

test("registerProvider creates VERIFYING provider without credential material", async () => {
  const sql = new ScriptedSql([[providerRow()]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const provider = await registry.registerProvider({ providerId: "hosted-a", mode: "HOSTED_BOT_API" });
  assert.equal(provider.state, "VERIFYING");
  assert.equal(provider.capabilityRevision, 0);
  assert.match(sql.calls[0].text, /INSERT INTO tgs_providers/);
  assert.deepEqual(sql.calls[0].params, ["hosted-a", "HOSTED_BOT_API"]);
});

test("provider registration is idempotent only for the same mode", async () => {
  const sql = new ScriptedSql([[], [providerRow()]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const provider = await registry.registerProvider({ providerId: "hosted-a", mode: "HOSTED_BOT_API" });
  assert.equal(provider.mode, "HOSTED_BOT_API");

  const mismatchSql = new ScriptedSql([[], [providerRow()]]);
  const mismatchRegistry = new PostgresProviderBotRegistry(mismatchSql);
  await assert.rejects(
    () => mismatchRegistry.registerProvider({ providerId: "hosted-a", mode: "LOCAL_BOT_API" }),
    (error: unknown) => error instanceof ProviderRegistryConflictError
      && error.code === "PROVIDER_MODE_MISMATCH",
  );
});

test("recordProviderVerification uses revision CAS and stores explicit capabilities", async () => {
  const sql = new ScriptedSql([[
    providerRow({
      capabilities: { schemaVersion: 1, supportsTopicManagement: true, maxUploadBytes: 123 },
      capability_revision: "1",
      last_verified_at: CREATED,
    }),
  ]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const provider = await registry.recordProviderVerification({
    providerId: "hosted-a",
    expectedRevision: 0,
    capabilities: { schemaVersion: 1, supportsTopicManagement: true, maxUploadBytes: 123 },
    verifiedAt: CREATED,
  });
  assert.equal(provider.capabilityRevision, 1);
  assert.equal(provider.capabilities.supportsTopicManagement, true);
  assert.match(sql.calls[0].text, /capability_revision = capability_revision \+ 1/);
  assert.match(sql.calls[0].text, /capability_revision = \$2/);
});

test("activateProvider fails closed when verification evidence is absent", async () => {
  const sql = new ScriptedSql([[], [providerRow()]]);
  const registry = new PostgresProviderBotRegistry(sql);
  await assert.rejects(
    () => registry.activateProvider("hosted-a"),
    (error: unknown) => error instanceof ProviderRegistryConflictError
      && error.code === "PROVIDER_NOT_VERIFIED_FOR_ACTIVATION",
  );
});

test("registerBotSlot stores only an opaque credential reference", async () => {
  const sql = new ScriptedSql([[botRow()]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const slot = await registry.registerBotSlot({
    botSlotId: "bot-a",
    providerId: "hosted-a",
    credentialRef: "vault:tgs/vnext/bot-a",
  });
  assert.equal(slot.credentialRef, "vault:tgs/vnext/bot-a");
  assert.equal(slot.state, "VERIFYING");
  assert.match(sql.calls[0].text, /credential_ref/);
});

test("assignBotSlotToGroup validates active group, bot and provider in SQL", async () => {
  const sql = new ScriptedSql([[
    { group_id: "11111111-1111-4111-8111-111111111111", bot_slot_id: "bot-a", state: "ACTIVE" },
  ]]);
  const registry = new PostgresProviderBotRegistry(sql);
  await registry.assignBotSlotToGroup({
    groupId: "11111111-1111-4111-8111-111111111111",
    botSlotId: "bot-a",
  });
  assert.match(sql.calls[0].text, /b\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /p\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /g\.state = 'ACTIVE'/);
});

test("eligible bot slots expose provider capability facts and credential references internally", async () => {
  const sql = new ScriptedSql([[
    {
      bot_slot_id: "bot-a",
      provider_id: "hosted-a",
      credential_ref: "vault:tgs/vnext/bot-a",
      provider_mode: "HOSTED_BOT_API",
      capabilities: JSON.stringify({ schemaVersion: 1, supportsTopicManagement: true }),
      capability_revision: "3",
    },
  ]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const slots = await registry.listEligibleBotSlotsForGroup(
    "11111111-1111-4111-8111-111111111111",
    "2026-10-02T10:10:00.000Z",
  );
  assert.equal(slots.length, 1);
  assert.equal(slots[0].botSlotId, "bot-a");
  assert.equal(slots[0].capabilities.supportsTopicManagement, true);
  assert.equal(slots[0].capabilityRevision, 3);
  assert.match(sql.calls[0].text, /cooldown_until IS NULL OR b\.cooldown_until <=/);
});

test("cooldown mutation records Telegram feedback without lifecycle mutation", async () => {
  const sql = new ScriptedSql([[
    botRow({
      state: "ACTIVE",
      cooldown_until: "2026-10-02T10:20:00.000Z",
      last_error_code: "TELEGRAM_429",
    }),
  ]]);
  const registry = new PostgresProviderBotRegistry(sql);
  const slot = await registry.recordBotCooldown({
    botSlotId: "bot-a",
    cooldownUntil: "2026-10-02T10:20:00.000Z",
    errorCode: "TELEGRAM_429",
  });
  assert.equal(slot.state, "ACTIVE");
  assert.equal(slot.lastErrorCode, "TELEGRAM_429");
  assert.equal(slot.cooldownUntil, "2026-10-02T10:20:00.000Z");
});

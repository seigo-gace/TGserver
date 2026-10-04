import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  BotSlotRecord,
  EligibleBotSlot,
  normalizeProviderCapabilities,
  ProviderBotRegistry,
  ProviderCapabilities,
  ProviderMode,
  ProviderRecord,
  ProviderRegistryConflictError,
  ProviderState,
} from "./provider-registry";

type Row = Record<string, unknown>;

const PROVIDER_MODES = new Set<ProviderMode>(["HOSTED_BOT_API", "LOCAL_BOT_API"]);
const PROVIDER_STATES = new Set<ProviderState>([
  "STANDBY",
  "VERIFYING",
  "ACTIVE",
  "DRAINING",
  "RETIRED",
  "QUARANTINED",
]);

const PROVIDER_COLUMNS = `
  provider_id,
  mode,
  state,
  capabilities,
  capability_revision,
  last_verified_at,
  created_at,
  updated_at
`;

const BOT_COLUMNS = `
  bot_slot_id,
  provider_id,
  credential_ref,
  state,
  cooldown_until,
  last_healthy_at,
  last_error_code,
  created_at,
  updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function nullableText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function isoDate(value: unknown, code: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(code);
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new Error(code);
    return parsed.toISOString();
  }
  throw new Error(code);
}

function optionalIsoDate(value: unknown, code: string): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return isoDate(value, code);
}

function parseMode(value: unknown): ProviderMode {
  const mode = text(value, "PROVIDER_MODE_INVALID") as ProviderMode;
  if (!PROVIDER_MODES.has(mode)) throw new Error("PROVIDER_MODE_INVALID");
  return mode;
}

function parseState(value: unknown): ProviderState {
  const state = text(value, "PROVIDER_STATE_INVALID") as ProviderState;
  if (!PROVIDER_STATES.has(state)) throw new Error("PROVIDER_STATE_INVALID");
  return state;
}

function parseCapabilities(value: unknown): ProviderCapabilities {
  if (typeof value === "string") {
    try {
      return normalizeProviderCapabilities(JSON.parse(value));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("PROVIDER_")) throw error;
      throw new Error("PROVIDER_CAPABILITIES_INVALID");
    }
  }
  return normalizeProviderCapabilities(value);
}

function providerFromRow(row: Row): ProviderRecord {
  return {
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    mode: parseMode(row.mode),
    state: parseState(row.state),
    capabilities: parseCapabilities(row.capabilities),
    capabilityRevision: nonNegativeInt(row.capability_revision, "PROVIDER_CAPABILITY_REVISION_INVALID"),
    lastVerifiedAt: optionalIsoDate(row.last_verified_at, "PROVIDER_LAST_VERIFIED_AT_INVALID"),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function botFromRow(row: Row): BotSlotRecord {
  return {
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    credentialRef: text(row.credential_ref, "CREDENTIAL_REF_INVALID"),
    state: parseState(row.state),
    cooldownUntil: optionalIsoDate(row.cooldown_until, "BOT_COOLDOWN_UNTIL_INVALID"),
    lastHealthyAt: optionalIsoDate(row.last_healthy_at, "BOT_LAST_HEALTHY_AT_INVALID"),
    lastErrorCode: nullableText(row.last_error_code),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function isoInput(value: string, code: string): string {
  return isoDate(text(value, code), code);
}

export class PostgresProviderBotRegistry implements ProviderBotRegistry {
  constructor(private readonly sql: SqlExecutor) {}

  private async getProvider(providerId: string): Promise<ProviderRecord | null> {
    const id = text(providerId, "PROVIDER_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${PROVIDER_COLUMNS} FROM tgs_providers WHERE provider_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ? providerFromRow(result.rows[0]) : null;
  }

  private async getBotSlot(botSlotId: string): Promise<BotSlotRecord | null> {
    const id = text(botSlotId, "BOT_SLOT_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${BOT_COLUMNS} FROM tgs_bot_slots WHERE bot_slot_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ? botFromRow(result.rows[0]) : null;
  }

  async registerProvider(input: {
    providerId: string;
    mode: ProviderMode;
  }): Promise<ProviderRecord> {
    const providerId = text(input.providerId, "PROVIDER_ID_REQUIRED");
    if (!PROVIDER_MODES.has(input.mode)) throw new Error("PROVIDER_MODE_INVALID");
    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_providers (provider_id, mode, state)
      VALUES ($1, $2, 'VERIFYING')
      ON CONFLICT (provider_id) DO NOTHING
      RETURNING ${PROVIDER_COLUMNS}
      `,
      [providerId, input.mode],
    );
    if (inserted.rows[0]) return providerFromRow(inserted.rows[0]);

    const existing = await this.getProvider(providerId);
    if (!existing) throw new ProviderRegistryConflictError("PROVIDER_REGISTER_LOOKUP_FAILED");
    if (existing.mode !== input.mode) {
      throw new ProviderRegistryConflictError("PROVIDER_MODE_MISMATCH");
    }
    return existing;
  }

  async recordProviderVerification(input: {
    providerId: string;
    expectedRevision: number;
    capabilities: ProviderCapabilities;
    verifiedAt: string;
  }): Promise<ProviderRecord> {
    const providerId = text(input.providerId, "PROVIDER_ID_REQUIRED");
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw new Error("PROVIDER_CAPABILITY_REVISION_INVALID");
    }
    const capabilities = normalizeProviderCapabilities(input.capabilities);
    const verifiedAt = isoInput(input.verifiedAt, "PROVIDER_VERIFIED_AT_INVALID");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_providers
      SET
        capabilities = $3::jsonb,
        capability_revision = capability_revision + 1,
        last_verified_at = $4::timestamptz,
        updated_at = now()
      WHERE provider_id = $1
        AND capability_revision = $2
        AND state IN ('VERIFYING','STANDBY','ACTIVE')
      RETURNING ${PROVIDER_COLUMNS}
      `,
      [providerId, input.expectedRevision, JSON.stringify(capabilities), verifiedAt],
    );
    if (updated.rows[0]) return providerFromRow(updated.rows[0]);

    const existing = await this.getProvider(providerId);
    if (!existing) throw new ProviderRegistryConflictError("PROVIDER_NOT_FOUND");
    throw new ProviderRegistryConflictError("PROVIDER_VERIFICATION_CAS_CONFLICT");
  }

  async activateProvider(providerId: string): Promise<ProviderRecord> {
    const id = text(providerId, "PROVIDER_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_providers
      SET state = 'ACTIVE', updated_at = now()
      WHERE provider_id = $1
        AND state IN ('VERIFYING','STANDBY')
        AND last_verified_at IS NOT NULL
        AND capability_revision > 0
      RETURNING ${PROVIDER_COLUMNS}
      `,
      [id],
    );
    if (updated.rows[0]) return providerFromRow(updated.rows[0]);

    const existing = await this.getProvider(id);
    if (!existing) throw new ProviderRegistryConflictError("PROVIDER_NOT_FOUND");
    if (existing.state === "ACTIVE") return existing;
    throw new ProviderRegistryConflictError("PROVIDER_NOT_VERIFIED_FOR_ACTIVATION");
  }

  async registerBotSlot(input: {
    botSlotId: string;
    providerId: string;
    credentialRef: string;
  }): Promise<BotSlotRecord> {
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const providerId = text(input.providerId, "PROVIDER_ID_REQUIRED");
    const credentialRef = text(input.credentialRef, "CREDENTIAL_REF_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_bot_slots (bot_slot_id, provider_id, credential_ref, state)
      SELECT $1, p.provider_id, $3, 'VERIFYING'
      FROM tgs_providers p
      WHERE p.provider_id = $2 AND p.state <> 'RETIRED'
      ON CONFLICT (bot_slot_id) DO NOTHING
      RETURNING ${BOT_COLUMNS}
      `,
      [botSlotId, providerId, credentialRef],
    );
    if (inserted.rows[0]) return botFromRow(inserted.rows[0]);

    const existing = await this.getBotSlot(botSlotId);
    if (!existing) throw new ProviderRegistryConflictError("BOT_SLOT_REGISTER_TARGET_INVALID");
    if (existing.providerId !== providerId || existing.credentialRef !== credentialRef) {
      throw new ProviderRegistryConflictError("BOT_SLOT_REGISTRATION_MISMATCH");
    }
    return existing;
  }

  async activateBotSlot(botSlotId: string): Promise<BotSlotRecord> {
    const id = text(botSlotId, "BOT_SLOT_ID_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_bot_slots b
      SET state = 'ACTIVE', updated_at = now()
      FROM tgs_providers p
      WHERE b.bot_slot_id = $1
        AND b.provider_id = p.provider_id
        AND b.state IN ('VERIFYING','STANDBY')
        AND p.state = 'ACTIVE'
      RETURNING
        b.bot_slot_id,
        b.provider_id,
        b.credential_ref,
        b.state,
        b.cooldown_until,
        b.last_healthy_at,
        b.last_error_code,
        b.created_at,
        b.updated_at
      `,
      [id],
    );
    if (updated.rows[0]) return botFromRow(updated.rows[0]);

    const existing = await this.getBotSlot(id);
    if (!existing) throw new ProviderRegistryConflictError("BOT_SLOT_NOT_FOUND");
    if (existing.state === "ACTIVE") return existing;
    throw new ProviderRegistryConflictError("BOT_SLOT_PROVIDER_NOT_ACTIVE");
  }

  async assignBotSlotToGroup(input: {
    groupId: string;
    botSlotId: string;
  }): Promise<void> {
    const groupId = text(input.groupId, "GROUP_ID_REQUIRED");
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_group_bot_slots (group_id, bot_slot_id, state)
      SELECT g.group_id, b.bot_slot_id, 'ACTIVE'
      FROM tgs_groups g
      JOIN tgs_bot_slots b ON b.bot_slot_id = $2 AND b.state = 'ACTIVE'
      JOIN tgs_providers p ON p.provider_id = b.provider_id AND p.state = 'ACTIVE'
      WHERE g.group_id = $1 AND g.state = 'ACTIVE'
      ON CONFLICT (group_id, bot_slot_id) DO NOTHING
      RETURNING group_id, bot_slot_id, state
      `,
      [groupId, botSlotId],
    );
    if (inserted.rows[0]) return;

    const existing = await this.sql.query<Row>(
      `
      SELECT state
      FROM tgs_group_bot_slots
      WHERE group_id = $1 AND bot_slot_id = $2
      LIMIT 1
      `,
      [groupId, botSlotId],
    );
    if (existing.rows[0]?.state === "ACTIVE") return;
    throw new ProviderRegistryConflictError("GROUP_BOT_ASSIGNMENT_TARGET_INVALID");
  }

  async recordBotCooldown(input: {
    botSlotId: string;
    cooldownUntil: string;
    errorCode: string;
  }): Promise<BotSlotRecord> {
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const cooldownUntil = isoInput(input.cooldownUntil, "BOT_COOLDOWN_UNTIL_INVALID");
    const errorCode = text(input.errorCode, "BOT_ERROR_CODE_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_bot_slots
      SET cooldown_until = $2::timestamptz, last_error_code = $3, updated_at = now()
      WHERE bot_slot_id = $1 AND state = 'ACTIVE'
      RETURNING ${BOT_COLUMNS}
      `,
      [botSlotId, cooldownUntil, errorCode],
    );
    if (updated.rows[0]) return botFromRow(updated.rows[0]);
    throw new ProviderRegistryConflictError("BOT_SLOT_NOT_ACTIVE");
  }

  async clearBotCooldown(input: {
    botSlotId: string;
    healthyAt: string;
  }): Promise<BotSlotRecord> {
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const healthyAt = isoInput(input.healthyAt, "BOT_HEALTHY_AT_INVALID");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_bot_slots
      SET
        cooldown_until = NULL,
        last_healthy_at = $2::timestamptz,
        last_error_code = NULL,
        updated_at = now()
      WHERE bot_slot_id = $1 AND state = 'ACTIVE'
      RETURNING ${BOT_COLUMNS}
      `,
      [botSlotId, healthyAt],
    );
    if (updated.rows[0]) return botFromRow(updated.rows[0]);
    throw new ProviderRegistryConflictError("BOT_SLOT_NOT_ACTIVE");
  }

  async listEligibleBotSlotsForGroup(groupId: string, now: string): Promise<EligibleBotSlot[]> {
    const id = text(groupId, "GROUP_ID_REQUIRED");
    const at = isoInput(now, "BOT_POOL_NOW_INVALID");
    const result = await this.sql.query<Row>(
      `
      SELECT
        b.bot_slot_id,
        b.provider_id,
        b.credential_ref,
        p.mode AS provider_mode,
        p.capabilities,
        p.capability_revision
      FROM tgs_group_bot_slots a
      JOIN tgs_bot_slots b ON b.bot_slot_id = a.bot_slot_id
      JOIN tgs_providers p ON p.provider_id = b.provider_id
      JOIN tgs_groups g ON g.group_id = a.group_id
      WHERE a.group_id = $1
        AND a.state = 'ACTIVE'
        AND b.state = 'ACTIVE'
        AND p.state = 'ACTIVE'
        AND g.state = 'ACTIVE'
        AND (b.cooldown_until IS NULL OR b.cooldown_until <= $2::timestamptz)
      ORDER BY b.bot_slot_id ASC, b.provider_id ASC
      `,
      [id, at],
    );
    return result.rows.map((row) => ({
      botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
      providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
      providerMode: parseMode(row.provider_mode),
      credentialRef: text(row.credential_ref, "CREDENTIAL_REF_INVALID"),
      capabilities: parseCapabilities(row.capabilities),
      capabilityRevision: nonNegativeInt(
        row.capability_revision,
        "PROVIDER_CAPABILITY_REVISION_INVALID",
      ),
    }));
  }
}

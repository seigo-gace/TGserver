import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  EligibleBotSlot,
  normalizeProviderCapabilities,
  ProviderMode,
} from "./provider-registry";

export type LocatorBotSlotLookup = {
  providerId: string;
  botSlotId: string;
  now: string;
};

export interface LocatorBotSlotResolver {
  resolve(input: LocatorBotSlotLookup): Promise<EligibleBotSlot | null>;
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function mode(value: unknown): ProviderMode {
  const normalized = text(value, "PROVIDER_MODE_INVALID");
  if (normalized !== "HOSTED_BOT_API" && normalized !== "LOCAL_BOT_API") {
    throw new Error("PROVIDER_MODE_INVALID");
  }
  return normalized;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function iso(value: string, code: string): string {
  const parsed = new Date(text(value, code));
  if (Number.isNaN(parsed.getTime())) throw new Error(code);
  return parsed.toISOString();
}

function capabilities(value: unknown) {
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

/**
 * Resolves the exact Provider/Bot recorded in a durable Telegram locator.
 *
 * This is intentionally different from write-time pool selection: an existing
 * payload may still require its original Bot credential while that Bot/Provider
 * is draining. RETIRED/QUARANTINED/unverified resources and active cooldowns are
 * rejected. Group assignment is not re-selected because the physical locator is
 * already authoritative evidence for the stored payload.
 */
export class PostgresLocatorBotSlotResolver implements LocatorBotSlotResolver {
  constructor(private readonly sql: SqlExecutor) {}

  async resolve(input: LocatorBotSlotLookup): Promise<EligibleBotSlot | null> {
    const providerId = text(input.providerId, "PROVIDER_ID_REQUIRED");
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const at = iso(input.now, "LOCATOR_BOT_LOOKUP_NOW_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT
         b.bot_slot_id,
         b.provider_id,
         b.credential_ref,
         p.mode AS provider_mode,
         p.capabilities,
         p.capability_revision
       FROM tgs_bot_slots b
       JOIN tgs_providers p ON p.provider_id = b.provider_id
       WHERE b.bot_slot_id = $1
         AND b.provider_id = $2
         AND b.state IN ('ACTIVE','DRAINING')
         AND p.state IN ('ACTIVE','DRAINING')
         AND (b.cooldown_until IS NULL OR b.cooldown_until <= $3::timestamptz)
       LIMIT 1`,
      [botSlotId, providerId, at],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
      providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
      providerMode: mode(row.provider_mode),
      credentialRef: text(row.credential_ref, "CREDENTIAL_REF_INVALID"),
      capabilities: capabilities(row.capabilities),
      capabilityRevision: nonNegativeInt(
        row.capability_revision,
        "PROVIDER_CAPABILITY_REVISION_INVALID",
      ),
    };
  }
}

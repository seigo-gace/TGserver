import { TelegramLocator } from "../../control/operation-ledger";
import { ProviderDeliveryError } from "../provider-errors";
import { LocatorBotSlotResolver } from "../postgres-locator-bot-slot-resolver";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { TelegramObjectTransportResolver } from "./hosted-object-transport-resolver";

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new ProviderDeliveryError(code, "NOT_COMMITTED");
  return normalized;
}

/**
 * Resolves read/delete transport from the Provider/Bot identity already stored
 * in a durable Telegram locator. It never re-selects a different Bot or Group.
 */
export class ObjectLocatorTransportResolver {
  private readonly now: () => number;

  constructor(
    private readonly slots: LocatorBotSlotResolver,
    private readonly transports: TelegramObjectTransportResolver,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async resolve(locator: TelegramLocator): Promise<HostedTelegramObjectTransport> {
    const providerId = required(locator.providerId, "PROVIDER_ID_REQUIRED");
    const botSlotId = required(locator.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const nowMs = this.now();
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new ProviderDeliveryError("LOCATOR_TRANSPORT_CLOCK_INVALID", "NOT_COMMITTED");
    }
    const slot = await this.slots.resolve({
      providerId,
      botSlotId,
      now: new Date(nowMs).toISOString(),
    });
    if (!slot) {
      throw new ProviderDeliveryError("OBJECT_LOCATOR_BOT_UNAVAILABLE", "NOT_COMMITTED");
    }
    if (slot.providerId !== providerId || slot.botSlotId !== botSlotId) {
      throw new ProviderDeliveryError("OBJECT_LOCATOR_BOT_IDENTITY_MISMATCH", "NOT_COMMITTED");
    }
    try {
      return await this.transports.resolve(slot);
    } catch {
      throw new ProviderDeliveryError("OBJECT_LOCATOR_TRANSPORT_RESOLUTION_FAILED", "NOT_COMMITTED");
    }
  }
}

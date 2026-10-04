import {
  EventCommitContext,
  EventCommitter,
  VNextRoutingDestination,
} from "../../ingest/vnext-pipeline";
import { VNextEventEntry } from "../../ingest/vnext-event";
import {
  EligibleBotSlot,
  ProviderBotRegistry,
} from "../provider-registry";
import { ProviderDeliveryError } from "../provider-errors";
import { ProviderReceiptStore } from "../provider-receipt-store";
import {
  BotPressureSnapshot,
  BotSelectionError,
  MeasuredBotSelectionStrategy,
} from "../../scheduler/bot-selection";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import {
  commitSingleTelegramTextWithReceipt,
  TopicMessageSender,
} from "./hosted-event-committer";

export interface EventBotPressureSource {
  snapshots(
    slots: readonly EligibleBotSlot[],
    nowMs: number,
  ): Promise<readonly BotPressureSnapshot[]>;
}

export interface TelegramTextSenderResolver {
  resolve(slot: EligibleBotSlot): TopicMessageSender | Promise<TopicMessageSender>;
}

export type ProviderPoolTelegramEventCommitterOptions = {
  providers: Pick<ProviderBotRegistry, "listEligibleBotSlotsForGroup">;
  botSelection: MeasuredBotSelectionStrategy;
  pressure: EventBotPressureSource;
  admission: HierarchicalAdmissionController;
  senderResolver: TelegramTextSenderResolver;
  receipts: ProviderReceiptStore;
  maxTextLength: number;
  now?: () => number;
};

function providerPreflightError(error: unknown): ProviderDeliveryError {
  if (error instanceof ProviderDeliveryError) return error;
  if (error instanceof BotSelectionError) {
    return new ProviderDeliveryError(error.code, "NOT_COMMITTED");
  }
  return new ProviderDeliveryError("DISPATCH_PLANNING_FAILED", "NOT_COMMITTED");
}

/**
 * Runtime-independent Provider/Bot Pool event committer.
 *
 * The route has already resolved one durable group/topic generation. This layer
 * selects an eligible bot slot for that exact group from measured facts, applies
 * hierarchical admission, resolves the concrete sender through an injected
 * credential/provider boundary, then delegates to the durable receipt commit
 * primitive. No raw credential is stored or interpreted here.
 */
export class ProviderPoolTelegramEventCommitter implements EventCommitter {
  private readonly providers: Pick<ProviderBotRegistry, "listEligibleBotSlotsForGroup">;
  private readonly botSelection: MeasuredBotSelectionStrategy;
  private readonly pressure: EventBotPressureSource;
  private readonly admission: HierarchicalAdmissionController;
  private readonly senderResolver: TelegramTextSenderResolver;
  private readonly receipts: ProviderReceiptStore;
  private readonly maxTextLength: number;
  private readonly now: () => number;

  constructor(options: ProviderPoolTelegramEventCommitterOptions) {
    if (!Number.isSafeInteger(options.maxTextLength) || options.maxTextLength <= 0) {
      throw new Error("MAX_TEXT_LENGTH_INVALID");
    }
    this.providers = options.providers;
    this.botSelection = options.botSelection;
    this.pressure = options.pressure;
    this.admission = options.admission;
    this.senderResolver = options.senderResolver;
    this.receipts = options.receipts;
    this.maxTextLength = options.maxTextLength;
    this.now = options.now ?? Date.now;
  }

  async commit(
    entry: VNextEventEntry,
    destination: VNextRoutingDestination,
    context: EventCommitContext,
  ) {
    const nowMs = this.now();
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new ProviderDeliveryError("DISPATCH_CLOCK_INVALID", "NOT_COMMITTED");
    }

    let selected: EligibleBotSlot;
    try {
      const slots = await this.providers.listEligibleBotSlotsForGroup(
        destination.groupId,
        new Date(nowMs).toISOString(),
      );
      const snapshots = await this.pressure.snapshots(slots, nowMs);
      selected = this.botSelection.select(slots, snapshots, nowMs).selected;
    } catch (error) {
      throw providerPreflightError(error);
    }

    let sender: TopicMessageSender;
    try {
      sender = await this.senderResolver.resolve(selected);
      if (typeof sender !== "function") throw new Error("SENDER_INVALID");
    } catch {
      throw new ProviderDeliveryError("PROVIDER_SENDER_RESOLUTION_FAILED", "NOT_COMMITTED");
    }

    const admission = this.admission.tryAcquire({
      providerId: selected.providerId,
      botSlotId: selected.botSlotId,
      groupId: destination.groupId,
      classKey: context.operationClass,
      tenantId: context.tenantId,
      priority: context.priority,
    }, nowMs);
    if (!admission.admitted) {
      throw new ProviderDeliveryError(
        "SCHEDULER_BACKPRESSURE",
        "NOT_COMMITTED",
        "SCHEDULER_BACKPRESSURE",
        admission.retryAfterMs,
      );
    }

    return commitSingleTelegramTextWithReceipt({
      providerId: selected.providerId,
      botSlotId: selected.botSlotId,
      maxTextLength: this.maxTextLength,
      sender,
      receipts: this.receipts,
      entry,
      destination,
      context,
    });
  }
}

import { VNextRoutingDestination } from "../../ingest/vnext-pipeline";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import {
  BotPressureSnapshot,
  BotSelectionError,
  MeasuredBotSelectionStrategy,
} from "../../scheduler/bot-selection";
import { EligibleBotSlot, ProviderBotRegistry } from "../provider-registry";
import { ProviderDeliveryError } from "../provider-errors";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { TelegramObjectTransportResolver } from "./hosted-object-transport-resolver";

export interface ObjectBotPressureSource {
  snapshots(
    slots: readonly EligibleBotSlot[],
    nowMs: number,
  ): Promise<readonly BotPressureSnapshot[]>;
}

export type ObjectUploadDispatchContext = {
  tenantId: string;
  priority?: number;
};

export type ObjectUploadDispatch = {
  slot: EligibleBotSlot;
  transport: HostedTelegramObjectTransport;
};

export type ProviderPoolObjectUploadDispatcherOptions = {
  providers: Pick<ProviderBotRegistry, "listEligibleBotSlotsForGroup">;
  botSelection: MeasuredBotSelectionStrategy;
  pressure: ObjectBotPressureSource;
  admission: HierarchicalAdmissionController;
  transportResolver: TelegramObjectTransportResolver;
  now?: () => number;
};

function preflightError(error: unknown): ProviderDeliveryError {
  if (error instanceof ProviderDeliveryError) return error;
  if (error instanceof BotSelectionError) return new ProviderDeliveryError(error.code, "NOT_COMMITTED");
  return new ProviderDeliveryError("OBJECT_DISPATCH_PLANNING_FAILED", "NOT_COMMITTED");
}

/** Selects one measured eligible Bot for an already-resolved destination Group. */
export class ProviderPoolObjectUploadDispatcher {
  private readonly now: () => number;

  constructor(private readonly options: ProviderPoolObjectUploadDispatcherOptions) {
    this.now = options.now ?? Date.now;
  }

  async resolve(
    destination: VNextRoutingDestination,
    context: ObjectUploadDispatchContext,
  ): Promise<ObjectUploadDispatch> {
    const nowMs = this.now();
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new ProviderDeliveryError("DISPATCH_CLOCK_INVALID", "NOT_COMMITTED");
    }

    let selected: EligibleBotSlot;
    try {
      const slots = await this.options.providers.listEligibleBotSlotsForGroup(
        destination.groupId,
        new Date(nowMs).toISOString(),
      );
      const snapshots = await this.options.pressure.snapshots(slots, nowMs);
      selected = this.options.botSelection.select(slots, snapshots, nowMs).selected;
    } catch (error) {
      throw preflightError(error);
    }

    const admission = this.options.admission.tryAcquire({
      providerId: selected.providerId,
      botSlotId: selected.botSlotId,
      groupId: destination.groupId,
      classKey: "OBJECT_WRITE",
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

    try {
      const transport = await this.options.transportResolver.resolve(selected);
      return { slot: selected, transport };
    } catch {
      throw new ProviderDeliveryError("OBJECT_TRANSPORT_RESOLUTION_FAILED", "NOT_COMMITTED");
    }
  }
}

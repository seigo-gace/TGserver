import { VNextRoutingDestination } from "../../ingest/vnext-pipeline";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import {
  BotPressureSnapshot,
  BotSelectionError,
  MeasuredBotSelectionStrategy,
} from "../../scheduler/bot-selection";
import {
  normalizeSchedulerOperationClass,
  SchedulerOperationClass,
} from "../../scheduler/operation-class";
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
  operationClass?: SchedulerOperationClass;
  requiredUploadBytes?: number;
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

function requiredUploadBytes(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ProviderDeliveryError("OBJECT_DISPATCH_REQUIRED_UPLOAD_BYTES_INVALID", "NOT_COMMITTED");
  }
  return value;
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
    const operationClass = normalizeSchedulerOperationClass(
      context.operationClass ?? "OBJECT_WRITE",
    );
    const minimumUploadBytes = requiredUploadBytes(context.requiredUploadBytes);

    let selected: EligibleBotSlot;
    try {
      const slots = await this.options.providers.listEligibleBotSlotsForGroup(
        destination.groupId,
        new Date(nowMs).toISOString(),
      );
      const capableSlots = minimumUploadBytes === undefined
        ? slots
        : slots.filter((slot) => {
            const maxUploadBytes = slot.capabilities.maxUploadBytes;
            return maxUploadBytes !== undefined && maxUploadBytes >= minimumUploadBytes;
          });
      if (minimumUploadBytes !== undefined && capableSlots.length === 0) {
        throw new ProviderDeliveryError("NO_CAPABLE_OBJECT_UPLOAD_BOT_SLOT", "NOT_COMMITTED");
      }
      const snapshots = await this.options.pressure.snapshots(capableSlots, nowMs);
      selected = this.options.botSelection.select(capableSlots, snapshots, nowMs).selected;
    } catch (error) {
      throw preflightError(error);
    }

    const admission = this.options.admission.tryAcquire({
      providerId: selected.providerId,
      botSlotId: selected.botSlotId,
      groupId: destination.groupId,
      classKey: operationClass,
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

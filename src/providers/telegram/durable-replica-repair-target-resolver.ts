import { VNextRouteResolver, VNextRoutingDestination } from "../../ingest/vnext-pipeline";
import { ProviderBotRegistry } from "../provider-registry";
import { ProviderDeliveryError } from "../provider-errors";
import { TelegramObjectTransportResolver } from "./hosted-object-transport-resolver";
import { ProviderPoolObjectUploadDispatcher } from "./provider-pool-object-dispatcher";
import {
  TelegramReplicaRepairTargetResolver,
  TelegramReplicaRepairUploadTarget,
} from "./replica-repair-materializer";
import { ReplicaRepairCandidate } from "../../storage/postgres-object-replica-repair-queue";
import {
  PostgresReplicaTargetRouteBindingStore,
  ReplicaTargetRouteBinding,
} from "../../storage/postgres-replica-target-route-binding-store";
import { VNextManifestChunk } from "../../storage/vnext-object-manifest";

type TargetBindings = Pick<PostgresReplicaTargetRouteBindingStore, "resolveForReplica">;
type ObjectDispatcher = Pick<ProviderPoolObjectUploadDispatcher, "resolve">;
type BotRegistry = Pick<ProviderBotRegistry, "listEligibleBotSlotsForGroup">;

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new ProviderDeliveryError(code, "NOT_COMMITTED");
  return normalized;
}

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ProviderDeliveryError(code, "NOT_COMMITTED");
  }
  return value;
}

/**
 * Resolves Replica repair targets only through explicit durable target-route
 * policy and the normal route/provider/scheduler path. No concrete group/topic
 * names are derived from target_class.
 */
export class DurableTelegramReplicaRepairTargetResolver
implements TelegramReplicaRepairTargetResolver {
  private readonly now: () => number;

  constructor(
    private readonly bindings: TargetBindings,
    private readonly routes: VNextRouteResolver,
    private readonly dispatcher: ObjectDispatcher,
    private readonly providers: BotRegistry,
    private readonly transports: TelegramObjectTransportResolver,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  private async destination(replica: ReplicaRepairCandidate): Promise<{
    binding: ReplicaTargetRouteBinding;
    destination: VNextRoutingDestination;
  }> {
    let binding: ReplicaTargetRouteBinding | null;
    try {
      binding = await this.bindings.resolveForReplica({
        replicaId: replica.replicaId,
        targetClass: replica.targetClass,
      });
    } catch {
      throw new ProviderDeliveryError(
        "REPLICA_TARGET_BINDING_RESOLUTION_FAILED",
        "NOT_COMMITTED",
      );
    }
    if (!binding) {
      throw new ProviderDeliveryError(
        "REPLICA_TARGET_ROUTE_NOT_ACTIVE_OR_ISOLATED",
        "NOT_COMMITTED",
      );
    }

    try {
      const destination = await this.routes.resolve({
        tenantId: binding.tenantId,
        namespaceId: binding.namespaceId,
        routeKey: binding.targetRouteKey,
      });
      return { binding, destination };
    } catch (error) {
      if (error instanceof ProviderDeliveryError) throw error;
      throw new ProviderDeliveryError("REPLICA_TARGET_ROUTE_RESOLUTION_FAILED", "NOT_COMMITTED");
    }
  }

  async select(input: {
    replica: ReplicaRepairCandidate;
    chunk: VNextManifestChunk;
  }): Promise<TelegramReplicaRepairUploadTarget> {
    const resolved = await this.destination(input.replica);
    if (resolved.destination.chatId === input.chunk.locator.chatId) {
      throw new ProviderDeliveryError("REPLICA_TARGET_SAME_CHAT_AS_SOURCE", "NOT_COMMITTED");
    }
    const dispatch = await this.dispatcher.resolve(resolved.destination, {
      tenantId: resolved.binding.tenantId,
      operationClass: "REPLICA",
      requiredUploadBytes: input.chunk.bytes,
    });
    return {
      groupId: resolved.destination.groupId,
      providerId: dispatch.slot.providerId,
      botSlotId: dispatch.slot.botSlotId,
      chatId: resolved.destination.chatId,
      messageThreadId: resolved.destination.topicId,
      transport: dispatch.transport,
    };
  }

  async resolve(input: {
    replica: ReplicaRepairCandidate;
    targetGroupId: string;
    providerId: string;
    botSlotId: string;
    chatId: string;
    messageThreadId: number;
    bytes: number;
  }) {
    const targetGroupId = required(input.targetGroupId, "REPLICA_TARGET_GROUP_ID_REQUIRED");
    const providerId = required(input.providerId, "REPLICA_TARGET_PROVIDER_ID_REQUIRED");
    const botSlotId = required(input.botSlotId, "REPLICA_TARGET_BOT_SLOT_ID_REQUIRED");
    const chatId = required(input.chatId, "REPLICA_TARGET_CHAT_ID_REQUIRED");
    const threadId = positiveInt(input.messageThreadId, "REPLICA_TARGET_THREAD_ID_INVALID");
    const bytes = positiveInt(input.bytes, "REPLICA_TARGET_BYTES_INVALID");
    const resolved = await this.destination(input.replica);

    if (
      resolved.destination.groupId !== targetGroupId
      || resolved.destination.chatId !== chatId
      || resolved.destination.topicId !== threadId
    ) {
      throw new ProviderDeliveryError("REPLICA_TARGET_SNAPSHOT_STALE", "NOT_COMMITTED");
    }

    const nowMs = this.now();
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new ProviderDeliveryError("REPLICA_TARGET_CLOCK_INVALID", "NOT_COMMITTED");
    }
    let slots;
    try {
      slots = await this.providers.listEligibleBotSlotsForGroup(
        targetGroupId,
        new Date(nowMs).toISOString(),
      );
    } catch {
      throw new ProviderDeliveryError("REPLICA_TARGET_BOT_LOOKUP_FAILED", "NOT_COMMITTED");
    }
    const exact = slots.find(
      (slot) => slot.providerId === providerId && slot.botSlotId === botSlotId,
    );
    if (!exact) {
      throw new ProviderDeliveryError("REPLICA_TARGET_BOT_UNAVAILABLE", "NOT_COMMITTED");
    }
    const maxUploadBytes = exact.capabilities.maxUploadBytes;
    if (maxUploadBytes === undefined || maxUploadBytes < bytes) {
      throw new ProviderDeliveryError("REPLICA_TARGET_UPLOAD_CAPABILITY_INSUFFICIENT", "NOT_COMMITTED");
    }
    try {
      return await this.transports.resolve(exact);
    } catch {
      throw new ProviderDeliveryError("REPLICA_TARGET_TRANSPORT_RESOLUTION_FAILED", "NOT_COMMITTED");
    }
  }
}

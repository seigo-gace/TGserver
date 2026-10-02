import { ProviderDeliveryError } from "../providers/provider-errors";
import {
  ActiveRouteBinding,
  TopicGenerationReservation,
} from "./postgres-routing-registry";
import {
  TopicProvisionAttempt,
  TopicProvisioningJournal,
  TopicProvisionStartResult,
} from "./topic-provisioning-journal";

export type ForumTopicCreateInput = {
  providerId: string;
  botSlotId: string;
  chatId: string;
  topicName: string;
};

export interface ForumTopicCreator {
  createForumTopic(input: ForumTopicCreateInput): Promise<{ messageThreadId: number }>;
}

export interface TopicRoutingRegistry {
  reserveNextGeneration(input: {
    routeId: string;
    groupId: string;
    reservationKey: string;
    topicGenerationId?: string;
  }): Promise<TopicGenerationReservation>;
  activateReservedGeneration(input: {
    routeId: string;
    reservationKey: string;
    messageThreadId: number;
  }): Promise<ActiveRouteBinding>;
}

export class TopicProvisioningConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "TopicProvisioningConflictError";
  }
}

export type ProvisionTopicInput = {
  routeId: string;
  groupId: string;
  reservationKey: string;
  topicName: string;
  topicGenerationId?: string;
};

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function ambiguousProviderError(error: unknown): ProviderDeliveryError {
  if (error instanceof ProviderDeliveryError) return error;
  return new ProviderDeliveryError("TOPIC_CREATE_ACK_UNKNOWN", "AMBIGUOUS");
}

export class TopicProvisioner {
  constructor(
    private readonly registry: TopicRoutingRegistry,
    private readonly journal: TopicProvisioningJournal,
    private readonly creator: ForumTopicCreator,
  ) {}

  private async activate(
    reservation: TopicGenerationReservation,
    attempt: TopicProvisionAttempt,
  ): Promise<ActiveRouteBinding> {
    const threadId = attempt.messageThreadId;
    if (threadId === undefined) {
      throw new TopicProvisioningConflictError("TOPIC_CREATE_OUTCOME_UNKNOWN");
    }
    const binding = await this.registry.activateReservedGeneration({
      routeId: reservation.routeId,
      reservationKey: reservation.reservationKey,
      messageThreadId: threadId,
    });
    await this.journal.markActivated(attempt.attemptId);
    return binding;
  }

  private async claimCreate(
    start: TopicProvisionStartResult,
  ): Promise<TopicProvisionStartResult> {
    if (start.createAllowed) return start;
    if (start.attempt.messageThreadId !== undefined) return start;
    if (start.attempt.state !== "NOT_COMMITTED") {
      throw new TopicProvisioningConflictError("TOPIC_CREATE_OUTCOME_UNKNOWN");
    }
    const retry = await this.journal.retryNotCommitted(start.attempt.attemptId);
    if (!retry.createAllowed) {
      if (retry.attempt.messageThreadId !== undefined) return retry;
      throw new TopicProvisioningConflictError("TOPIC_CREATE_RETRY_ALREADY_CLAIMED");
    }
    return retry;
  }

  async provision(input: ProvisionTopicInput): Promise<ActiveRouteBinding> {
    const routeId = required(input.routeId, "ROUTE_ID_REQUIRED");
    const groupId = required(input.groupId, "GROUP_ID_REQUIRED");
    const reservationKey = required(input.reservationKey, "RESERVATION_KEY_REQUIRED");
    const topicName = required(input.topicName, "TOPIC_NAME_REQUIRED");

    const reservation = await this.registry.reserveNextGeneration({
      routeId,
      groupId,
      reservationKey,
      topicGenerationId: input.topicGenerationId,
    });
    if (reservation.groupId !== groupId) {
      throw new TopicProvisioningConflictError("TOPIC_RESERVATION_GROUP_MISMATCH");
    }

    let start = await this.journal.begin({
      topicGenerationId: reservation.topicGenerationId,
      routeId: reservation.routeId,
      groupId: reservation.groupId,
      reservationKey: reservation.reservationKey,
      topicName,
    });

    if (start.attempt.messageThreadId !== undefined) {
      return this.activate(reservation, start.attempt);
    }

    start = await this.claimCreate(start);
    if (start.attempt.messageThreadId !== undefined) {
      return this.activate(reservation, start.attempt);
    }

    let threadId: number;
    try {
      const receipt = await this.creator.createForumTopic({
        providerId: start.attempt.providerId,
        botSlotId: start.attempt.botSlotId,
        chatId: start.attempt.chatId,
        topicName: start.attempt.topicName,
      });
      threadId = positiveInt(receipt.messageThreadId, "MESSAGE_THREAD_ID_INVALID");
    } catch (error) {
      const classified = ambiguousProviderError(error);
      if (classified.certainty === "NOT_COMMITTED") {
        try {
          await this.journal.markNotCommitted(start.attempt.attemptId, classified.code);
        } catch {
          throw new ProviderDeliveryError(
            "TOPIC_NOT_COMMITTED_JOURNAL_PERSIST_FAILED",
            "AMBIGUOUS",
          );
        }
        throw classified;
      }
      try {
        await this.journal.markAmbiguous(start.attempt.attemptId, classified.code);
      } catch {
        // The durable REQUESTED row remains a fail-closed barrier. A later call
        // must reconcile instead of issuing another createForumTopic blindly.
      }
      throw classified;
    }

    let recorded: TopicProvisionAttempt;
    try {
      recorded = await this.journal.recordCreated(start.attempt.attemptId, threadId);
    } catch {
      try {
        await this.journal.markAmbiguous(
          start.attempt.attemptId,
          "TOPIC_CREATE_RECEIPT_PERSIST_FAILED",
          threadId,
        );
      } catch {
        // REQUESTED without a durable thread ID is intentionally left unsafe to
        // recreate. Reconciliation/operator evidence is required.
      }
      throw new TopicProvisioningConflictError("TOPIC_CREATE_RECEIPT_PERSIST_FAILED");
    }

    return this.activate(reservation, recorded);
  }
}

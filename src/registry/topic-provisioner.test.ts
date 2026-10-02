import test from "node:test";
import assert from "node:assert/strict";
import { ProviderDeliveryError } from "../providers/provider-errors";
import { ActiveRouteBinding, TopicGenerationReservation } from "./postgres-routing-registry";
import {
  BeginTopicProvisionInput,
  TopicProvisionAttempt,
  TopicProvisioningJournal,
  TopicProvisionStartResult,
} from "./topic-provisioning-journal";
import {
  ForumTopicCreator,
  TopicProvisioner,
  TopicProvisioningConflictError,
  TopicRoutingRegistry,
} from "./topic-provisioner";

const RESERVATION: TopicGenerationReservation = {
  topicGenerationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  routeId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  groupId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  generation: 2,
  reservationKey: "rotate-2",
  state: "PROVISIONING",
};

const BINDING: ActiveRouteBinding = {
  routeId: RESERVATION.routeId,
  poolId: "11111111-1111-4111-8111-111111111111",
  poolKey: "event-hot",
  storageClass: "EVENT",
  groupId: RESERVATION.groupId,
  shardKey: "shard-01",
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-100900",
  messageThreadId: 77,
  generation: 2,
};

function now(): string {
  return "2026-10-02T10:00:00.000Z";
}

class FakeRegistry implements TopicRoutingRegistry {
  readonly activationThreads: number[] = [];
  failActivationCount = 0;

  async reserveNextGeneration(): Promise<TopicGenerationReservation> {
    return { ...RESERVATION };
  }

  async activateReservedGeneration(input: {
    routeId: string;
    reservationKey: string;
    messageThreadId: number;
  }): Promise<ActiveRouteBinding> {
    this.activationThreads.push(input.messageThreadId);
    if (this.failActivationCount > 0) {
      this.failActivationCount--;
      throw new Error("DB_ACTIVATION_FAILED");
    }
    return { ...BINDING, messageThreadId: input.messageThreadId };
  }
}

class MemoryJournal implements TopicProvisioningJournal {
  attempt?: TopicProvisionAttempt;
  failRecordCreatedCount = 0;

  private base(input: BeginTopicProvisionInput): TopicProvisionAttempt {
    return {
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      topicGenerationId: input.topicGenerationId,
      routeId: input.routeId,
      groupId: input.groupId,
      reservationKey: input.reservationKey,
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: "-100900",
      topicName: input.topicName,
      state: "REQUESTED",
      attemptCount: 1,
      createdAt: now(),
      updatedAt: now(),
    };
  }

  async begin(input: BeginTopicProvisionInput): Promise<TopicProvisionStartResult> {
    if (!this.attempt) {
      this.attempt = this.base(input);
      return { createAllowed: true, attempt: { ...this.attempt } };
    }
    return { createAllowed: false, attempt: { ...this.attempt } };
  }

  async retryNotCommitted(): Promise<TopicProvisionStartResult> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    if (this.attempt.state !== "NOT_COMMITTED") {
      return { createAllowed: false, attempt: { ...this.attempt } };
    }
    this.attempt = {
      ...this.attempt,
      state: "REQUESTED",
      attemptCount: this.attempt.attemptCount + 1,
      lastErrorCode: undefined,
      messageThreadId: undefined,
    };
    return { createAllowed: true, attempt: { ...this.attempt } };
  }

  async recordCreated(_attemptId: string, messageThreadId: number): Promise<TopicProvisionAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    if (this.failRecordCreatedCount > 0) {
      this.failRecordCreatedCount--;
      throw new Error("RECEIPT_PERSIST_FAILED");
    }
    this.attempt = {
      ...this.attempt,
      state: "CREATED",
      messageThreadId,
      lastErrorCode: undefined,
    };
    return { ...this.attempt };
  }

  async markNotCommitted(_attemptId: string, errorCode: string): Promise<TopicProvisionAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    this.attempt = {
      ...this.attempt,
      state: "NOT_COMMITTED",
      messageThreadId: undefined,
      lastErrorCode: errorCode,
    };
    return { ...this.attempt };
  }

  async markAmbiguous(
    _attemptId: string,
    errorCode: string,
    messageThreadId?: number,
  ): Promise<TopicProvisionAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    this.attempt = {
      ...this.attempt,
      state: "AMBIGUOUS",
      messageThreadId: messageThreadId ?? this.attempt.messageThreadId,
      lastErrorCode: errorCode,
    };
    return { ...this.attempt };
  }

  async markActivated(): Promise<TopicProvisionAttempt> {
    if (!this.attempt || this.attempt.messageThreadId === undefined) throw new Error("ATTEMPT_NOT_ACTIVATABLE");
    this.attempt = { ...this.attempt, state: "ACTIVATED", lastErrorCode: undefined };
    return { ...this.attempt };
  }

  async listReconciliationCandidates(): Promise<TopicProvisionAttempt[]> {
    return this.attempt ? [{ ...this.attempt }] : [];
  }
}

function createProvisioner(options?: {
  creator?: ForumTopicCreator;
  registry?: FakeRegistry;
  journal?: MemoryJournal;
}) {
  const registry = options?.registry ?? new FakeRegistry();
  const journal = options?.journal ?? new MemoryJournal();
  let createCalls = 0;
  const creator = options?.creator ?? {
    async createForumTopic() {
      createCalls++;
      return { messageThreadId: 77 };
    },
  };
  const wrappedCreator: ForumTopicCreator = {
    async createForumTopic(input) {
      if (options?.creator) createCalls++;
      return creator.createForumTopic(input);
    },
  };
  return {
    provisioner: new TopicProvisioner(registry, journal, wrappedCreator),
    registry,
    journal,
    getCreateCalls: () => createCalls,
  };
}

const INPUT = {
  routeId: RESERVATION.routeId,
  groupId: RESERVATION.groupId,
  reservationKey: RESERVATION.reservationKey,
  topicName: "route-x-g2",
  topicGenerationId: RESERVATION.topicGenerationId,
};

test("provision persists create intent, creates once, records thread, then activates", async () => {
  const ctx = createProvisioner();
  const binding = await ctx.provisioner.provision(INPUT);
  assert.equal(binding.messageThreadId, 77);
  assert.equal(ctx.getCreateCalls(), 1);
  assert.deepEqual(ctx.registry.activationThreads, [77]);
  assert.equal(ctx.journal.attempt?.state, "ACTIVATED");
});

test("explicit NOT_COMMITTED allows one later create retry", async () => {
  let calls = 0;
  const creator: ForumTopicCreator = {
    async createForumTopic() {
      calls++;
      if (calls === 1) throw new ProviderDeliveryError("TELEGRAM_HTTP_400", "NOT_COMMITTED");
      return { messageThreadId: 77 };
    },
  };
  const ctx = createProvisioner({ creator });
  await assert.rejects(
    () => ctx.provisioner.provision(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError && error.certainty === "NOT_COMMITTED",
  );
  assert.equal(ctx.journal.attempt?.state, "NOT_COMMITTED");
  const binding = await ctx.provisioner.provision(INPUT);
  assert.equal(binding.messageThreadId, 77);
  assert.equal(ctx.getCreateCalls(), 2);
  assert.equal(ctx.journal.attempt?.attemptCount, 2);
});

test("ambiguous create outcome blocks blind create on retry", async () => {
  const creator: ForumTopicCreator = {
    async createForumTopic() {
      throw new Error("NETWORK_LOST_AFTER_REQUEST");
    },
  };
  const ctx = createProvisioner({ creator });
  await assert.rejects(
    () => ctx.provisioner.provision(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError && error.certainty === "AMBIGUOUS",
  );
  assert.equal(ctx.journal.attempt?.state, "AMBIGUOUS");
  await assert.rejects(
    () => ctx.provisioner.provision(INPUT),
    (error: unknown) => {
      assert.ok(error instanceof TopicProvisioningConflictError);
      assert.equal(error.code, "TOPIC_CREATE_OUTCOME_UNKNOWN");
      return true;
    },
  );
  assert.equal(ctx.getCreateCalls(), 1);
});

test("Telegram success plus receipt persistence failure never recreates when thread can be journaled ambiguous", async () => {
  const journal = new MemoryJournal();
  journal.failRecordCreatedCount = 1;
  const ctx = createProvisioner({ journal });
  await assert.rejects(
    () => ctx.provisioner.provision(INPUT),
    (error: unknown) => {
      assert.ok(error instanceof TopicProvisioningConflictError);
      assert.equal(error.code, "TOPIC_CREATE_RECEIPT_PERSIST_FAILED");
      return true;
    },
  );
  assert.equal(ctx.journal.attempt?.state, "AMBIGUOUS");
  assert.equal(ctx.journal.attempt?.messageThreadId, 77);
  const binding = await ctx.provisioner.provision(INPUT);
  assert.equal(binding.messageThreadId, 77);
  assert.equal(ctx.getCreateCalls(), 1);
});

test("DB activation failure retries activation only and does not recreate Telegram topic", async () => {
  const registry = new FakeRegistry();
  registry.failActivationCount = 1;
  const ctx = createProvisioner({ registry });
  await assert.rejects(() => ctx.provisioner.provision(INPUT), /DB_ACTIVATION_FAILED/);
  assert.equal(ctx.journal.attempt?.state, "CREATED");
  assert.equal(ctx.getCreateCalls(), 1);
  const binding = await ctx.provisioner.provision(INPUT);
  assert.equal(binding.messageThreadId, 77);
  assert.equal(ctx.getCreateCalls(), 1);
  assert.deepEqual(ctx.registry.activationThreads, [77, 77]);
});

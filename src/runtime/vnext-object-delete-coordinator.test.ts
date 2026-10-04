import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryOperationLedger, TelegramLocator } from "../control/operation-ledger";
import {
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "../providers/telegram/hosted-bot-api-sender-factory";
import {
  ObjectDeleteAttempt,
  ObjectDeleteStartResult,
} from "../storage/postgres-object-delete-journal";
import { ObjectDeleteLifecycleConflictError } from "../storage/postgres-object-delete-lifecycle";
import { VNextObjectDeleteCoordinator } from "./vnext-object-delete-coordinator";

const objectId = "11111111-1111-4111-8111-111111111111";
const locator: TelegramLocator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 501,
  fileId: "file-1",
};

class FakeLifecycle {
  ready = true;
  finalizeCount = 0;
  async begin() {
    return { objectId, version: 1, chunks: [{ chunkIndex: 1, locator }] };
  }
  async finalize() {
    this.finalizeCount += 1;
    if (!this.ready) throw new ObjectDeleteLifecycleConflictError("OBJECT_DELETE_FINALIZE_NOT_READY");
  }
}

class FakeDeleteIntentStore {
  reservations: Array<{ operationId: string; objectId: string; version: number; expectedChunks: number }> = [];
  async reserveDelete(input: { operationId: string; objectId: string; version: number; expectedChunks: number }) {
    this.reservations.push({ ...input });
    return {
      operationId: input.operationId,
      kind: "OBJECT_DELETE" as const,
      objectId: input.objectId,
      version: input.version,
      expectedChunks: input.expectedChunks,
      createdAt: "2026-10-03T00:00:00.000Z",
    };
  }
}

class FakeDeleteJournal {
  attempt?: ObjectDeleteAttempt;
  ambiguousCount = 0;

  async begin(input: {
    operationId: string;
    objectId: string;
    version: number;
    chunkIndex: number;
    locator: TelegramLocator;
  }): Promise<ObjectDeleteStartResult> {
    if (this.attempt) return { deleteAllowed: false, attempt: this.attempt };
    this.attempt = {
      attemptId: "22222222-2222-4222-8222-222222222222",
      operationId: input.operationId,
      objectId: input.objectId,
      version: input.version,
      chunkIndex: input.chunkIndex,
      state: "REQUESTED",
      attemptCount: 1,
      locator: { ...input.locator },
    };
    return { deleteAllowed: true, attempt: this.attempt };
  }

  async retryNotCommitted(): Promise<ObjectDeleteStartResult> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    if (this.attempt.state !== "NOT_COMMITTED") return { deleteAllowed: false, attempt: this.attempt };
    this.attempt.state = "REQUESTED";
    this.attempt.attemptCount += 1;
    return { deleteAllowed: true, attempt: this.attempt };
  }

  async recordDeleted(): Promise<ObjectDeleteAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    this.attempt.state = "DELETED";
    this.attempt.lastErrorCode = undefined;
    return this.attempt;
  }

  async recordNotCommitted(_attemptId: string, code: string): Promise<ObjectDeleteAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    this.attempt.state = "NOT_COMMITTED";
    this.attempt.lastErrorCode = code;
    return this.attempt;
  }

  async recordAmbiguous(_attemptId: string, code: string): Promise<ObjectDeleteAttempt> {
    if (!this.attempt) throw new Error("ATTEMPT_NOT_FOUND");
    this.attempt.state = "AMBIGUOUS";
    this.attempt.lastErrorCode = code;
    this.ambiguousCount += 1;
    return this.attempt;
  }
}

function makeCoordinator(deleteImpl: (chatId: string, messageId: number) => Promise<void>) {
  const ledger = new InMemoryOperationLedger();
  const lifecycle = new FakeLifecycle();
  const intents = new FakeDeleteIntentStore();
  const journal = new FakeDeleteJournal();
  let deleteCount = 0;
  const coordinator = new VNextObjectDeleteCoordinator(
    ledger,
    lifecycle,
    intents,
    journal,
    {
      async resolve() {
        return {
          async delete(chatId: string, messageId: number) {
            deleteCount += 1;
            return deleteImpl(chatId, messageId);
          },
        };
      },
    },
  );
  return { coordinator, ledger, lifecycle, intents, journal, deleteCount: () => deleteCount };
}

const request = {
  tenantId: "tenant-a",
  namespaceId: "objects",
  objectId,
  idempotencyKey: "idem-delete-1",
};

test("delete persists immutable intent before provider deletion and completed replay never deletes twice", async () => {
  const state = makeCoordinator(async () => undefined);
  const first = await state.coordinator.remove(request);
  const second = await state.coordinator.remove(request);
  assert.deepEqual(first, { status: "deleted", objectId, duplicate: false });
  assert.deepEqual(second, { status: "deleted", objectId, duplicate: true });
  assert.equal(state.deleteCount(), 1);
  assert.equal(state.journal.attempt?.state, "DELETED");
  assert.equal(state.intents.reservations.length, 1);
  assert.equal(state.intents.reservations[0].expectedChunks, 1);
});

test("unknown delete transport outcome becomes reconciliation state and is never blindly repeated", async () => {
  const state = makeCoordinator(async () => {
    throw new TelegramBotApiTransportError("TELEGRAM_API_TIMEOUT");
  });
  const first = await state.coordinator.remove(request);
  const second = await state.coordinator.remove(request);
  assert.equal(first.status, "accepted");
  assert.equal(first.code, "TELEGRAM_API_TIMEOUT");
  assert.equal(second.status, "accepted");
  assert.equal(second.code, "OBJECT_DELETE_STATE_UNRESOLVED");
  assert.equal(state.deleteCount(), 1);
  assert.equal(state.journal.ambiguousCount, 1);
});

test("explicit Telegram 429 is NOT_COMMITTED and may retry with preserved retry hint", async () => {
  let invocation = 0;
  const state = makeCoordinator(async () => {
    invocation += 1;
    if (invocation === 1) {
      throw new TelegramBotApiHttpError(429, { parameters: { retry_after: 2 } });
    }
  });
  const first = await state.coordinator.remove(request);
  assert.equal(first.status, "accepted");
  assert.equal(first.code, "TELEGRAM_HTTP_429");
  assert.equal(first.retryAfterMs, 2000);
  assert.equal(state.journal.attempt?.state, "NOT_COMMITTED");

  const second = await state.coordinator.remove(request);
  assert.equal(second.status, "deleted");
  assert.equal(state.deleteCount(), 2);
  assert.equal(state.intents.reservations.length, 2);
});

test("logical finalization waits for replica retirement without repeating primary Telegram deletion", async () => {
  const state = makeCoordinator(async () => undefined);
  state.lifecycle.ready = false;
  const first = await state.coordinator.remove(request);
  assert.equal(first.status, "accepted");
  assert.equal(first.code, "OBJECT_DELETE_FINALIZE_PENDING");
  assert.equal(state.deleteCount(), 1);

  state.lifecycle.ready = true;
  const second = await state.coordinator.remove(request);
  assert.equal(second.status, "deleted");
  assert.equal(second.duplicate, true);
  assert.equal(state.deleteCount(), 1);
  assert.equal(state.lifecycle.finalizeCount, 2);
});

test("non-429 Telegram HTTP delete errors stay ambiguous because already-deleted vs not-deleted is unproven", async () => {
  const state = makeCoordinator(async () => {
    throw new TelegramBotApiHttpError(400, { description: "Bad Request" });
  });
  const result = await state.coordinator.remove(request);
  assert.equal(result.status, "accepted");
  assert.equal(result.code, "TELEGRAM_HTTP_400");
  assert.equal(state.journal.attempt?.state, "AMBIGUOUS");
});

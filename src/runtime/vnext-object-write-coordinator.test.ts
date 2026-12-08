import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryOperationLedger, TelegramLocator } from "../control/operation-ledger";
import { VNextRoutingDestination } from "../ingest/vnext-pipeline";
import { EligibleBotSlot } from "../providers/provider-registry";
import {
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "../providers/telegram/hosted-bot-api-sender-factory";
import { HostedTelegramObjectTransport } from "../providers/telegram/hosted-object-transport";
import { ObjectChunkAttempt, ObjectChunkStartResult } from "../storage/postgres-object-chunk-journal";
import { VNextObjectManifest } from "../storage/vnext-object-manifest";
import { VNextObjectWriteCoordinator } from "./vnext-object-write-coordinator";

const objectId = "11111111-1111-4111-8111-111111111111";
const destination: VNextRoutingDestination = {
  routeId: "route-1",
  groupId: "group-1",
  generation: 1,
  chatId: "-1001",
  topicId: 77,
  topicName: "object-lane#g1",
};
const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: {
    schemaVersion: 1,
    maxUploadBytes: 3,
    maxDownloadBytes: 100,
  },
  capabilityRevision: 1,
};

class FakeObjectStore {
  current: VNextObjectManifest | null = null;
  staged?: VNextObjectManifest;
  async getCurrentManifest() { return this.current; }
  async stageVersion(input: { manifest: VNextObjectManifest }) {
    this.staged = input.manifest;
    return input.manifest;
  }
  async commitVersion(input: { tenantId: string; namespaceId: string; objectId: string; version: number }) {
    if (!this.staged || this.staged.version !== input.version) throw new Error("NO_STAGED_VERSION");
    this.current = this.staged;
    return {
      objectId: input.objectId,
      tenantId: input.tenantId,
      namespaceId: input.namespaceId,
      objectKey: "a.bin",
      state: "ACTIVE" as const,
      currentVersion: input.version,
    };
  }
}

class FakePutIntentStore {
  reservations: Array<{
    operationId: string;
    objectId: string;
    version: number;
    expectedChunks: number;
    logicalBytes: number;
    sha256: string;
    layout: "direct" | "chunked";
  }> = [];

  async get(operationId: string) {
    const row = this.reservations.find(item => item.operationId === operationId);
    return row ? { ...row, kind: "OBJECT_PUT" as const, encryption: { profile: "none" }, createdAt: "2026-10-03T00:00:00.000Z" } : null;
  }

  async reservePut(input: {
    operationId: string;
    objectId: string;
    version: number;
    expectedChunks: number;
    logicalBytes: number;
    sha256: string;
    encryption: { profile: string; keyId?: string };
    layout: "direct" | "chunked";
  }) {
    this.reservations.push({
      operationId: input.operationId,
      objectId: input.objectId,
      version: input.version,
      expectedChunks: input.expectedChunks,
      logicalBytes: input.logicalBytes,
      sha256: input.sha256,
      layout: input.layout,
    });
    return {
      operationId: input.operationId,
      kind: "OBJECT_PUT" as const,
      objectId: input.objectId,
      version: input.version,
      expectedChunks: input.expectedChunks,
      logicalBytes: input.logicalBytes,
      sha256: input.sha256,
      encryption: input.encryption,
      layout: input.layout,
      createdAt: "2026-10-03T00:00:00.000Z",
    };
  }
}

class FakeChunkJournal {
  private readonly attempts = new Map<string, ObjectChunkAttempt>();
  ambiguousCount = 0;

  private key(objectIdInput: string, version: number, chunkIndex: number) {
    return `${objectIdInput}:${version}:${chunkIndex}`;
  }

  async begin(input: {
    operationId: string;
    objectId: string;
    version: number;
    chunkIndex: number;
    bytes: number;
    sha256: string;
    providerId: string;
    botSlotId: string;
    chatId: string;
    messageThreadId?: number;
  }): Promise<ObjectChunkStartResult> {
    const key = this.key(input.objectId, input.version, input.chunkIndex);
    const existing = this.attempts.get(key);
    if (existing) return { uploadAllowed: false, attempt: existing };
    const attempt: ObjectChunkAttempt = {
      attemptId: `22222222-2222-4222-8222-${String(input.chunkIndex).padStart(12, "0")}`,
      operationId: input.operationId,
      objectId: input.objectId,
      version: input.version,
      chunkIndex: input.chunkIndex,
      bytes: input.bytes,
      sha256: input.sha256,
      providerId: input.providerId,
      botSlotId: input.botSlotId,
      chatId: input.chatId,
      ...(input.messageThreadId === undefined ? {} : { messageThreadId: input.messageThreadId }),
      state: "REQUESTED",
      attemptCount: 1,
      createdAt: "2026-10-03T00:00:00.000Z",
      updatedAt: "2026-10-03T00:00:00.000Z",
    };
    this.attempts.set(key, attempt);
    return { uploadAllowed: true, attempt };
  }

  async retryNotCommitted(attemptId: string): Promise<ObjectChunkStartResult> {
    const attempt = [...this.attempts.values()].find((item) => item.attemptId === attemptId);
    if (!attempt) throw new Error("ATTEMPT_NOT_FOUND");
    if (attempt.state !== "NOT_COMMITTED") return { uploadAllowed: false, attempt };
    attempt.state = "REQUESTED";
    attempt.attemptCount += 1;
    return { uploadAllowed: true, attempt };
  }

  async recordCommitted(attemptId: string, locator: TelegramLocator): Promise<ObjectChunkAttempt> {
    const attempt = [...this.attempts.values()].find((item) => item.attemptId === attemptId);
    if (!attempt) throw new Error("ATTEMPT_NOT_FOUND");
    attempt.state = "COMMITTED";
    attempt.locator = { ...locator };
    return attempt;
  }

  async recordNotCommitted(attemptId: string, code: string): Promise<ObjectChunkAttempt> {
    const attempt = [...this.attempts.values()].find((item) => item.attemptId === attemptId);
    if (!attempt) throw new Error("ATTEMPT_NOT_FOUND");
    attempt.state = "NOT_COMMITTED";
    attempt.lastErrorCode = code;
    return attempt;
  }

  async recordAmbiguous(attemptId: string, code: string): Promise<ObjectChunkAttempt> {
    const attempt = [...this.attempts.values()].find((item) => item.attemptId === attemptId);
    if (!attempt) throw new Error("ATTEMPT_NOT_FOUND");
    attempt.state = "AMBIGUOUS";
    attempt.lastErrorCode = code;
    this.ambiguousCount += 1;
    return attempt;
  }
}

function makeCoordinator(transport: HostedTelegramObjectTransport) {
  const ledger = new InMemoryOperationLedger();
  const store = new FakeObjectStore();
  const intents = new FakePutIntentStore();
  const chunks = new FakeChunkJournal();
  const uploads: Buffer[] = [];
  const wrapped: HostedTelegramObjectTransport = {
    upload: async (input) => {
      uploads.push(Buffer.from(input.bytes));
      return transport.upload(input);
    },
    download: transport.download,
    delete: transport.delete,
  };
  const coordinator = new VNextObjectWriteCoordinator(
    ledger,
    { async resolve() { return destination; } },
    { async get() { return { objectId, tenantId: "tenant-a", namespaceId: "objects", routeKey: "object-lane" }; } },
    store,
    intents,
    { async resolve() { return { slot, transport: wrapped }; } },
    chunks,
    {
      transport: { chunkBytes: 3, maxChunks: 10 },
      encryption: { profile: "none" },
    },
  );
  return { coordinator, ledger, store, intents, chunks, uploads };
}

function baseTransport(upload: HostedTelegramObjectTransport["upload"]): HostedTelegramObjectTransport {
  return {
    upload,
    async download() { return Buffer.alloc(0); },
    async delete() { return; },
  };
}

const request = {
  tenantId: "tenant-a",
  namespaceId: "objects",
  objectId,
  bytes: Buffer.from("abcdef"),
  contentType: "application/octet-stream",
  idempotencyKey: "idem-write-1",
};

test("object write persists immutable intent before chunk delivery and commits metadata only after Telegram receipts", async () => {
  let messageId = 10;
  const { coordinator, store, intents, uploads } = makeCoordinator(baseTransport(async (input) => ({
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: input.chatId,
    messageThreadId: input.topicId,
    messageId: messageId++,
    fileId: `file-${messageId}`,
  })));
  const result = await coordinator.write(request);
  assert.equal(result.status, "committed");
  assert.equal(result.duplicate, false);
  assert.deepEqual(uploads.map((item) => item.toString()), ["abc", "def"]);
  assert.equal(intents.reservations.length, 1);
  assert.equal(intents.reservations[0].expectedChunks, 2);
  assert.equal(intents.reservations[0].logicalBytes, 6);
  assert.equal(intents.reservations[0].layout, "chunked");
  assert.equal(store.staged?.layout, "chunked");
  assert.equal(store.staged?.chunks.length, 2);
  assert.equal(store.current?.version, 1);
  assert.equal(store.current?.logicalBytes, 6);
});

test("completed idempotency replay never sends Telegram data twice", async () => {
  let uploadCount = 0;
  const { coordinator, intents } = makeCoordinator(baseTransport(async (input) => {
    uploadCount += 1;
    return {
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: input.chatId,
      messageThreadId: input.topicId,
      messageId: uploadCount,
      fileId: `file-${uploadCount}`,
    };
  }));
  const first = await coordinator.write(request);
  const second = await coordinator.write(request);
  assert.equal(first.status, "committed");
  assert.equal(second.status, "committed");
  assert.equal(second.duplicate, true);
  assert.deepEqual(second, { ...first, duplicate: true });
  assert.equal(uploadCount, 2);
  assert.equal(intents.reservations.length, 1);
});

test("transport uncertainty becomes reconciliation_required and is not blindly retried", async () => {
  let uploadCount = 0;
  const { coordinator, chunks } = makeCoordinator(baseTransport(async () => {
    uploadCount += 1;
    throw new TelegramBotApiTransportError("TELEGRAM_API_TIMEOUT");
  }));
  const first = await coordinator.write(request);
  const second = await coordinator.write(request);
  assert.equal(first.status, "reconciliation_required");
  assert.equal(second.status, "reconciliation_required");
  assert.equal(uploadCount, 1);
  assert.equal(chunks.ambiguousCount, 1);
});

test("explicit Telegram 429 is retryable with Retry-After and can retry only after NOT_COMMITTED evidence", async () => {
  let uploadCount = 0;
  const { coordinator, intents } = makeCoordinator(baseTransport(async (input) => {
    uploadCount += 1;
    if (uploadCount === 1) {
      throw new TelegramBotApiHttpError(429, { parameters: { retry_after: 2 } });
    }
    return {
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: input.chatId,
      messageThreadId: input.topicId,
      messageId: uploadCount,
      fileId: `file-${uploadCount}`,
    };
  }));
  const first = await coordinator.write(request);
  assert.equal(first.status, "retryable_failure");
  if (first.status === "retryable_failure") assert.equal(first.retryAfterMs, 2000);
  const second = await coordinator.write(request);
  assert.equal(second.status, "committed");
  assert.equal(uploadCount, 3);
  assert.equal(intents.reservations.length, 2);
});

test("object write refuses to invent a physical destination when durable route binding is missing", async () => {
  const coordinator = new VNextObjectWriteCoordinator(
    new InMemoryOperationLedger(),
    { async resolve() { return destination; } },
    { async get() { return null; } },
    new FakeObjectStore(),
    new FakePutIntentStore(),
    { async resolve() { throw new Error("SHOULD_NOT_DISPATCH"); } },
    new FakeChunkJournal(),
    { transport: { chunkBytes: 3, maxChunks: 10 }, encryption: { profile: "none" } },
  );
  await assert.rejects(coordinator.write(request), /OBJECT_ROUTE_BINDING_REQUIRED/);
});

test("dispatcher failure is retryable because Telegram provider I/O has not started", async () => {
  const ledger = new InMemoryOperationLedger();
  const coordinator = new VNextObjectWriteCoordinator(
    ledger,
    { async resolve() { return destination; } },
    { async get() { return { objectId, tenantId: "tenant-a", namespaceId: "objects", routeKey: "object-lane" }; } },
    new FakeObjectStore(),
    new FakePutIntentStore(),
    { async resolve() { throw new Error("LOCAL_DISPATCH_FAILURE"); } },
    new FakeChunkJournal(),
    { transport: { chunkBytes: 3, maxChunks: 10 }, encryption: { profile: "none" } },
  );
  const result = await coordinator.write(request);
  assert.equal(result.status, "retryable_failure");
  if (result.status === "retryable_failure") assert.equal(result.code, "OBJECT_UPLOAD_OUTCOME_UNKNOWN");
});

test("completed replay with missing durable intent never invents commit evidence", async () => {
  const { coordinator, intents, uploads } = makeCoordinator(baseTransport(async input => ({
    providerId: "hosted", botSlotId: "bot-a", chatId: input.chatId,
    messageThreadId: input.topicId, messageId: 1, fileId: "file-1",
  })));
  assert.equal((await coordinator.write({ ...request, bytes: Buffer.from("abc") })).status, "committed");
  intents.reservations.length = 0;
  const replay = await coordinator.write({ ...request, bytes: Buffer.from("abc") });
  assert.deepEqual(replay, { status: "reconciliation_required", objectId, code: "OBJECT_COMMIT_EVIDENCE_MISSING" });
  assert.equal(uploads.length, 1);
});

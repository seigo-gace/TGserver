import test from "node:test";
import assert from "node:assert/strict";
import {
  hashOperationRequest,
  InMemoryOperationLedger,
  OperationState,
  TelegramLocator,
} from "../control/operation-ledger";
import { ObjectDeleteLifecycleConflictError } from "../storage/postgres-object-delete-lifecycle";
import { VNextObjectManifest } from "../storage/vnext-object-manifest";
import {
  ObjectDeleteAttemptEvidence,
  ObjectOperationReconciler,
  ObjectOperationRecoveryStore,
  ObjectPutAttemptEvidence,
  ObjectRecoveryIntent,
} from "./object-operation-reconciler";

const objectId = "11111111-1111-4111-8111-111111111111";
const locator: TelegramLocator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 501,
  fileId: "file-1",
};

class FakeRecovery implements ObjectOperationRecoveryStore {
  candidates: ObjectRecoveryIntent[] = [];
  putAttempts = new Map<string, ObjectPutAttemptEvidence[]>();
  deleteAttempts = new Map<string, ObjectDeleteAttemptEvidence[]>();
  async listCandidates() { return this.candidates; }
  async listPutAttempts(operationId: string) { return this.putAttempts.get(operationId) ?? []; }
  async listDeleteAttempts(operationId: string) { return this.deleteAttempts.get(operationId) ?? []; }
}

class FakeObjects {
  manifest: VNextObjectManifest | null = null;
  async getCurrentManifest() { return this.manifest; }
}

class FakeDeleteLifecycle {
  pending = false;
  calls = 0;
  async finalize() {
    this.calls += 1;
    if (this.pending) throw new ObjectDeleteLifecycleConflictError("OBJECT_DELETE_FINALIZE_NOT_READY");
  }
}

async function uncertainOperation(
  ledger: InMemoryOperationLedger,
  input: { operationId: string; kind: "OBJECT_PUT" | "OBJECT_DELETE"; state: "DELIVERING" | "AMBIGUOUS_PROVIDER_ACK" },
) {
  const begin = await ledger.begin({
    operationId: input.operationId,
    kind: input.kind,
    scope: { tenantId: "tenant-a", namespaceId: "objects" },
    idempotencyKey: `idem-${input.operationId}`,
    requestHash: hashOperationRequest({ operationId: input.operationId }),
  });
  const delivering = await ledger.transition({
    operationId: begin.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
    incrementAttempt: true,
  });
  if (input.state === "DELIVERING") return delivering;
  return ledger.transition({
    operationId: delivering.operationId,
    expected: "DELIVERING",
    to: "AMBIGUOUS_PROVIDER_ACK",
    errorCode: "PROVIDER_OUTCOME_UNKNOWN",
  });
}

function putIntent(operationId: string, state: "DELIVERING" | "AMBIGUOUS_PROVIDER_ACK") {
  return {
    operationId,
    kind: "OBJECT_PUT" as const,
    state,
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
    expectedChunks: 2,
    logicalBytes: 6,
    sha256: "a".repeat(64),
    encryption: { profile: "none" },
    layout: "chunked" as const,
  };
}

function deleteIntent(operationId: string, state: "DELIVERING" | "AMBIGUOUS_PROVIDER_ACK") {
  return {
    operationId,
    kind: "OBJECT_DELETE" as const,
    state,
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
    expectedChunks: 2,
  };
}

function manifest(): VNextObjectManifest {
  return {
    schema: "tgs.object.manifest.v2",
    objectId,
    version: 1,
    logicalBytes: 6,
    sha256: "a".repeat(64),
    encryption: { profile: "none" },
    layout: "chunked",
    chunks: [
      { index: 1, bytes: 3, sha256: "b".repeat(64), locator },
      { index: 2, bytes: 3, sha256: "c".repeat(64), locator: { ...locator, messageId: 502, fileId: "file-2" } },
    ],
  };
}

function putAttempt(chunkIndex: number, state: ObjectPutAttemptEvidence["state"]): ObjectPutAttemptEvidence {
  return {
    chunkIndex,
    state,
    bytes: 3,
    sha256: (chunkIndex === 1 ? "b" : "c").repeat(64),
    ...(state === "COMMITTED" ? { locator: { ...locator, messageId: 500 + chunkIndex } } : {}),
  };
}

function deleteAttempt(chunkIndex: number, state: ObjectDeleteAttemptEvidence["state"]): ObjectDeleteAttemptEvidence {
  return { chunkIndex, state, locator: { ...locator, messageId: 500 + chunkIndex } };
}

async function stateAfter(ledger: InMemoryOperationLedger, operationId: string): Promise<OperationState | undefined> {
  return (await ledger.get(operationId))?.state;
}

test("PUT completes automatically only when current manifest proves logical metadata commit", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "22222222-2222-4222-8222-222222222222";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_PUT", state: "AMBIGUOUS_PROVIDER_ACK" });
  const recovery = new FakeRecovery();
  recovery.candidates = [putIntent(operationId, "AMBIGUOUS_PROVIDER_ACK")];
  const objects = new FakeObjects();
  objects.manifest = manifest();
  const deletes = new FakeDeleteLifecycle();
  const result = await new ObjectOperationReconciler(ledger, recovery, objects, deletes).runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
    limit: 10,
  });
  assert.equal(result.completed, 1);
  assert.equal(await stateAfter(ledger, operationId), "COMPLETED");
});

test("PUT with only proven outcomes but incomplete logical commit becomes safe retry without blind upload", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "33333333-3333-4333-8333-333333333333";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_PUT", state: "DELIVERING" });
  const recovery = new FakeRecovery();
  recovery.candidates = [putIntent(operationId, "DELIVERING")];
  recovery.putAttempts.set(operationId, [putAttempt(1, "COMMITTED")]);
  const result = await new ObjectOperationReconciler(
    ledger,
    recovery,
    new FakeObjects(),
    new FakeDeleteLifecycle(),
  ).runOnce({ updatedBefore: "2100-01-01T00:00:00.000Z", limit: 10 });
  assert.equal(result.retryable, 1);
  assert.equal(await stateAfter(ledger, operationId), "FAILED_RETRYABLE");
});

test("PUT with REQUESTED provider attempt remains unresolved", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "44444444-4444-4444-8444-444444444444";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_PUT", state: "DELIVERING" });
  const recovery = new FakeRecovery();
  recovery.candidates = [putIntent(operationId, "DELIVERING")];
  recovery.putAttempts.set(operationId, [putAttempt(1, "REQUESTED")]);
  const result = await new ObjectOperationReconciler(
    ledger,
    recovery,
    new FakeObjects(),
    new FakeDeleteLifecycle(),
  ).runOnce({ updatedBefore: "2100-01-01T00:00:00.000Z", limit: 10 });
  assert.equal(result.unresolved, 1);
  assert.equal(await stateAfter(ledger, operationId), "DELIVERING");
});

test("DELETE with every chunk proven deleted finalizes and completes", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "55555555-5555-4555-8555-555555555555";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_DELETE", state: "AMBIGUOUS_PROVIDER_ACK" });
  const recovery = new FakeRecovery();
  recovery.candidates = [deleteIntent(operationId, "AMBIGUOUS_PROVIDER_ACK")];
  recovery.deleteAttempts.set(operationId, [deleteAttempt(1, "DELETED"), deleteAttempt(2, "CLEANED")]);
  const deletes = new FakeDeleteLifecycle();
  const result = await new ObjectOperationReconciler(
    ledger,
    recovery,
    new FakeObjects(),
    deletes,
  ).runOnce({ updatedBefore: "2100-01-01T00:00:00.000Z", limit: 10 });
  assert.equal(result.completed, 1);
  assert.equal(deletes.calls, 1);
  assert.equal(await stateAfter(ledger, operationId), "COMPLETED");
});

test("DELETE with missing unstarted chunk becomes retryable while preserving already-deleted chunks", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "66666666-6666-4666-8666-666666666666";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_DELETE", state: "DELIVERING" });
  const recovery = new FakeRecovery();
  recovery.candidates = [deleteIntent(operationId, "DELIVERING")];
  recovery.deleteAttempts.set(operationId, [deleteAttempt(1, "DELETED")]);
  const result = await new ObjectOperationReconciler(
    ledger,
    recovery,
    new FakeObjects(),
    new FakeDeleteLifecycle(),
  ).runOnce({ updatedBefore: "2100-01-01T00:00:00.000Z", limit: 10 });
  assert.equal(result.retryable, 1);
  assert.equal(await stateAfter(ledger, operationId), "FAILED_RETRYABLE");
});

test("DELETE with ambiguous provider evidence stays unresolved and never finalizes", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = "77777777-7777-4777-8777-777777777777";
  await uncertainOperation(ledger, { operationId, kind: "OBJECT_DELETE", state: "AMBIGUOUS_PROVIDER_ACK" });
  const recovery = new FakeRecovery();
  recovery.candidates = [deleteIntent(operationId, "AMBIGUOUS_PROVIDER_ACK")];
  recovery.deleteAttempts.set(operationId, [deleteAttempt(1, "AMBIGUOUS")]);
  const deletes = new FakeDeleteLifecycle();
  const result = await new ObjectOperationReconciler(
    ledger,
    recovery,
    new FakeObjects(),
    deletes,
  ).runOnce({ updatedBefore: "2100-01-01T00:00:00.000Z", limit: 10 });
  assert.equal(result.unresolved, 1);
  assert.equal(deletes.calls, 0);
  assert.equal(await stateAfter(ledger, operationId), "AMBIGUOUS_PROVIDER_ACK");
});

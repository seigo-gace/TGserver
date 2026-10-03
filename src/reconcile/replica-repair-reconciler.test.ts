import test from "node:test";
import assert from "node:assert/strict";
import { ReplicaRepairReconciler } from "./replica-repair-reconciler";

const replicaId = "22222222-2222-4222-8222-222222222222";
const objectId = "11111111-1111-4111-8111-111111111111";
const candidate = {
  replicaId,
  objectId,
  version: 1,
  replicaIndex: 1,
  targetClass: "REPLICA",
  updatedAt: "2026-10-03T00:00:00.000Z",
};
const chunk = {
  index: 1,
  bytes: 3,
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  locator: {
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageId: 10,
    fileId: "replica-file",
  },
};

function healthyRecord() {
  return {
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    state: "HEALTHY" as const,
    targetClass: "REPLICA",
    createdAt: candidate.updatedAt,
    verifiedAt: candidate.updatedAt,
    updatedAt: candidate.updatedAt,
  };
}

test("stale repair with committed evidence is finalized without another physical copy", async () => {
  const calls: string[] = [];
  const reconciler = new ReplicaRepairReconciler(
    {
      async listStaleClaims() { return [candidate]; },
      async markRetryable() { calls.push("retryable"); },
      async quarantine() { calls.push("quarantine"); },
    },
    {
      async stageChunks(id, chunks) { calls.push(`stage:${id}:${chunks.length}`); return chunks.length; },
      async markHealthy(id) { calls.push(`healthy:${id}`); return healthyRecord(); },
    },
    {
      async resolve({ replica }) {
        calls.push(`evidence:${replica.replicaId}`);
        return { status: "committed" as const, chunks: [chunk] };
      },
    },
  );
  const result = await reconciler.runOnce({
    updatedBefore: "2026-10-03T00:05:00.000Z",
    limit: 10,
  });
  assert.deepEqual(result, { candidates: 1, recovered: 1, retryable: 0, quarantined: 0, unresolved: 0 });
  assert.deepEqual(calls, [
    `evidence:${replicaId}`,
    `stage:${replicaId}:1`,
    `healthy:${replicaId}`,
  ]);
});

test("only proven NOT_COMMITTED stale repair returns to retryable queue", async () => {
  const transitions: string[] = [];
  const reconciler = new ReplicaRepairReconciler(
    {
      async listStaleClaims() { return [candidate]; },
      async markRetryable(id, code) { transitions.push(`retry:${id}:${code}`); },
      async quarantine(id, code) { transitions.push(`quarantine:${id}:${code}`); },
    },
    {
      async stageChunks() { throw new Error("MUST_NOT_RUN"); },
      async markHealthy() { throw new Error("MUST_NOT_RUN"); },
    },
    { async resolve() { return { status: "not_committed" as const, code: "PROVIDER_NOT_COMMITTED" }; } },
  );
  const result = await reconciler.runOnce({ updatedBefore: "2026-10-03T00:05:00.000Z", limit: 10 });
  assert.deepEqual(result, { candidates: 1, recovered: 0, retryable: 1, quarantined: 0, unresolved: 0 });
  assert.deepEqual(transitions, [`retry:${replicaId}:PROVIDER_NOT_COMMITTED`]);
});

test("ambiguous evidence is quarantined and evidence transport failure leaves claim untouched", async () => {
  const transitions: string[] = [];
  const candidates = [
    candidate,
    { ...candidate, replicaId: "33333333-3333-4333-8333-333333333333", replicaIndex: 2 },
  ];
  let calls = 0;
  const reconciler = new ReplicaRepairReconciler(
    {
      async listStaleClaims() { return candidates; },
      async markRetryable(id, code) { transitions.push(`retry:${id}:${code}`); },
      async quarantine(id, code) { transitions.push(`quarantine:${id}:${code}`); },
    },
    {
      async stageChunks() { throw new Error("MUST_NOT_RUN"); },
      async markHealthy() { throw new Error("MUST_NOT_RUN"); },
    },
    {
      async resolve() {
        calls++;
        if (calls === 1) return { status: "ambiguous" as const, code: "COPY_OUTCOME_UNKNOWN" };
        throw new Error("EVIDENCE_PROVIDER_UNAVAILABLE");
      },
    },
  );
  const result = await reconciler.runOnce({ updatedBefore: "2026-10-03T00:05:00.000Z", limit: 10 });
  assert.deepEqual(result, { candidates: 2, recovered: 0, retryable: 0, quarantined: 1, unresolved: 1 });
  assert.deepEqual(transitions, [`quarantine:${replicaId}:COPY_OUTCOME_UNKNOWN`]);
});

test("committed evidence whose metadata cannot be persisted is quarantined", async () => {
  const transitions: string[] = [];
  const reconciler = new ReplicaRepairReconciler(
    {
      async listStaleClaims() { return [candidate]; },
      async markRetryable() {},
      async quarantine(id, code) { transitions.push(`quarantine:${id}:${code}`); },
    },
    {
      async stageChunks() { throw new Error("POSTGRES_UNKNOWN"); },
      async markHealthy() { return healthyRecord(); },
    },
    { async resolve() { return { status: "committed" as const, chunks: [chunk] }; } },
  );
  const result = await reconciler.runOnce({ updatedBefore: "2026-10-03T00:05:00.000Z", limit: 10 });
  assert.equal(result.quarantined, 1);
  assert.deepEqual(transitions, [`quarantine:${replicaId}:REPLICA_REPAIR_EVIDENCE_COMMIT_FAILED`]);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  ReplicaPhysicalRepairError,
  VNextReplicaRepairWorker,
} from "./vnext-replica-repair-worker";

const replicaId = "22222222-2222-4222-8222-222222222222";
const objectId = "11111111-1111-4111-8111-111111111111";
const updatedAt = "2026-10-03T00:00:00.000Z";

function candidate() {
  return {
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    targetClass: "REPLICA",
    updatedAt,
  };
}

function chunk() {
  return {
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
}

function healthyRecord() {
  return {
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    state: "HEALTHY" as const,
    targetClass: "REPLICA",
    createdAt: updatedAt,
    verifiedAt: updatedAt,
    updatedAt,
  };
}

const options = {
  intervalMs: 1000,
  minimumDegradedAgeMs: 5000,
  batchLimit: 10,
  now: () => Date.parse("2026-10-03T00:01:00.000Z"),
};

test("repair worker atomically claims, materializes, stages and verifies one replica", async () => {
  const calls: string[] = [];
  const worker = new VNextReplicaRepairWorker(
    {
      async listCandidates(input) {
        calls.push(`list:${input.updatedBefore}:${input.limit}`);
        return [candidate()];
      },
      async claim(id) { calls.push(`claim:${id}`); return candidate(); },
      async markRetryable() { calls.push("retryable"); },
      async quarantine() { calls.push("quarantine"); },
    },
    {
      async stageChunks(id, chunks) { calls.push(`stage:${id}:${chunks.length}`); return chunks.length; },
      async markHealthy(id) { calls.push(`healthy:${id}`); return healthyRecord(); },
    },
    {
      async materialize({ replica }) {
        calls.push(`materialize:${replica.replicaId}`);
        return [chunk()];
      },
    },
    options,
  );

  const result = await worker.runCycle();
  assert.deepEqual(result, {
    status: "ran",
    cutoff: "2026-10-03T00:00:55.000Z",
    candidates: 1,
    repaired: 1,
    retryable: 0,
    quarantined: 0,
    skippedClaimed: 0,
  });
  assert.deepEqual(calls, [
    "list:2026-10-03T00:00:55.000Z:10",
    `claim:${replicaId}`,
    `materialize:${replicaId}`,
    `stage:${replicaId}:1`,
    `healthy:${replicaId}`,
  ]);
});

test("lost atomic claim skips physical repair instead of duplicating work", async () => {
  let materializeCalls = 0;
  const worker = new VNextReplicaRepairWorker(
    {
      async listCandidates() { return [candidate()]; },
      async claim() { return null; },
      async markRetryable() {},
      async quarantine() {},
    },
    {
      async stageChunks() { throw new Error("MUST_NOT_RUN"); },
      async markHealthy() { throw new Error("MUST_NOT_RUN"); },
    },
    {
      async materialize() { materializeCalls++; return [chunk()]; },
    },
    options,
  );
  const result = await worker.runCycle();
  assert.equal(result.status, "ran");
  if (result.status === "ran") assert.equal(result.skippedClaimed, 1);
  assert.equal(materializeCalls, 0);
});

test("only explicit NOT_COMMITTED materializer failures return to retryable DEGRADED", async () => {
  const transitions: string[] = [];
  const worker = new VNextReplicaRepairWorker(
    {
      async listCandidates() { return [candidate()]; },
      async claim() { return candidate(); },
      async markRetryable(id, code) { transitions.push(`retry:${id}:${code}`); },
      async quarantine(id, code) { transitions.push(`quarantine:${id}:${code}`); },
    },
    {
      async stageChunks() { throw new Error("MUST_NOT_RUN"); },
      async markHealthy() { throw new Error("MUST_NOT_RUN"); },
    },
    {
      async materialize() {
        throw new ReplicaPhysicalRepairError("REPLICA_TARGET_UNAVAILABLE", "NOT_COMMITTED");
      },
    },
    options,
  );
  const result = await worker.runCycle();
  assert.equal(result.status, "ran");
  if (result.status === "ran") {
    assert.equal(result.retryable, 1);
    assert.equal(result.quarantined, 0);
  }
  assert.deepEqual(transitions, [`retry:${replicaId}:REPLICA_TARGET_UNAVAILABLE`]);
});

test("ambiguous physical outcome and post-copy metadata failure quarantine instead of blind retry", async () => {
  for (const mode of ["physical", "metadata"] as const) {
    const transitions: string[] = [];
    const worker = new VNextReplicaRepairWorker(
      {
        async listCandidates() { return [candidate()]; },
        async claim() { return candidate(); },
        async markRetryable(id, code) { transitions.push(`retry:${id}:${code}`); },
        async quarantine(id, code) { transitions.push(`quarantine:${id}:${code}`); },
      },
      {
        async stageChunks() {
          if (mode === "metadata") throw new Error("POSTGRES_WRITE_UNKNOWN");
          return 1;
        },
        async markHealthy() { return healthyRecord(); },
      },
      {
        async materialize() {
          if (mode === "physical") throw new Error("PROVIDER_TIMEOUT");
          return [chunk()];
        },
      },
      options,
    );
    const result = await worker.runCycle();
    assert.equal(result.status, "ran");
    if (result.status === "ran") {
      assert.equal(result.retryable, 0);
      assert.equal(result.quarantined, 1);
    }
    assert.deepEqual(
      transitions,
      [mode === "physical"
        ? `quarantine:${replicaId}:REPLICA_REPAIR_UNRESOLVED`
        : `quarantine:${replicaId}:REPLICA_REPAIR_METADATA_UNRESOLVED`],
    );
  }
});

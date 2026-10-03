import test from "node:test";
import assert from "node:assert/strict";
import { ReplicaPhysicalRepairError, VNextReplicaRepairWorker } from "./vnext-replica-repair-worker";
const replicaId="22222222-2222-4222-8222-222222222222", objectId="11111111-1111-4111-8111-111111111111", updatedAt="2026-10-03T00:00:00.000Z";
const targetGroupId="44444444-4444-4444-8444-444444444444";
function candidate(){return{replicaId,objectId,version:1,replicaIndex:1,targetClass:"REPLICA",repairGeneration:0,updatedAt};}
function chunk(){return{index:1,bytes:3,sha256:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",locator:{providerId:"hosted",botSlotId:"bot-b",chatId:"-1002",messageId:10,fileId:"replica-file"}};}
function healthyRecord(){return{replicaId,objectId,version:1,replicaIndex:1,state:"HEALTHY" as const,targetClass:"REPLICA",createdAt:updatedAt,verifiedAt:updatedAt,updatedAt};}
const options={intervalMs:1000,minimumDegradedAgeMs:5000,batchLimit:10,now:()=>Date.parse("2026-10-03T00:01:00.000Z")};
test("repair worker atomically claims, materializes, stages and verifies one replica",async()=>{const calls:string[]=[];const worker=new VNextReplicaRepairWorker({async listCandidates(input){calls.push(`list:${input.updatedBefore}:${input.limit}`);return[candidate()];},async claim(id){calls.push(`claim:${id}`);return candidate();},async markRetryable(){calls.push("retryable");},async quarantine(){calls.push("quarantine");}},{async stageChunks(id,chunks){calls.push(`stage:${id}:${chunks.length}`);return chunks.length;},async markHealthy(id){calls.push(`healthy:${id}`);return healthyRecord();}},{async materialize({replica}){calls.push(`materialize:${replica.replicaId}`);return[chunk()];}},options);const result=await worker.runCycle();assert.deepEqual(result,{status:"ran",cutoff:"2026-10-03T00:00:55.000Z",candidates:1,repaired:1,retryable:0,quarantined:0,skippedClaimed:0});assert.deepEqual(calls,["list:2026-10-03T00:00:55.000Z:10",`claim:${replicaId}`,`materialize:${replicaId}`,`stage:${replicaId}:1`,`healthy:${replicaId}`]);});
test("lost atomic claim skips physical repair instead of duplicating work",async()=>{let materializeCalls=0;const worker=new VNextReplicaRepairWorker({async listCandidates(){return[candidate()];},async claim(){return null;},async markRetryable(){},async quarantine(){}},{async stageChunks(){throw new Error("MUST_NOT_RUN");},async markHealthy(){throw new Error("MUST_NOT_RUN");}},{async materialize(){materializeCalls++;return[chunk()];}},options);const result=await worker.runCycle();assert.equal(result.status,"ran");if(result.status==="ran")assert.equal(result.skippedClaimed,1);assert.equal(materializeCalls,0);});
test("only explicit NOT_COMMITTED materializer failures return to retryable DEGRADED",async()=>{const transitions:string[]=[];const worker=new VNextReplicaRepairWorker({async listCandidates(){return[candidate()];},async claim(){return candidate();},async markRetryable(id,code){transitions.push(`retry:${id}:${code}`);},async quarantine(id,code){transitions.push(`quarantine:${id}:${code}`);}},{async stageChunks(){throw new Error("MUST_NOT_RUN");},async markHealthy(){throw new Error("MUST_NOT_RUN");}},{async materialize(){throw new ReplicaPhysicalRepairError("REPLICA_TARGET_UNAVAILABLE","NOT_COMMITTED");}},options);const result=await worker.runCycle();assert.equal(result.status,"ran");if(result.status==="ran"){assert.equal(result.retryable,1);assert.equal(result.quarantined,0);}assert.deepEqual(transitions,[`retry:${replicaId}:REPLICA_TARGET_UNAVAILABLE`]);});
test("ambiguous physical outcome and post-copy metadata failure quarantine instead of blind retry",async()=>{for(const mode of["physical","metadata"] as const){const transitions:string[]=[];const worker=new VNextReplicaRepairWorker({async listCandidates(){return[candidate()];},async claim(){return candidate();},async markRetryable(id,code){transitions.push(`retry:${id}:${code}`);},async quarantine(id,code){transitions.push(`quarantine:${id}:${code}`);}},{async stageChunks(){if(mode==="metadata")throw new Error("POSTGRES_WRITE_UNKNOWN");return 1;},async markHealthy(){return healthyRecord();}},{async materialize(){if(mode==="physical")throw new Error("PROVIDER_TIMEOUT");return[chunk()];}},options);const result=await worker.runCycle();assert.equal(result.status,"ran");if(result.status==="ran"){assert.equal(result.retryable,0);assert.equal(result.quarantined,1);}assert.deepEqual(transitions,[mode==="physical"?`quarantine:${replicaId}:REPLICA_REPAIR_UNRESOLVED`:`quarantine:${replicaId}:REPLICA_REPAIR_METADATA_UNRESOLVED`]);}});

import { TelegramReplicaRepairMaterializer } from "../providers/telegram/replica-repair-materializer";

test("Telegram repair materializer journals target snapshot before upload and persists receipt immediately", async () => {
  const order: string[] = [];
  let state: "REQUESTED" | "COMMITTED" = "REQUESTED";
  const attempt = {
    attemptId: "33333333-3333-4333-8333-333333333333",
    replicaId,
    repairGeneration: 0,
    chunkIndex: 1,
    bytes: 3,
    sha256: chunk().sha256,
    targetGroupId,
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageThreadId: 12,
    state,
    attemptCount: 1,
    createdAt: updatedAt,
    updatedAt,
  };
  const materializer = new TelegramReplicaRepairMaterializer(
    { async load() { return [{ ...chunk(), locator: { ...chunk().locator, botSlotId: "bot-a", chatId: "-1001", messageThreadId: 11, fileId: "primary-file" } }]; } },
    {
      async resolve(locator) {
        return {
          async download(fileId) {
            order.push(`download:${locator.botSlotId}:${fileId}`);
            return Buffer.from("abc");
          },
        };
      },
    },
    {
      async select() {
        order.push("target-select");
        return {
          groupId: targetGroupId,
          providerId: "hosted",
          botSlotId: "bot-b",
          chatId: "-1002",
          messageThreadId: 12,
          transport: {
            async upload() {
              order.push("upload");
              return {
                providerId: "hosted",
                botSlotId: "bot-b",
                chatId: "-1002",
                messageThreadId: 12,
                messageId: 40,
                fileId: "replica-file",
              };
            },
          },
        };
      },
      async resolve() { throw new Error("MUST_NOT_RUN"); },
    },
    {
      async getChunk() { return null; },
      async begin(input) {
        order.push(`journal-begin:${input.targetGroupId}`);
        return { uploadAllowed: true, attempt: { ...attempt } };
      },
      async retryNotCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordNotCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordAmbiguous() { throw new Error("MUST_NOT_RUN"); },
      async recordCommitted(_id, locator) {
        order.push("journal-committed");
        state = "COMMITTED";
        return { ...attempt, state, locator };
      },
    },
  );

  const repaired = await materializer.materialize({ replica: candidate() });
  assert.equal(repaired.length, 1);
  assert.equal(repaired[0].locator.fileId, "replica-file");
  assert.deepEqual(order, [
    "download:bot-a:primary-file",
    "target-select",
    `journal-begin:${targetGroupId}`,
    "upload",
    "journal-committed",
  ]);
});

test("Telegram repair materializer never recopies an unresolved REQUESTED attempt", async () => {
  let uploadCalls = 0;
  const unresolvedAttempt = {
    attemptId: "33333333-3333-4333-8333-333333333333",
    replicaId,
    repairGeneration: 0,
    chunkIndex: 1,
    bytes: 3,
    sha256: chunk().sha256,
    targetGroupId,
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageThreadId: 12,
    state: "REQUESTED" as const,
    attemptCount: 1,
    createdAt: updatedAt,
    updatedAt,
  };
  const materializer = new TelegramReplicaRepairMaterializer(
    { async load() { return [{ ...chunk(), locator: { ...chunk().locator, botSlotId: "bot-a", fileId: "primary-file" } }]; } },
    { async resolve() { return { async download() { return Buffer.from("abc"); } }; } },
    {
      async select() { throw new Error("MUST_NOT_RUN"); },
      async resolve() {
        return { async upload() { uploadCalls++; throw new Error("MUST_NOT_RUN"); } };
      },
    },
    {
      async getChunk() { return unresolvedAttempt; },
      async begin() { throw new Error("MUST_NOT_RUN"); },
      async retryNotCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordNotCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordAmbiguous() { throw new Error("MUST_NOT_RUN"); },
    },
  );

  await assert.rejects(
    materializer.materialize({ replica: candidate() }),
    (error: unknown) => error instanceof ReplicaPhysicalRepairError
      && error.code === "REPLICA_REPAIR_PRIOR_ATTEMPT_UNRESOLVED"
      && error.certainty === "AMBIGUOUS",
  );
  assert.equal(uploadCalls, 0);
});

test("Telegram repair materializer retries only against the journal-pinned target snapshot", async () => {
  const seen: string[] = [];
  const prior = {
    attemptId: "33333333-3333-4333-8333-333333333333",
    replicaId,
    repairGeneration: 0,
    chunkIndex: 1,
    bytes: 3,
    sha256: chunk().sha256,
    targetGroupId,
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageThreadId: 12,
    state: "NOT_COMMITTED" as const,
    attemptCount: 1,
    createdAt: updatedAt,
    updatedAt,
  };
  const materializer = new TelegramReplicaRepairMaterializer(
    { async load() { return [{ ...chunk(), locator: { ...chunk().locator, botSlotId: "bot-a", chatId: "-1001", messageThreadId: 11, fileId: "primary-file" } }]; } },
    { async resolve() { return { async download() { return Buffer.from("abc"); } }; } },
    {
      async select() { throw new Error("MUST_NOT_RUN"); },
      async resolve(input) {
        seen.push(`${input.targetGroupId}:${input.botSlotId}:${input.chatId}:${input.messageThreadId}:${input.bytes}`);
        return { async upload() { return { providerId: "hosted", botSlotId: "bot-b", chatId: "-1002", messageThreadId: 12, messageId: 41, fileId: "replica-file-2" }; } };
      },
    },
    {
      async getChunk() { return prior; },
      async begin() { throw new Error("MUST_NOT_RUN"); },
      async retryNotCommitted() { return { uploadAllowed: true, attempt: { ...prior, state: "REQUESTED" as const, attemptCount: 2 } }; },
      async recordNotCommitted() { throw new Error("MUST_NOT_RUN"); },
      async recordAmbiguous() { throw new Error("MUST_NOT_RUN"); },
      async recordCommitted(_id, locator) { return { ...prior, state: "COMMITTED" as const, attemptCount: 2, locator }; },
    },
  );
  const repaired = await materializer.materialize({ replica: candidate() });
  assert.equal(repaired[0].locator.fileId, "replica-file-2");
  assert.deepEqual(seen, [`${targetGroupId}:bot-b:-1002:12:3`]);
});

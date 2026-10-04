import test from "node:test";
import assert from "node:assert/strict";
import { ReplicaRepairReconciler } from "./replica-repair-reconciler";
const replicaId="22222222-2222-4222-8222-222222222222", objectId="11111111-1111-4111-8111-111111111111";
const targetGroupId="44444444-4444-4444-8444-444444444444";
const candidate={replicaId,objectId,version:1,replicaIndex:1,targetClass:"REPLICA",repairGeneration:0,updatedAt:"2026-10-03T00:00:00.000Z"};
const chunk={index:1,bytes:3,sha256:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",locator:{providerId:"hosted",botSlotId:"bot-b",chatId:"-1002",messageId:10,fileId:"replica-file"}};
function healthyRecord(){return{replicaId,objectId,version:1,replicaIndex:1,state:"HEALTHY" as const,targetClass:"REPLICA",createdAt:candidate.updatedAt,verifiedAt:candidate.updatedAt,updatedAt:candidate.updatedAt};}
test("stale repair with committed evidence is finalized without another physical copy",async()=>{const calls:string[]=[];const r=new ReplicaRepairReconciler({async listStaleClaims(){return[candidate];},async markRetryable(){calls.push("retryable");},async quarantine(){calls.push("quarantine");}},{async stageChunks(id,chunks){calls.push(`stage:${id}:${chunks.length}`);return chunks.length;},async markHealthy(id){calls.push(`healthy:${id}`);return healthyRecord();}},{async resolve({replica}){calls.push(`evidence:${replica.replicaId}`);return{status:"committed" as const,chunks:[chunk]};}});const result=await r.runOnce({updatedBefore:"2026-10-03T00:05:00.000Z",limit:10});assert.deepEqual(result,{candidates:1,recovered:1,retryable:0,quarantined:0,unresolved:0});assert.deepEqual(calls,[`evidence:${replicaId}`,`stage:${replicaId}:1`,`healthy:${replicaId}`]);});
test("only proven NOT_COMMITTED stale repair returns to retryable queue",async()=>{const t:string[]=[];const r=new ReplicaRepairReconciler({async listStaleClaims(){return[candidate];},async markRetryable(id,code){t.push(`retry:${id}:${code}`);},async quarantine(id,code){t.push(`quarantine:${id}:${code}`);}},{async stageChunks(){throw new Error("MUST_NOT_RUN");},async markHealthy(){throw new Error("MUST_NOT_RUN");}},{async resolve(){return{status:"not_committed" as const,code:"PROVIDER_NOT_COMMITTED"};}});assert.deepEqual(await r.runOnce({updatedBefore:"2026-10-03T00:05:00.000Z",limit:10}),{candidates:1,recovered:0,retryable:1,quarantined:0,unresolved:0});assert.deepEqual(t,[`retry:${replicaId}:PROVIDER_NOT_COMMITTED`]);});
test("ambiguous evidence is quarantined and evidence transport failure leaves claim untouched",async()=>{const t:string[]=[];const candidates=[candidate,{...candidate,replicaId:"33333333-3333-4333-8333-333333333333",replicaIndex:2}];let calls=0;const r=new ReplicaRepairReconciler({async listStaleClaims(){return candidates;},async markRetryable(id,code){t.push(`retry:${id}:${code}`);},async quarantine(id,code){t.push(`quarantine:${id}:${code}`);}},{async stageChunks(){throw new Error("MUST_NOT_RUN");},async markHealthy(){throw new Error("MUST_NOT_RUN");}},{async resolve(){calls++;if(calls===1)return{status:"ambiguous" as const,code:"COPY_OUTCOME_UNKNOWN"};throw new Error("EVIDENCE_PROVIDER_UNAVAILABLE");}});assert.deepEqual(await r.runOnce({updatedBefore:"2026-10-03T00:05:00.000Z",limit:10}),{candidates:2,recovered:0,retryable:0,quarantined:1,unresolved:1});assert.deepEqual(t,[`quarantine:${replicaId}:COPY_OUTCOME_UNKNOWN`]);});
test("committed evidence whose metadata cannot be persisted is quarantined",async()=>{const t:string[]=[];const r=new ReplicaRepairReconciler({async listStaleClaims(){return[candidate];},async markRetryable(){},async quarantine(id,code){t.push(`quarantine:${id}:${code}`);}},{async stageChunks(){throw new Error("POSTGRES_UNKNOWN");},async markHealthy(){return healthyRecord();}},{async resolve(){return{status:"committed" as const,chunks:[chunk]};}});const result=await r.runOnce({updatedBefore:"2026-10-03T00:05:00.000Z",limit:10});assert.equal(result.quarantined,1);assert.deepEqual(t,[`quarantine:${replicaId}:REPLICA_REPAIR_EVIDENCE_COMMIT_FAILED`]);});

import { JournalReplicaRepairEvidenceResolver } from "./replica-repair-journal-evidence";

test("journal evidence resolver verifies committed Telegram bytes before recovery", async () => {
  const resolver = new JournalReplicaRepairEvidenceResolver(
    {
      async inspect() {
        return {
          expectedChunks: 1,
          attempts: [{
            attemptId: "33333333-3333-4333-8333-333333333333",
            replicaId,
            repairGeneration: 0,
            chunkIndex: 1,
            bytes: 3,
            sha256: chunk.sha256,
            targetGroupId,
            providerId: "hosted",
            botSlotId: "bot-b",
            chatId: "-1002",
            messageThreadId: 12,
            state: "COMMITTED" as const,
            attemptCount: 1,
            locator: { ...chunk.locator, messageThreadId: 12 },
            createdAt: candidate.updatedAt,
            updatedAt: candidate.updatedAt,
          }],
        };
      },
    },
    {
      async resolve(locator) {
        assert.equal(locator.fileId, "replica-file");
        return { async download() { return Buffer.from("abc"); } };
      },
    },
  );
  const result = await resolver.resolve({ replica: candidate });
  assert.equal(result.status, "committed");
  if (result.status === "committed") assert.equal(result.chunks[0].locator.fileId, "replica-file");
});

test("journal evidence resolver treats missing current-generation chunks as proven not committed", async () => {
  const resolver = new JournalReplicaRepairEvidenceResolver(
    { async inspect() { return { expectedChunks: 1, attempts: [] }; } },
    { async resolve() { throw new Error("MUST_NOT_RUN"); } },
  );
  assert.deepEqual(await resolver.resolve({ replica: candidate }), {
    status: "not_committed",
    code: "REPLICA_REPAIR_NOT_COMMITTED",
  });
});

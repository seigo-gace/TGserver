import { createHash } from "crypto";
import { TelegramLocator } from "../../control/operation-ledger";
import { ProviderDeliveryError } from "../provider-errors";
import { TelegramBotApiHttpError, TelegramBotApiTransportError } from "./hosted-bot-api-sender-factory";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { ObjectLocatorTransportResolver } from "../../runtime/vnext-object-read-coordinator";
import { ReplicaPhysicalMaterializer, ReplicaPhysicalRepairError } from "../../runtime/vnext-replica-repair-worker";
import { ReplicaRepairCandidate } from "../../storage/postgres-object-replica-repair-queue";
import { PostgresReplicaRepairAttemptJournal, ReplicaRepairAttempt, ReplicaRepairAttemptStart } from "../../storage/postgres-replica-repair-attempt-journal";
import { PostgresReplicaRepairCanonicalSource } from "../../storage/postgres-replica-repair-canonical-source";
import { VNextManifestChunk } from "../../storage/vnext-object-manifest";

export type TelegramReplicaRepairUploadTarget={groupId:string;providerId:string;botSlotId:string;chatId:string;messageThreadId:number;transport:Pick<HostedTelegramObjectTransport,"upload">};
export interface TelegramReplicaRepairTargetResolver{
 select(input:{replica:ReplicaRepairCandidate;chunk:VNextManifestChunk}):Promise<TelegramReplicaRepairUploadTarget>;
 resolve(input:{replica:ReplicaRepairCandidate;targetGroupId:string;providerId:string;botSlotId:string;chatId:string;messageThreadId:number;bytes:number}):Promise<Pick<HostedTelegramObjectTransport,"upload">>;
}
type CanonicalSource=Pick<PostgresReplicaRepairCanonicalSource,"load">;
type RepairJournal=Pick<PostgresReplicaRepairAttemptJournal,"getChunk"|"begin"|"retryNotCommitted"|"recordCommitted"|"recordNotCommitted"|"recordAmbiguous">;
type UploadFailure={code:string;certainty:"NOT_COMMITTED"|"AMBIGUOUS"};
function digest(b:Buffer):string{return createHash("sha256").update(b).digest("hex");}
function failure(e:unknown):UploadFailure{if(e instanceof ProviderDeliveryError)return{code:e.code,certainty:e.certainty};if(e instanceof TelegramBotApiHttpError){const s=e.response.statusCode;return{code:`TELEGRAM_HTTP_${s}`,certainty:s>=500?"AMBIGUOUS":"NOT_COMMITTED"};}if(e instanceof TelegramBotApiTransportError)return{code:e.code,certainty:"AMBIGUOUS"};return{code:"REPLICA_REPAIR_UPLOAD_OUTCOME_UNKNOWN",certainty:"AMBIGUOUS"};}
function locator(a:ReplicaRepairAttempt):TelegramLocator{if(a.state!=="COMMITTED"||!a.locator)throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_COMMITTED_LOCATOR_MISSING","AMBIGUOUS");return{...a.locator};}
function chunkWithLocator(c:VNextManifestChunk,l:TelegramLocator):VNextManifestChunk{return{index:c.index,bytes:c.bytes,sha256:c.sha256,locator:{providerId:l.providerId,botSlotId:l.botSlotId,chatId:l.chatId,...(l.messageThreadId===undefined?{}:{messageThreadId:l.messageThreadId}),messageId:l.messageId,...(l.fileId===undefined?{}:{fileId:l.fileId}),...(l.fileUniqueId===undefined?{}:{fileUniqueId:l.fileUniqueId})}};}

export class TelegramReplicaRepairMaterializer implements ReplicaPhysicalMaterializer{
 constructor(private readonly source:CanonicalSource,private readonly downloads:ObjectLocatorTransportResolver,private readonly targets:TelegramReplicaRepairTargetResolver,private readonly journal:RepairJournal){}
 private async verifiedDownload(c:VNextManifestChunk,l:TelegramLocator,code:string,certainty:"NOT_COMMITTED"|"AMBIGUOUS"):Promise<Buffer>{const f=l.fileId?.trim();if(!f)throw new ReplicaPhysicalRepairError(code,certainty);try{const t=await this.downloads.resolve(l);const b=await t.download(f);if(!Buffer.isBuffer(b)||b.length!==c.bytes||digest(b)!==c.sha256)throw new Error("INTEGRITY");return Buffer.from(b);}catch{throw new ReplicaPhysicalRepairError(code,certainty);}}
 private async verifyCommitted(c:VNextManifestChunk,a:ReplicaRepairAttempt):Promise<VNextManifestChunk>{const l=locator(a);await this.verifiedDownload(c,l,"REPLICA_REPAIR_COMMITTED_EVIDENCE_INVALID","AMBIGUOUS");return chunkWithLocator(c,l);}
 private unresolved(code:string):never{throw new ReplicaPhysicalRepairError(code,"AMBIGUOUS");}
 private async restart(replica:ReplicaRepairCandidate,c:VNextManifestChunk,a:ReplicaRepairAttempt):Promise<{started:ReplicaRepairAttemptStart;transport:Pick<HostedTelegramObjectTransport,"upload">}>{if(a.state==="REQUESTED"||a.state==="AMBIGUOUS")this.unresolved("REPLICA_REPAIR_PRIOR_ATTEMPT_UNRESOLVED");if(a.state!=="NOT_COMMITTED")this.unresolved("REPLICA_REPAIR_PRIOR_ATTEMPT_STATE_INVALID");let transport;try{transport=await this.targets.resolve({replica,targetGroupId:a.targetGroupId,providerId:a.providerId,botSlotId:a.botSlotId,chatId:a.chatId,messageThreadId:a.messageThreadId,bytes:c.bytes});}catch{throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_TARGET_RESOLUTION_FAILED","NOT_COMMITTED");}const started=await this.journal.retryNotCommitted(a.attemptId);if(!started.uploadAllowed)this.unresolved("REPLICA_REPAIR_RETRY_CLAIM_UNRESOLVED");return{started,transport};}
 async materialize(input:{replica:ReplicaRepairCandidate}):Promise<readonly VNextManifestChunk[]>{
  let canonical:readonly VNextManifestChunk[];try{canonical=await this.source.load(input.replica);}catch{throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_SOURCE_METADATA_FAILED","NOT_COMMITTED");}
  const out:VNextManifestChunk[]=[];
  for(const c of canonical){const existing=await this.journal.getChunk({replicaId:input.replica.replicaId,repairGeneration:input.replica.repairGeneration,chunkIndex:c.index});if(existing?.state==="COMMITTED"){out.push(await this.verifyCommitted(c,existing));continue;}
   const sourceLocator:TelegramLocator={providerId:c.locator.providerId,botSlotId:c.locator.botSlotId,chatId:c.locator.chatId,...(c.locator.messageThreadId===undefined?{}:{messageThreadId:c.locator.messageThreadId}),messageId:c.locator.messageId,...(c.locator.fileId===undefined?{}:{fileId:c.locator.fileId}),...(c.locator.fileUniqueId===undefined?{}:{fileUniqueId:c.locator.fileUniqueId})};
   const bytes=await this.verifiedDownload(c,sourceLocator,"REPLICA_REPAIR_SOURCE_READ_FAILED","NOT_COMMITTED"); let started:ReplicaRepairAttemptStart;let transport:Pick<HostedTelegramObjectTransport,"upload">;
   if(existing){({started,transport}=await this.restart(input.replica,c,existing));}else{let target:TelegramReplicaRepairUploadTarget;try{target=await this.targets.select({replica:input.replica,chunk:c});}catch{throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_TARGET_SELECTION_FAILED","NOT_COMMITTED");}started=await this.journal.begin({replicaId:input.replica.replicaId,repairGeneration:input.replica.repairGeneration,chunkIndex:c.index,bytes:c.bytes,sha256:c.sha256,targetGroupId:target.groupId,providerId:target.providerId,botSlotId:target.botSlotId,chatId:target.chatId,messageThreadId:target.messageThreadId});if(!started.uploadAllowed){if(started.attempt.state==="COMMITTED"){out.push(await this.verifyCommitted(c,started.attempt));continue;}if(started.attempt.state==="NOT_COMMITTED")({started,transport}=await this.restart(input.replica,c,started.attempt));else this.unresolved("REPLICA_REPAIR_ATTEMPT_UNRESOLVED");}else transport=target.transport;}
   let l:TelegramLocator;try{l=await transport.upload({chatId:started.attempt.chatId,topicId:started.attempt.messageThreadId,bytes,fileName:`tgs-repair-${input.replica.replicaId}-g${input.replica.repairGeneration}-c${c.index}.bin`,contentType:"application/octet-stream"});}catch(e){const f=failure(e);if(f.certainty==="NOT_COMMITTED")await this.journal.recordNotCommitted(started.attempt.attemptId,f.code);else await this.journal.recordAmbiguous(started.attempt.attemptId,f.code);throw new ReplicaPhysicalRepairError(f.code,f.certainty);}
   if(!l.fileId?.trim()){await this.journal.recordAmbiguous(started.attempt.attemptId,"REPLICA_REPAIR_UPLOAD_FILE_ID_MISSING");throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_UPLOAD_FILE_ID_MISSING","AMBIGUOUS");}
   let committed:ReplicaRepairAttempt;try{committed=await this.journal.recordCommitted(started.attempt.attemptId,l);}catch{throw new ReplicaPhysicalRepairError("REPLICA_REPAIR_RECEIPT_PERSIST_UNRESOLVED","AMBIGUOUS");}out.push(chunkWithLocator(c,locator(committed)));
  }
  return out;
 }
}

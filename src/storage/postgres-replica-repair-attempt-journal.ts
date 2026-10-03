import { randomUUID } from "crypto";
import { normalizeTelegramLocator, TelegramLocator } from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ReplicaRepairAttemptState = "REQUESTED" | "NOT_COMMITTED" | "COMMITTED" | "AMBIGUOUS";
export type ReplicaRepairAttempt = {
  attemptId: string; replicaId: string; repairGeneration: number; chunkIndex: number;
  bytes: number; sha256: string; targetGroupId: string; providerId: string; botSlotId: string; chatId: string;
  messageThreadId: number; state: ReplicaRepairAttemptState; attemptCount: number;
  locator?: TelegramLocator; lastErrorCode?: string; createdAt: string; updatedAt: string;
};
export type BeginReplicaRepairAttemptInput = {
  attemptId?: string; replicaId: string; repairGeneration: number; chunkIndex: number; bytes: number;
  sha256: string; targetGroupId: string; providerId: string; botSlotId: string; chatId: string; messageThreadId: number;
};
export type ReplicaRepairAttemptStart = { uploadAllowed: boolean; attempt: ReplicaRepairAttempt };
export type ReplicaRepairAttemptEvidence = { expectedChunks: number; attempts: readonly ReplicaRepairAttempt[] };
export class ReplicaRepairAttemptJournalError extends Error {
  constructor(public readonly code: string) { super(code); this.name = "ReplicaRepairAttemptJournalError"; }
}
type Row = Record<string, unknown>;
const STATES = new Set<ReplicaRepairAttemptState>(["REQUESTED", "NOT_COMMITTED", "COMMITTED", "AMBIGUOUS"]);
const SELECT_COLUMNS = `attempt_id, replica_id, repair_generation, chunk_index, bytes, sha256,
 target_group_id, provider_id, bot_slot_id, chat_id, message_thread_id, state, attempt_count,
 message_id, telegram_file_id, telegram_file_unique_id, last_error_code, created_at, updated_at`;
function text(v: unknown, code: string): string { if (typeof v !== "string" || !v.trim()) throw new ReplicaRepairAttemptJournalError(code); return v.trim(); }
function optionalText(v: unknown): string | undefined { return typeof v === "string" && v.trim() ? v.trim() : undefined; }
function uuid(v: unknown, code: string): string { const n=text(v,code).toLowerCase(); if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(n)) throw new ReplicaRepairAttemptJournalError(code); return n; }
function positiveInt(v: unknown, code: string): number { const n=Number(v); if(!Number.isSafeInteger(n)||n<=0) throw new ReplicaRepairAttemptJournalError(code); return n; }
function nonNegativeInt(v: unknown, code: string): number { const n=Number(v); if(!Number.isSafeInteger(n)||n<0) throw new ReplicaRepairAttemptJournalError(code); return n; }
function hash(v: unknown): string { const n=text(v,"REPLICA_REPAIR_CHUNK_SHA256_INVALID").toLowerCase(); if(!/^[a-f0-9]{64}$/.test(n)) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_CHUNK_SHA256_INVALID"); return n; }
function iso(v: unknown, code: string): string { const d=v instanceof Date?v:new Date(String(v??"")); if(Number.isNaN(d.getTime())) throw new ReplicaRepairAttemptJournalError(code); return d.toISOString(); }
function errorCode(v: unknown): string { const n=text(v,"REPLICA_REPAIR_ATTEMPT_ERROR_REQUIRED"); if(!/^[A-Z][A-Z0-9_:-]{2,127}$/.test(n)) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_ERROR_INVALID"); return n; }
function state(v: unknown): ReplicaRepairAttemptState { const n=text(v,"REPLICA_REPAIR_ATTEMPT_STATE_INVALID") as ReplicaRepairAttemptState; if(!STATES.has(n)) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_STATE_INVALID"); return n; }
function attemptFromRow(row: Row): ReplicaRepairAttempt {
  const targetGroupId=uuid(row.target_group_id,"REPLICA_REPAIR_TARGET_GROUP_ID_INVALID");
  const providerId=text(row.provider_id,"REPLICA_REPAIR_PROVIDER_ID_INVALID");
  const botSlotId=text(row.bot_slot_id,"REPLICA_REPAIR_BOT_SLOT_ID_INVALID");
  const chatId=text(row.chat_id,"REPLICA_REPAIR_CHAT_ID_INVALID");
  const messageThreadId=positiveInt(row.message_thread_id,"REPLICA_REPAIR_THREAD_ID_INVALID");
  const attemptState=state(row.state);
  const messageId=row.message_id===null||row.message_id===undefined?undefined:positiveInt(row.message_id,"REPLICA_REPAIR_MESSAGE_ID_INVALID");
  const locator=messageId===undefined?undefined:normalizeTelegramLocator({providerId,botSlotId,chatId,messageThreadId,messageId,
    ...(optionalText(row.telegram_file_id)?{fileId:optionalText(row.telegram_file_id)}:{}),
    ...(optionalText(row.telegram_file_unique_id)?{fileUniqueId:optionalText(row.telegram_file_unique_id)}:{})});
  if(attemptState==="COMMITTED"&&!locator) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_COMMITTED_LOCATOR_MISSING");
  return {attemptId:uuid(row.attempt_id,"REPLICA_REPAIR_ATTEMPT_ID_INVALID"), replicaId:uuid(row.replica_id,"REPLICA_ID_INVALID"),
    repairGeneration:nonNegativeInt(row.repair_generation,"REPLICA_REPAIR_GENERATION_INVALID"), chunkIndex:positiveInt(row.chunk_index,"REPLICA_REPAIR_CHUNK_INDEX_INVALID"),
    bytes:positiveInt(row.bytes,"REPLICA_REPAIR_CHUNK_BYTES_INVALID"), sha256:hash(row.sha256), targetGroupId, providerId,botSlotId,chatId,messageThreadId,state:attemptState,
    attemptCount:positiveInt(row.attempt_count,"REPLICA_REPAIR_ATTEMPT_COUNT_INVALID"), ...(locator?{locator}:{}),
    ...(optionalText(row.last_error_code)?{lastErrorCode:optionalText(row.last_error_code)}:{}), createdAt:iso(row.created_at,"REPLICA_REPAIR_ATTEMPT_CREATED_AT_INVALID"),
    updatedAt:iso(row.updated_at,"REPLICA_REPAIR_ATTEMPT_UPDATED_AT_INVALID")};
}
function normalizeBegin(input: BeginReplicaRepairAttemptInput): BeginReplicaRepairAttemptInput {
  return {attemptId:input.attemptId?uuid(input.attemptId,"REPLICA_REPAIR_ATTEMPT_ID_INVALID"):undefined, replicaId:uuid(input.replicaId,"REPLICA_ID_INVALID"),
    repairGeneration:nonNegativeInt(input.repairGeneration,"REPLICA_REPAIR_GENERATION_INVALID"), chunkIndex:positiveInt(input.chunkIndex,"REPLICA_REPAIR_CHUNK_INDEX_INVALID"),
    bytes:positiveInt(input.bytes,"REPLICA_REPAIR_CHUNK_BYTES_INVALID"), sha256:hash(input.sha256), targetGroupId:uuid(input.targetGroupId,"REPLICA_REPAIR_TARGET_GROUP_ID_REQUIRED"), providerId:text(input.providerId,"REPLICA_REPAIR_PROVIDER_ID_REQUIRED"),
    botSlotId:text(input.botSlotId,"REPLICA_REPAIR_BOT_SLOT_ID_REQUIRED"), chatId:text(input.chatId,"REPLICA_REPAIR_CHAT_ID_REQUIRED"), messageThreadId:positiveInt(input.messageThreadId,"REPLICA_REPAIR_THREAD_ID_INVALID")};
}
function sameSnapshot(a: ReplicaRepairAttempt, b: BeginReplicaRepairAttemptInput): boolean { return a.replicaId===b.replicaId&&a.repairGeneration===b.repairGeneration&&a.chunkIndex===b.chunkIndex&&a.bytes===b.bytes&&a.sha256===b.sha256&&a.targetGroupId===b.targetGroupId&&a.providerId===b.providerId&&a.botSlotId===b.botSlotId&&a.chatId===b.chatId&&a.messageThreadId===b.messageThreadId; }
function sameLocator(a: TelegramLocator,b: TelegramLocator): boolean { return a.providerId===b.providerId&&a.botSlotId===b.botSlotId&&a.chatId===b.chatId&&a.messageThreadId===b.messageThreadId&&a.messageId===b.messageId&&a.fileId===b.fileId&&a.fileUniqueId===b.fileUniqueId; }

export class PostgresReplicaRepairAttemptJournal {
  constructor(private readonly sql: SqlExecutor) {}
  private async getByAttemptId(idInput:string):Promise<ReplicaRepairAttempt|null>{ const id=uuid(idInput,"REPLICA_REPAIR_ATTEMPT_ID_INVALID"); const r=await this.sql.query<Row>(`SELECT ${SELECT_COLUMNS} FROM tgs_replica_repair_attempts WHERE attempt_id=$1 LIMIT 1`,[id]); return r.rows[0]?attemptFromRow(r.rows[0]):null; }
  async getChunk(input:{replicaId:string;repairGeneration:number;chunkIndex:number}):Promise<ReplicaRepairAttempt|null>{
    const replicaId=uuid(input.replicaId,"REPLICA_ID_INVALID"), generation=nonNegativeInt(input.repairGeneration,"REPLICA_REPAIR_GENERATION_INVALID"), idx=positiveInt(input.chunkIndex,"REPLICA_REPAIR_CHUNK_INDEX_INVALID");
    const r=await this.sql.query<Row>(`SELECT ${SELECT_COLUMNS} FROM tgs_replica_repair_attempts WHERE replica_id=$1 AND repair_generation=$2 AND chunk_index=$3 LIMIT 1`,[replicaId,generation,idx]); return r.rows[0]?attemptFromRow(r.rows[0]):null;
  }
  async begin(input:BeginReplicaRepairAttemptInput):Promise<ReplicaRepairAttemptStart>{
    const n=normalizeBegin(input), attemptId=n.attemptId??randomUUID();
    const r=await this.sql.query<Row>(`INSERT INTO tgs_replica_repair_attempts (attempt_id, replica_id, repair_generation, chunk_index, bytes, sha256, target_group_id, provider_id, bot_slot_id, chat_id, message_thread_id, state, attempt_count)
      SELECT $1,r.replica_id,r.repair_generation,c.chunk_index,c.bytes,c.sha256,$7,$8,$9,$10,$11,'REQUESTED',1
      FROM tgs_object_replicas r JOIN tgs_object_chunks c ON c.object_id=r.object_id AND c.version=r.version AND c.chunk_index=$4
      WHERE r.replica_id=$2 AND r.repair_generation=$3 AND r.state='REPAIRING' AND c.bytes=$5 AND c.sha256=$6
      ON CONFLICT (replica_id, repair_generation, chunk_index) DO NOTHING RETURNING ${SELECT_COLUMNS}`,
      [attemptId,n.replicaId,n.repairGeneration,n.chunkIndex,n.bytes,n.sha256,n.targetGroupId,n.providerId,n.botSlotId,n.chatId,n.messageThreadId]);
    if(r.rows[0]) return {uploadAllowed:true,attempt:attemptFromRow(r.rows[0])};
    const existing=await this.getChunk(n); if(!existing) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_TARGET_INVALID"); if(!sameSnapshot(existing,n)) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_MISMATCH"); return {uploadAllowed:false,attempt:existing};
  }
  async retryNotCommitted(idInput:string):Promise<ReplicaRepairAttemptStart>{
    const id=uuid(idInput,"REPLICA_REPAIR_ATTEMPT_ID_INVALID");
    const r=await this.sql.query<Row>(`UPDATE tgs_replica_repair_attempts a SET state='REQUESTED',attempt_count=attempt_count+1,message_id=NULL,telegram_file_id=NULL,telegram_file_unique_id=NULL,last_error_code=NULL,updated_at=now()
      WHERE a.attempt_id=$1 AND a.state='NOT_COMMITTED' AND EXISTS (SELECT 1 FROM tgs_object_replicas r WHERE r.replica_id=a.replica_id AND r.state='REPAIRING' AND r.repair_generation=a.repair_generation) RETURNING ${SELECT_COLUMNS}`,[id]);
    if(r.rows[0]) return {uploadAllowed:true,attempt:attemptFromRow(r.rows[0])}; const e=await this.getByAttemptId(id); if(!e) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_NOT_FOUND"); return {uploadAllowed:false,attempt:e};
  }
  async recordCommitted(idInput:string, locatorInput:TelegramLocator):Promise<ReplicaRepairAttempt>{
    const id=uuid(idInput,"REPLICA_REPAIR_ATTEMPT_ID_INVALID"), locator=normalizeTelegramLocator(locatorInput);
    const r=await this.sql.query<Row>(`UPDATE tgs_replica_repair_attempts SET state='COMMITTED',message_id=$6,telegram_file_id=$7,telegram_file_unique_id=$8,last_error_code=NULL,updated_at=now()
      WHERE attempt_id=$1 AND state='REQUESTED' AND provider_id=$2 AND bot_slot_id=$3 AND chat_id=$4 AND message_thread_id=$5 RETURNING ${SELECT_COLUMNS}`,
      [id,locator.providerId,locator.botSlotId,locator.chatId,locator.messageThreadId??null,locator.messageId,locator.fileId??null,locator.fileUniqueId??null]);
    if(r.rows[0]) return attemptFromRow(r.rows[0]); const e=await this.getByAttemptId(id); if(!e) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_NOT_FOUND"); if(e.state==="COMMITTED"&&e.locator&&sameLocator(e.locator,locator)) return e; throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_COMMIT_MISMATCH");
  }
  async recordNotCommitted(id:string,code:string):Promise<ReplicaRepairAttempt>{return this.recordFailure(id,"NOT_COMMITTED",code);} async recordAmbiguous(id:string,code:string):Promise<ReplicaRepairAttempt>{return this.recordFailure(id,"AMBIGUOUS",code);}
  private async recordFailure(idInput:string,target:"NOT_COMMITTED"|"AMBIGUOUS",codeInput:string):Promise<ReplicaRepairAttempt>{
    const id=uuid(idInput,"REPLICA_REPAIR_ATTEMPT_ID_INVALID"), code=errorCode(codeInput); const r=await this.sql.query<Row>(`UPDATE tgs_replica_repair_attempts SET state=$2,last_error_code=$3,updated_at=now() WHERE attempt_id=$1 AND state='REQUESTED' RETURNING ${SELECT_COLUMNS}`,[id,target,code]);
    if(r.rows[0]) return attemptFromRow(r.rows[0]); const e=await this.getByAttemptId(id); if(!e) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_ATTEMPT_NOT_FOUND"); if(e.state===target&&e.lastErrorCode===code) return e; throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_FAILURE_STATE_CONFLICT");
  }
  async inspect(input:{replicaId:string;repairGeneration:number}):Promise<ReplicaRepairAttemptEvidence>{
    const replicaId=uuid(input.replicaId,"REPLICA_ID_INVALID"), generation=nonNegativeInt(input.repairGeneration,"REPLICA_REPAIR_GENERATION_INVALID");
    const target=await this.sql.query<Row>(`SELECT v.chunk_count FROM tgs_object_replicas r JOIN tgs_object_versions v ON v.object_id=r.object_id AND v.version=r.version WHERE r.replica_id=$1 AND r.repair_generation=$2 AND r.state='REPAIRING' AND v.state='COMMITTED' LIMIT 1`,[replicaId,generation]);
    if(!target.rows[0]) throw new ReplicaRepairAttemptJournalError("REPLICA_REPAIR_EVIDENCE_TARGET_INVALID"); const expectedChunks=nonNegativeInt(target.rows[0].chunk_count,"REPLICA_REPAIR_EXPECTED_CHUNK_COUNT_INVALID");
    const attempts=await this.sql.query<Row>(`SELECT ${SELECT_COLUMNS} FROM tgs_replica_repair_attempts WHERE replica_id=$1 AND repair_generation=$2 ORDER BY chunk_index ASC`,[replicaId,generation]); return {expectedChunks,attempts:attempts.rows.map(attemptFromRow)};
  }
}

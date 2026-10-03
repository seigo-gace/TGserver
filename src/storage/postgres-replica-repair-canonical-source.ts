import { SqlExecutor } from "../control/postgres-operation-ledger";
import { ReplicaRepairCandidate } from "./postgres-object-replica-repair-queue";
import { VNextManifestChunk } from "./vnext-object-manifest";
export class ReplicaRepairCanonicalSourceError extends Error { constructor(public readonly code:string){super(code);this.name="ReplicaRepairCanonicalSourceError";} }
type Row=Record<string,unknown>;
function text(v:unknown,c:string):string{if(typeof v!=="string"||!v.trim())throw new ReplicaRepairCanonicalSourceError(c);return v.trim();}
function pos(v:unknown,c:string):number{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)throw new ReplicaRepairCanonicalSourceError(c);return n;}
function nonneg(v:unknown,c:string):number{const n=Number(v);if(!Number.isSafeInteger(n)||n<0)throw new ReplicaRepairCanonicalSourceError(c);return n;}
function hash(v:unknown):string{const n=text(v,"REPLICA_REPAIR_SOURCE_SHA256_INVALID").toLowerCase();if(!/^[a-f0-9]{64}$/.test(n))throw new ReplicaRepairCanonicalSourceError("REPLICA_REPAIR_SOURCE_SHA256_INVALID");return n;}
export class PostgresReplicaRepairCanonicalSource {
 constructor(private readonly sql:SqlExecutor){}
 async load(replica:ReplicaRepairCandidate):Promise<readonly VNextManifestChunk[]>{
  const r=await this.sql.query<Row>(`SELECT v.chunk_count,c.chunk_index,c.bytes,c.sha256,c.provider_id,c.bot_slot_id,c.chat_id,c.message_thread_id,c.message_id,c.telegram_file_id,c.telegram_file_unique_id
    FROM tgs_object_versions v LEFT JOIN tgs_object_chunks c ON c.object_id=v.object_id AND c.version=v.version
    WHERE v.object_id=$1 AND v.version=$2 AND v.state='COMMITTED' ORDER BY c.chunk_index ASC NULLS LAST`,[replica.objectId,replica.version]);
  if(!r.rows[0])throw new ReplicaRepairCanonicalSourceError("REPLICA_REPAIR_SOURCE_NOT_FOUND"); const expected=nonneg(r.rows[0].chunk_count,"REPLICA_REPAIR_SOURCE_CHUNK_COUNT_INVALID"); if(expected===0)return []; if(r.rows.length!==expected)throw new ReplicaRepairCanonicalSourceError("REPLICA_REPAIR_SOURCE_CHUNK_COUNT_MISMATCH");
  return r.rows.map((row,offset)=>{const index=pos(row.chunk_index,"REPLICA_REPAIR_SOURCE_CHUNK_INDEX_INVALID");if(index!==offset+1)throw new ReplicaRepairCanonicalSourceError("REPLICA_REPAIR_SOURCE_CHUNK_ORDER_INVALID"); const thread=row.message_thread_id==null?undefined:pos(row.message_thread_id,"REPLICA_REPAIR_SOURCE_THREAD_ID_INVALID"); const file=row.telegram_file_id==null?undefined:text(row.telegram_file_id,"REPLICA_REPAIR_SOURCE_FILE_ID_INVALID"); const unique=row.telegram_file_unique_id==null?undefined:text(row.telegram_file_unique_id,"REPLICA_REPAIR_SOURCE_FILE_UNIQUE_ID_INVALID"); return {index,bytes:pos(row.bytes,"REPLICA_REPAIR_SOURCE_CHUNK_BYTES_INVALID"),sha256:hash(row.sha256),locator:{providerId:text(row.provider_id,"REPLICA_REPAIR_SOURCE_PROVIDER_ID_INVALID"),botSlotId:text(row.bot_slot_id,"REPLICA_REPAIR_SOURCE_BOT_SLOT_ID_INVALID"),chatId:text(row.chat_id,"REPLICA_REPAIR_SOURCE_CHAT_ID_INVALID"),...(thread===undefined?{}:{messageThreadId:thread}),messageId:pos(row.message_id,"REPLICA_REPAIR_SOURCE_MESSAGE_ID_INVALID"),...(file===undefined?{}:{fileId:file}),...(unique===undefined?{}:{fileUniqueId:unique})}};});
 }
}

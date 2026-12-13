'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {MeiliSearch}=require('meilisearch');
const {LogIndexer}=require('../dist/ingest/indexer');
const {LogBatcher}=require('../dist/ingest/batcher');
const {computeHash}=require('../dist/ingest/hash');
const {searchIdentity}=require('../dist/ingest/search-identity');
const {collectEvidence,matchesQuery}=require('./tgserver-zero-collect');
const {computeDevelopmentEventId}=require('../dist/ingest/development-event');
const {createHash}=require('node:crypto');

async function main(){
  assert.match(process.env.MEILI_HOST||'', /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(process.env.TGS_ENV,'test');
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'tgzero-isolated-index-'));
  process.chdir(work);
  const client=new MeiliSearch({host:process.env.MEILI_HOST,apiKey:process.env.MEILI_MASTER_KEY});
  // Make legacy migration deterministic. The production default still runs its
  // existing maintenance interval; this test drives each migration batch itself.
  const indexer=new LogIndexer(false);
  await indexer.init();
  const index=client.index('logs');
  async function write(docs){
    const task=await index.updateDocuments(docs,{primaryKey:'id'});
    assert.equal((await client.waitForTask(task.taskUid,{timeOutMs:120000})).status,'succeeded');
  }
  const docs=new Map();
  const corpus=process.argv.slice(2);
  for(const file of corpus){
    const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(parsed.schema_version,'tgserver-zero-audit-evidence/v2');
    assert.equal(parsed.hits.length,parsed.RETURNED_COUNT);
    for(const hit of parsed.hits){
      assert.match(hit.id,/^[a-f0-9]{16}$/);
      assert.match(hit.project_id,/^P\d+$/);
      assert.equal(typeof hit.message,'string');
      docs.set(hit.id,hit);
    }
  }
  const historical=[...docs.values()];
  if(corpus.length){
    assert.ok(historical.length>=1000,'REAL_CORPUS_TOO_SMALL');
    const q='TGserver ZERO PR159 candidate identity propagation';
    const candidates=historical.filter(h=>h.project_id==='P001');
    assert.equal(candidates.filter(h=>matchesQuery(h,q)).length,1);
    console.log('REAL_CORPUS_UNIQUE='+historical.length);
    console.log('REAL_CORPUS_KEYWORD_EXPECTED=1');
  }
  const synthetic=[];
  for(let i=0;i<1201;i++){
    const id=createHash('sha256').update('isolated-fixture-'+i).digest('hex').slice(0,16);
    const timestamp=new Date(Date.UTC(2026,0,1,0,i)).toISOString();
    synthetic.push({id,hash:id,project_id:'P998',severity:'info',message:'ordinary runtime started '+i,
      timestamp,event_timestamp:timestamp,ingested_at:timestamp,audit_failure:false,
      telegram_message_id:i+1,telegram_message_ids:[i+1],telegram_correlation_scope:'batch'});
  }
  const request_id='req_'+'a'.repeat(24);
  const event={schema:'gace.development.event.v1',event_id:'',occurred_at:'2026-01-01T00:00:00Z',source_surface:'chat',
    session_id:'isolated-test',sequence:1,project:{repository:'test/isolated',stream:'default'},log_domain:'development',
    event_type:'CI_RESULT',severity:'info',summary:'unique identity validation',outcome:'PASS',privacy:{redacted:true},request_id};
  event.event_id=computeDevelopmentEventId(event);
  const wanted={...synthetic[0],message:JSON.stringify({text:event.summary,gace_development_event:event})};
  Object.assign(wanted,searchIdentity(wanted));
  synthetic[0]=wanted;
  const migrationRequest='req_'+'8'.repeat(24);
  synthetic[1199]={...synthetic[1199],project_id:'P995',message:'new '+migrationRequest,request_ids:[migrationRequest]};
  synthetic[1200]={...synthetic[1200],project_id:'P995',message:'old '+migrationRequest};
  // Existing corpus is read-only. Historical docs intentionally retain old schema,
  // so the actual Reader exercises its backwards-compatible lookup.
  await write([...historical,...synthetic]);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/health'))return {ok:true,status:200,text:async()=>JSON.stringify({status:'ok',search_identity_filters:true,search_numeric_time_filters:indexer.searchMetadataReady})};
    const request=JSON.parse(options.body);
    const {query,...opts}=request;
    const body=await indexer.search(query,opts);
    return {ok:true,status:200,text:async()=>JSON.stringify(body)};
  };
  async function collect(project_id,request,meta={}){
    return collectEvidence({baseUrl:'https://isolated.test',request:{project_id,query:'',...request},
      meta:{repo:'test/isolated',stream:'default',project_id,mode:'search',start_offset:0,...meta},
      clientId:'test',clientSecret:'test',fetchImpl});
  }
  const req=await collect('P998',{request_id});
  assert.equal(req.RETURNED_COUNT,1);assert.equal(req.hits[0].id,wanted.id);
  assert.equal(req.COMPLETE,false);assert.equal(req.SEARCH_COMPLETENESS,'PARTIAL_INDEX_RESULT_CAP');
  const bothMigration=await collect('P995',{request_id:migrationRequest});
  assert.deepEqual(new Set(bothMigration.hits.map(h=>h.id)),new Set([synthetic[1199].id,synthetic[1200].id]));
  assert.equal(bothMigration.COMPLETE,true);
  console.log('STRUCTURED_AND_LEGACY_DURING_MIGRATION=2/2');
  const ev=await collect('P998',{event_id:event.event_id});
  assert.equal(ev.RETURNED_COUNT,1);assert.equal(ev.hits[0].id,wanted.id);
  assert.equal((await collect('P997',{request_id})).RETURNED_COUNT,0);
  const capped=await collect('P998',{query:'ordinary runtime'});
  assert.equal(capped.COMPLETE,false);
  assert.equal(capped.SEARCH_COMPLETENESS,'PARTIAL_INDEX_RESULT_CAP');
  if(corpus.length){
    const q='TGserver ZERO PR159 candidate identity propagation';
    const keyword=await collect('P001',{query:q});
    assert.equal(keyword.RETURNED_COUNT,1);assert.equal(keyword.COMPLETE,true);
    const old=historical.filter(x=>x.project_id==='P001').slice(0,40);
    for(const h of old){
      const exact=await collect(h.project_id,{hash:h.hash});
      assert.equal(exact.RETURNED_COUNT,1);assert.equal(exact.hits[0].id,h.id);
    }
    const p8=await collect('P008',{query:'CU445 isolated candidate CLI process-boundary correction'});
    assert.equal(p8.RETURNED_COUNT,1);
    console.log('REAL_CORPUS_HASH_LOOKUPS=40/40');
    console.log('REAL_CORPUS_KEYWORD_PRECISION=1/1');
    console.log('REAL_CORPUS_P008_LOOKUP=PASS');
    for(const request_id of ['req_83c26a47e27b31655d5460f9','req_007204837e87dece01d880ed']){
      const wanted=historical.filter(h=>h.project_id==='P008' && h.message.includes(request_id));
      assert.equal(wanted.length,1);
      const old=await collect('P008',{request_id});
      assert.equal(old.RETURNED_COUNT,1);
      assert.equal(old.hits[0].id,wanted[0].id);
    }
    console.log('REAL_PRE_MIGRATION_REQUEST_RECOVERY=2/2');
  }
  // Recover existing documents in-place, including those beyond the 1000-hit window.
  let migrated=0;
  for(let i=0;i<30;i++){
    const count=await indexer.migrateLegacyMetadataBatch();
    migrated+=count;
    if(!count)break;
  }
  assert.equal(indexer.searchMetadataReady,true);
  assert.equal(migrated,docs.size+synthetic.length);
  const oldTime=synthetic[1].timestamp;
  const dated=await collect('P998',{from:oldTime,to:oldTime});
  assert.equal(dated.RETURNED_COUNT,1);
  assert.equal(dated.hits[0].id,synthetic[1].id);
  assert.equal(dated.COMPLETE,true);
  assert.equal(dated.TIME_LOOKUP_MODE,'INDEX_NUMERIC_RANGE_AND_LOCAL_VERIFICATION');
  const unchanged=await index.getDocument(synthetic[1].id);
  assert.equal(unchanged.telegram_message_id,synthetic[1].telegram_message_id);
  assert.equal(unchanged.message,synthetic[1].message);
  if(corpus.length){
    const p8=historical.find(h=>h.project_id==='P008');
    const exact=searchIdentity(p8);
    assert.ok(exact.event_id);
    const recovered=await collect('P008',{event_id:exact.event_id});
    assert.equal(recovered.RETURNED_COUNT,1);
    assert.equal(recovered.hits[0].id,p8.id);
    console.log('REAL_CORPUS_LEGACY_EVENT_RECOVERY=PASS');
    const originalRequests=[
      ['req_83c26a47e27b31655d5460f9','800389cd532a876d399ce45db673e585d4bef27d430e87c681fffce3e4dc2e6b','7583275944'],
      ['req_007204837e87dece01d880ed','18916f2fa153a96faf5cbb8403c2f5783efbc69e858cb75def831c22317ec4a2','7597277784'],
    ];
    for(const [request_id,sha256,receipt] of originalRequests){
      const actual=historical.filter(h=>h.project_id==='P008' && h.message.includes(request_id) && h.message.includes(receipt));
      assert.equal(actual.length,1,'RECOVERED_REAL_REQUEST_NOT_IN_CORPUS');
      const byRequest=await collect('P008',{request_id});
      assert.equal(byRequest.RETURNED_COUNT,1);
      assert.equal(byRequest.hits[0].id,actual[0].id);
      assert.equal(byRequest.COMPLETE,true);
      const byDigest=await collect('P008',{sha256});
      assert.equal(byDigest.RETURNED_COUNT,1);
      assert.equal(byDigest.hits[0].id,actual[0].id);
      assert.equal((await collect('P001',{request_id})).RETURNED_COUNT,0);
    }
    console.log('REAL_RECOVERED_HOST_REQUEST_LOOKUPS=2/2');
    console.log('REAL_RECOVERED_HOST_SHA256_LOOKUPS=2/2');
    console.log('REAL_RECOVERED_HOST_WRONG_PROJECT_REJECTED=2/2');
  }
  console.log('INDEX_METADATA_MIGRATED='+migrated);
  console.log('OLD_TIME_RANGE_BEYOND_1000=PASS');
  // Exercise the real batching and correlation code with a deterministic fake
  // Telegram sender, never credentials or production messages.
  const batchSource=historical.length?historical.slice(0,100):synthetic.slice(0,100);
  const entries=batchSource.map(doc=>({
    project_id:'P999',severity:doc.severity,message:doc.message,
    timestamp:doc.timestamp,event_timestamp:doc.event_timestamp||doc.timestamp,
    ingested_at:doc.ingested_at||doc.timestamp,
    ...(searchIdentity(doc).event_id?{hint:'gace-development-event'}:{})
  }));
  const chunks=[];
  let delivered=0;
  const batcher=new LogBatcher({wrap:async fn=>fn()},1,async(chat,topic,text)=>{
    assert.equal(chat,'test-chat');assert.equal(topic,1);
    assert.ok(text.length<=4096);
    chunks.push(text);
    return chunks.length+1000;
  });
  const exactMessageIds=new Map();
  batcher.onFlushed=async(batch,ids,entryIds)=>{
    assert.ok(ids.length);
    delivered+=batch.length;
    for(const entry of batch){
      const exact=entryIds.get(entry);
      assert.ok(exact.length);
      assert.ok(exact.every(id=>ids.includes(id)));
      const content=exact.map(id=>chunks[id-1001]).join('');
      assert.ok(content.includes('log_hash='+computeHash(entry)));
      exactMessageIds.set(computeHash(entry),exact);
    }
    await indexer.attachTelegramCorrelation(batch,ids,entryIds);
  };
  const hold=new Promise(resolve=>setTimeout(resolve,1100));
  await Promise.all([hold,...entries.map(e=>batcher.add(e,{chatId:'test-chat',topicId:1,topicName:'isolated'}))]);
  assert.equal(delivered,entries.length);
  const wire=chunks.join('');
  for(const entry of entries){
    assert.ok(wire.includes('log_hash='+computeHash(entry)));
  }
  const testHash=computeHash(entries[0]);
  let correlated;
  for(let i=0;i<50;i++){
    const hit=await indexer.search('',{project_id:'P999',hash:testHash});
    if(hit.hits.length && hit.hits[0].telegram_message_ids?.length){
      correlated=hit;break;
    }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(correlated,'BATCH_CORRELATION_NOT_RECOVERABLE');
  assert.equal(correlated.hits[0].telegram_correlation_scope,'entry');
  assert.deepEqual(correlated.hits[0].telegram_message_ids,exactMessageIds.get(testHash));
  const long={...entries[0],message:'x'.repeat(9000)};
  await batcher.add(long,{chatId:'test-chat',topicId:1,topicName:'isolated'});
  assert.ok(exactMessageIds.get(computeHash(long)).length>=3);
  let invalidFlushed=false;
  const invalid=new LogBatcher({wrap:async fn=>fn()},1,async()=>0);
  invalid.onFlushed=()=>{invalidFlushed=true;};
  await assert.rejects(invalid.add(long,{chatId:'test-chat',topicId:1,topicName:'isolated'}),/TELEGRAM_MESSAGE_ID_INVALID/);
  assert.equal(invalidFlushed,false);
  console.log('EXACT_ENTRY_MESSAGE_CORRELATION=PASS');
  console.log('MULTI_CHUNK_ENTRY_CORRELATION=PASS');
  console.log('INVALID_PROVIDER_RECEIPT_REJECTED=PASS');
  console.log('POST_MARKER_REAL_BATCH_INPUTS='+entries.length);
  console.log('POST_MARKER_CHUNKS_WITHIN_LIMIT='+chunks.length+'/'+chunks.length);
  console.log('POST_BATCH_CORRELATION=PASS_FAKE_PROVIDER_REAL_INDEX');
  // Force actual index delivery to remain pending, without taking the live
  // backend down: use the same private queue, real existing indexed document,
  // and independently saved second log of the same request.
  const mixedRequest='req_'+'9'.repeat(24);
  const mixedEntry={project_id:'P996',severity:'info',message:'first '+mixedRequest,
    timestamp:'2026-01-03T00:00:00.000Z',event_timestamp:'2026-01-03T00:00:00.000Z',ingested_at:'2026-01-03T00:00:00.000Z'};
  const firstId=computeHash(mixedEntry);
  await write([{...mixedEntry,id:firstId,hash:firstId,audit_failure:false,...searchIdentity(mixedEntry),identity_index_version:1,event_time_ms:Date.parse(mixedEntry.timestamp),telegram_message_id:101}]);
  const second={...mixedEntry,message:'second '+mixedRequest};
  const secondId=computeHash(second);
  const originalSubmit=indexer.pending.adapter.submit;
  indexer.pending.adapter.submit=async()=>{throw Error('ISOLATED_INDEX_FAILURE');};
  try{
    await indexer.attachTelegramCorrelation([second],[102]);
    const mixed=await collect('P996',{request_id:mixedRequest});
    assert.deepEqual(new Set(mixed.hits.map(h=>h.id)),new Set([firstId,secondId]));
    assert.equal(mixed.COMPLETE,false);
    assert.equal(mixed.RESULT_SOURCE,'RAW_CONFIRMED_PENDING_INDEX');
    console.log('MIXED_INDEX_AND_PENDING_REQUEST=2/2');
    // Reproduce completion/unlink between the first index query and the
    // post-query pending lookup. The first snapshot must preserve the hit.
    const savedLookup=indexer.pending.lookup.bind(indexer.pending);
    let lookupCount=0;
    indexer.pending.lookup=async(...args)=>{
      lookupCount++;
      if(lookupCount===1)return savedLookup(...args);
      return {hits:[],complete:true};
    };
    try{
      const raced=await collect('P996',{request_id:mixedRequest});
      assert.deepEqual(new Set(raced.hits.map(h=>h.id)),new Set([firstId,secondId]));
      assert.equal(raced.COMPLETE,false);
      console.log('PENDING_INDEX_HANDOFF_RACE=PASS');
    }finally{indexer.pending.lookup=savedLookup;}
  }finally{indexer.pending.adapter.submit=originalSubmit;}
  console.log('MEILI_V1_7_REAL_INDEX_INTEGRATION=PASS');
  fs.rmSync(work,{recursive:true,force:true});
}
main().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {MeiliSearch}=require('meilisearch');
const {LogIndexer}=require('../dist/ingest/indexer');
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
  const indexer=new LogIndexer();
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
  // Existing corpus is read-only. Historical docs intentionally retain old schema,
  // so the actual Reader exercises its backwards-compatible lookup.
  await write([...historical,...synthetic]);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/health'))return {ok:true,status:200,text:async()=>JSON.stringify({status:'ok',search_identity_filters:true})};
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
  assert.equal(req.RETURNED_COUNT,1);assert.equal(req.hits[0].id,wanted.id);assert.equal(req.COMPLETE,true);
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
  }
  console.log('MEILI_V1_7_REAL_INDEX_INTEGRATION=PASS');
  fs.rmSync(work,{recursive:true,force:true});
}
main().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PAGE_SIZE,
  MAX_PAGES,
  MAX_RECORDS,
  collectEvidence,
  requestJson,
  failureLike,
} = require('./tgserver-zero-collect');

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function pagedFetch(total, apiMeta = {}) {
  return async (url, options = {}) => {
    if (url.endsWith('/health')) return response({ status: 'ok', version: 'test' });
    if (!url.endsWith('/search')) return response({}, 404);
    const request = JSON.parse(options.body || '{}');
    const offset = Number(request.offset || 0);
    const limit = Number(request.limit || 20);
    const end = Math.min(total, offset + limit);
    const hits = [];
    for (let i = offset; i < end; i += 1) {
      hits.push({
        id: `id-${i}`,
        project_id: 'P004',
        severity: 'info',
        message: `record ${i}`,
        timestamp: `2026-10-04T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
        event_timestamp: `2026-10-04T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
        ingested_at: '2026-10-04T01:00:00.000Z',
        telegram_message_ids: [1000 + i],
      });
    }
    return response({ hits, estimatedTotalHits: total, tgserver_zero: {index_max_total_hits:100000,...apiMeta} });
  };
}

const base = {
  baseUrl: 'https://zero.test',
  request: { query: '', project_id: 'P004' },
  meta: {
    repo: 'seigo-gace/debug-ai',
    stream: 'runtime',
    project_id: 'P004',
    mode: 'search',
    start_offset: 0,
    purpose: 'test',
  },
  clientId: 'client-id',
  clientSecret: 'client-secret',
};

const healthyMeta = {
  index_search_verified: true,
  index_health: 'HEALTHY',
  latest_ingested_at: '2026-10-04T01:00:00.000Z',
  producer_verified: true,
  producer_verification_basis: 'INDEXED_NEW_SCHEMA_INGEST_EVIDENCE',
  index_coverage_state: 'FULL_INDEX_COVERAGE_NOT_PROVEN',
};

test('collects more than one page and reports full query completeness', async () => {
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(250, healthyMeta) });
  assert.equal(PAGE_SIZE, 100);
  assert.equal(evidence.RETURNED_COUNT, 250);
  assert.equal(evidence.ESTIMATED_TOTAL, 250);
  assert.equal(evidence.COMPLETE, true);
  assert.equal(evidence.SEARCH_COMPLETENESS, 'FULL_COMPLETE');
  assert.equal(evidence.NEXT_CURSOR, null);
  assert.equal(evidence.bounds.pages_fetched, 3);
  assert.equal(evidence.INDEX_COVERAGE_STATE, 'FULL_INDEX_COVERAGE_NOT_PROVEN');
});

test('safe bounds can never be reported as full completion', async () => {
  const total = MAX_RECORDS + 500;
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(total, healthyMeta) });
  assert.equal(MAX_PAGES * PAGE_SIZE, MAX_RECORDS);
  assert.equal(evidence.RETURNED_COUNT, MAX_RECORDS);
  assert.equal(evidence.COMPLETE, false);
  assert.equal(evidence.SEARCH_COMPLETENESS, 'PARTIAL_BOUND');
  assert.equal(evidence.NEXT_CURSOR, `v1:${MAX_RECORDS}`);
  assert.equal(evidence.REMAINING_ESTIMATE, 500);
  assert.match(evidence.REMAINING_STATE, /500/);
});

test('zero hits remain inconclusive when full index coverage is not proven', async () => {
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(0, healthyMeta) });
  assert.equal(evidence.COMPLETE, true);
  assert.equal(evidence.RETURNED_COUNT, 0);
  assert.equal(evidence.NEGATIVE_EVIDENCE_STATE, 'INCONCLUSIVE_INDEX_COVERAGE_UNPROVEN');
});

test('zero hits distinguish unknown producer from verified absence', async () => {
  const evidence = await collectEvidence({
    ...base,
    fetchImpl: pagedFetch(0, {
      ...healthyMeta,
      latest_ingested_at: null,
      producer_verified: false,
      producer_verification_basis: 'NO_NEW_SCHEMA_INGEST_EVIDENCE',
    }),
  });
  assert.equal(evidence.NEGATIVE_EVIDENCE_STATE, 'INCONCLUSIVE_PRODUCER_UNKNOWN');
});

test('failure-like audit search catches internal failures independent of severity', () => {
  assert.equal(failureLike('status=FAIL severity=info'), true);
  assert.equal(failureLike('{"exit_code":9,"status":"done"}'), true);
  assert.equal(failureLike('{"exit_code":0,"status":"done"}'), false);
});

test('artifact sanitizer still removes secret-shaped result content', async () => {
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/health')) return response({ status: 'ok' });
    const request = JSON.parse(options.body || '{}');
    if (request.offset > 0) return response({ hits: [], estimatedTotalHits: 1, tgserver_zero: healthyMeta });
    return response({
      hits: [{
        id: 'secret-hit',
        project_id: 'P004',
        severity: 'info',
        message: 'token=abcdefghijk should not escape',
        timestamp: '2026-10-04T00:00:00.000Z',
        ingested_at: '2026-10-04T01:00:00.000Z',
      }],
      estimatedTotalHits: 1,
      tgserver_zero: healthyMeta,
    });
  };
  const evidence = await collectEvidence({ ...base, fetchImpl });
  assert.match(evidence.hits[0].message, /\[REDACTED\]/);
  assert.doesNotMatch(evidence.hits[0].message, /abcdefghijk/);
});

test('real 502 and 503 response sequence is retried for the same read-only search request',async()=>{
  let attempts=0;
  const fake=async()=>{attempts+=1;return attempts===1?response({},502):attempts===2?response({},503):response({hits:[{id:"survived"}],estimatedTotalHits:1,tgserver_zero:healthyMeta});};
  const got=await requestJson("https://zero.test/search",{method:"POST",body:'{"project_id":"P004"}'},fake,async()=>{});
  assert.equal(attempts,3);
  assert.equal(got.body.hits[0].id,"survived");
});
test('persistent 502 keeps explicit failure, and 401 does not retry',async()=>{
  let attempts=0;
  await assert.rejects(()=>requestJson("https://zero.test/search",{method:"POST"},async()=>{attempts+=1;return response({},502);},async()=>{}),/HTTP_502/);
  assert.equal(attempts,3);
  attempts=0;
  await assert.rejects(()=>requestJson("https://zero.test/search",{method:"POST"},async()=>{attempts+=1;return response({},401);},async()=>{}),/HTTP_401/);
  assert.equal(attempts,1);
});

test('time-window search recovers from unsupported backend string filter without losing requested date semantics',async()=>{
  let backendRequests=0;
  const source=pagedFetch(6,healthyMeta);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/search')){
      backendRequests+=1;
      const q=JSON.parse(options.body);
      // The deployed Meilisearch string range query was observed failing with HTTP 502.
      if(q.from!==undefined || q.to!==undefined) return response({error:'UNSUPPORTED_LEGACY_STRING_TIME_FILTER'},502);
    }
    return source(url,options);
  };
  const result=await collectEvidence({
    ...base,
    request:{...base.request,from:'2026-10-04T00:03:00.000Z',to:'2026-10-04T00:05:00.000Z'},
    fetchImpl,
  });
  assert.equal(backendRequests,1);
  assert.equal(result.COMPLETE,true);
  assert.equal(result.RETURNED_COUNT,3);
  assert.deepEqual(result.hits.map(h=>h.id),['id-3','id-4','id-5']);
  assert.equal(result.ESTIMATED_TOTAL,3);
  assert.equal(result.ESTIMATED_TOTAL_KIND,'INDEX_QUERY_UPPER_BOUND_TIME_FILTERED_LOCALLY');
});
test('time-window search beyond the bounded scan is partial, not a false absence',async()=>{
  const result=await collectEvidence({
    ...base,
    request:{...base.request,from:'2026-10-04T00:59:00.000Z'},
    fetchImpl:pagedFetch(MAX_RECORDS+100,healthyMeta),
  });
  assert.equal(result.COMPLETE,false);
  assert.equal(result.SEARCH_COMPLETENESS,'PARTIAL_BOUND');
  assert.equal(result.ESTIMATED_TOTAL,null);
  assert.equal(result.REMAINING_ESTIMATE,null);
  assert.ok(result.NEXT_CURSOR);
});

test('late HTTP 502 preserves first page logs and cursor instead of losing all evidence', async () => {
  const existing = pagedFetch(250, healthyMeta);
  let retryCount = 0;
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/search') && JSON.parse(options.body).offset >= 100) {
      retryCount += 1;
      return response({error:'BAD_GATEWAY'},502);
    }
    return existing(url, options);
  };
  const result = await collectEvidence({...base, fetchImpl});
  assert.equal(retryCount,3);
  assert.equal(result.RETURNED_COUNT,100);
  assert.equal(result.COMPLETE,false);
  assert.equal(result.SEARCH_COMPLETENESS,'PARTIAL_UPSTREAM_ERROR');
  assert.equal(result.NEXT_CURSOR,'v1:100');
  assert.equal(result.NEGATIVE_EVIDENCE_STATE,'HIT_PRESENT');
  assert.deepEqual(result.hits.map(x=>x.id).slice(0,2),['id-0','id-1']);
});
test('upstream 502 before the first indexed page is not mislabeled as successful or empty',async()=>{
  const fetchImpl = async (url) => url.endsWith('/health')
    ? response({status:'ok'})
    : response('<html>cloud gateway unavailable</html>',502);
  await assert.rejects(() => collectEvidence({...base,fetchImpl}),/HTTP_502/);
});
test('dated partial search keeps recoverable hit and cursor across upstream 502',async()=>{
  const original=pagedFetch(250,healthyMeta);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/search')&&JSON.parse(options.body).offset>=100)return response({},503);
    return original(url,options);
  };
  const result=await collectEvidence({
    ...base, request:{...base.request,from:'2026-10-04T00:30:00Z'}, fetchImpl,
  });
  assert.equal(result.COMPLETE,false);
  assert.equal(result.SEARCH_COMPLETENESS,'PARTIAL_UPSTREAM_ERROR');
  assert.equal(result.NEXT_CURSOR,'v1:100');
  assert.equal(result.ESTIMATED_TOTAL,null);
  assert.equal(result.REMAINING_ESTIMATE,null);
  assert.ok(result.RETURNED_COUNT>0);
});

test('malformed 200 search reply cannot masquerade as complete zero-hit evidence',async()=>{
  const fetchImpl=async(url)=>url.endsWith('/health') ? response({status:'ok'}) : response({error:'stale index'});
  await assert.rejects(()=>collectEvidence({...base,fetchImpl}),/SEARCH_RESPONSE_INVALID/);
});
test('malformed later search reply retains first page and truthful partial cursor',async()=>{
  const original=pagedFetch(250,healthyMeta);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/search') && JSON.parse(options.body).offset===100)
      return response({error:'no hits field'},200);
    return original(url,options);
  };
  const result=await collectEvidence({...base,fetchImpl});
  assert.equal(result.RETURNED_COUNT,100);
  assert.equal(result.SEARCH_COMPLETENESS,'PARTIAL_UPSTREAM_ERROR');
  assert.equal(result.COMPLETE,false);
  assert.equal(result.NEXT_CURSOR,'v1:100');
});

test('older runtime cannot return unrelated hits for a typed identity',async()=>{
  const request_id='req_'+'a'.repeat(24);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith('/health')) return response({status:'ok'});
    const request=JSON.parse(options.body);
    assert.equal(request.request_id,undefined);
    assert.ok(request.query===request_id || request.query==='');
    return response({hits:[
      {id:'actual',project_id:'P004',message:request_id},
      {id:'unrelated',project_id:'P004',message:'other event'}
    ],estimatedTotalHits:2,tgserver_zero:healthyMeta});
  };
  const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
  assert.equal(result.RETURNED_COUNT,1);
  assert.equal(result.hits[0].id,'actual');
  assert.equal(result.IDENTITY_LOOKUP_MODE,'SCOPED_LEGACY_EXACT_SCAN');
});

test("raw-confirmed pending hits are usable but never complete index evidence", async()=>{
  const request_id="req_"+"a".repeat(24);
  const fetchImpl=async(url,options={})=>url.endsWith("/health")
    ? response({status:"ok",search_identity_filters:true})
    : response({hits:[{id:"pending",project_id:"P004",request_ids:[request_id],telegram_message_id:42}],estimatedTotalHits:1,
      tgserver_zero:{...healthyMeta,index_search_verified:false,result_source:"RAW_CONFIRMED_PENDING_INDEX",pending_lookup_complete:true}});
  const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
  assert.equal(result.RETURNED_COUNT,1);
  assert.equal(result.COMPLETE,false);
  assert.equal(result.INDEX_SEARCH_VERIFIED,false);
  assert.equal(result.RESULT_SOURCE,"RAW_CONFIRMED_PENDING_INDEX");
  assert.equal(result.NEXT_CURSOR,null);
});

test('structured miss automatically checks old unstructured records, retaining project scope',async()=>{
 const request_id='req_'+'a'.repeat(24);
 const requests=[];
 const fetchImpl=async(url,options={})=>{
   if(url.endsWith('/health')) return response({status:'ok',search_identity_filters:true});
   const req=JSON.parse(options.body); requests.push(req);
   if(req.request_id) return response({hits:[],estimatedTotalHits:0,tgserver_zero:healthyMeta});
   return response({hits:[{id:'old',project_id:'P004',message:request_id},{id:'foreign',project_id:'P005',message:request_id}],estimatedTotalHits:2,tgserver_zero:healthyMeta});
 };
 const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
 assert.equal(requests.length,3);
 assert.equal(requests[1].query,request_id);
 assert.equal(requests[2].query,'');
 assert.equal(requests[1].request_id,undefined);
 assert.deepEqual(result.hits.map(h=>h.id),['old']);
 assert.equal(result.COMPLETE,true);
});

test("bare SHA256 still finds legacy digest while explicit event_id remains strict",async()=>{
  const event_id="c".repeat(64);
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith("/health"))return response({status:"ok",search_identity_filters:true});
    const req=JSON.parse(options.body);
    return response({hits:(req.event_id||req.sha256)?[]:[{id:"digest",project_id:"P004",message:"artifact SHA256="+event_id}],estimatedTotalHits:(req.event_id||req.sha256)?0:1,tgserver_zero:healthyMeta});
  };
  const strict=await collectEvidence({...base,request:{...base.request,event_id},fetchImpl});
  const inferred=await collectEvidence({...base,meta:{...base.meta,inferred_identity_query:"sha256"},request:{...base.request,sha256:event_id},fetchImpl});
  assert.equal(strict.RETURNED_COUNT,0);
  assert.equal(inferred.RETURNED_COUNT,1);
});

test("broad engine results are not returned as precise keyword hits",async()=>{
  const records=[{id:"wanted",project_id:"P004",message:"TGserver ZERO PR159 candidate identity propagation"},
    {id:"unrelated",project_id:"P004",message:"TGserver ZERO runtime started"},
    {id:"wrong-project",project_id:"P005",message:"TGserver ZERO PR159 candidate identity propagation"}];
  const fetchImpl=async(url)=>url.endsWith("/health")?response({status:"ok"}):response({hits:records,estimatedTotalHits:records.length,tgserver_zero:healthyMeta});
  const result=await collectEvidence({...base,request:{...base.request,query:"TGserver ZERO PR159 candidate identity propagation"},fetchImpl});
  assert.deepEqual(result.hits.map(h=>h.id),["wanted"]);
  assert.equal(result.KEYWORD_MATCH_MODE,"ALL_TERMS_VERIFIED");
  assert.equal(result.COMPLETE,true);
});
test("legacy default thousand-result index cap is not complete evidence",async()=>{
  const result=await collectEvidence({...base,fetchImpl:pagedFetch(1000,{...healthyMeta,index_max_total_hits:1000})});
  assert.equal(result.RETURNED_COUNT,1000);
  assert.equal(result.COMPLETE,false);
  assert.equal(result.SEARCH_COMPLETENESS,"PARTIAL_INDEX_RESULT_CAP");
  assert.equal(result.ESTIMATED_TOTAL,null);
  assert.equal(result.REMAINING_ESTIMATE,null);
  assert.equal(result.REMAINING_STATE,"UNKNOWN_INDEX_RESULT_CAP");
  assert.equal(result.NEXT_CURSOR,null);
});

test("numeric range is sent only when the runtime confirms metadata recovery",async()=>{
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith("/health"))return response({status:"ok",search_numeric_time_filters:true});
    const req=JSON.parse(options.body);
    assert.equal(req.from,"2026-10-04T00:03:00.000Z");
    assert.equal(req.to,"2026-10-04T00:03:00.000Z");
    return response({hits:[{id:"wanted",project_id:"P004",message:"test",timestamp:req.from}],estimatedTotalHits:1,tgserver_zero:{...healthyMeta,identity_metadata_ready:true}});
  };
  const result=await collectEvidence({...base,request:{...base.request,from:"2026-10-04T00:03:00.000Z",to:"2026-10-04T00:03:00.000Z"},fetchImpl});
  assert.equal(result.RETURNED_COUNT,1);
  assert.equal(result.TIME_LOOKUP_MODE,"INDEX_NUMERIC_RANGE_AND_LOCAL_VERIFICATION");
});

test("known stored request ID missed by legacy tokenization is retrieved by scoped exact scan",async()=>{
  const request_id="req_"+"a".repeat(24);
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith("/health"))return response({status:"ok"});
    const req=JSON.parse(options.body); calls.push(req);
    const hits=req.query?[]:[
      {id:"actual",project_id:"P004",message:"request_id="+request_id},
      {id:"wrong",project_id:"P004",message:"req_"+"b".repeat(24)},
      {id:"other-project",project_id:"P005",message:request_id}];
    return response({hits,estimatedTotalHits:hits.length,tgserver_zero:healthyMeta});
  };
  const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
  assert.equal(calls.length,2);
  assert.equal(calls[1].query,"");
  assert.equal(result.IDENTITY_LOOKUP_MODE,"SCOPED_LEGACY_EXACT_SCAN");
  assert.deepEqual(result.hits.map(h=>h.id),["actual"]);
  assert.equal(result.COMPLETE,true);
});

test("mixed indexed and raw-confirmed pending hits remain usable but partial",async()=>{
  const request_id="req_"+"a".repeat(24);
  const fetchImpl=async url=>url.endsWith("/health")?response({status:"ok",search_identity_filters:true}):response({
    hits:[{id:"indexed",project_id:"P004",request_ids:[request_id],telegram_message_id:1},{id:"pending",project_id:"P004",request_ids:[request_id],telegram_message_id:2}],
    estimatedTotalHits:2,tgserver_zero:{...healthyMeta,result_source:"RAW_CONFIRMED_PENDING_INDEX",pending_lookup_complete:true}});
  const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
  assert.equal(result.RETURNED_COUNT,2);
  assert.equal(result.COMPLETE,false);
  assert.equal(result.NEXT_CURSOR,null);
});

test("structured positive during migration does not hide matching unstructured records",async()=>{
  const request_id="req_"+"a".repeat(24);
  const first={id:"new",project_id:"P004",request_ids:[request_id],message:"new "+request_id};
  const old={id:"old",project_id:"P004",message:"old "+request_id};
  const requests=[];
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith("/health"))return response({status:"ok",search_identity_filters:true,search_numeric_time_filters:false});
    const req=JSON.parse(options.body);requests.push(req);
    const hits=req.request_id?[first]:[first,old,{...old,id:"wrong",project_id:"P005"}];
    return response({hits,estimatedTotalHits:hits.length,tgserver_zero:{...healthyMeta,identity_metadata_ready:false}});
  };
  const result=await collectEvidence({...base,request:{...base.request,request_id},fetchImpl});
  assert.deepEqual(result.hits.map(h=>h.id),["new","old"]);
  assert.equal(result.COMPLETE,true);
  assert.equal(requests.length,2);
  assert.equal(requests[1].query,"");
  assert.equal(requests[1].request_id,undefined);
});

'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {report}=require('./project-onboarding-audit');
const {audit}=require('./topic-ledger-audit');
function fixture(){return {repo:'owner/new-project',registry:{groups:{G002:{projects:['P015'],capacity:{max_projects:10,max_topics:1000}}},projects:{P015:{storage_group_id:'G002',topic_prefix:'P015_'}}},state:{P015:Object.fromEntries(['error','warn','info','debug','trace'].map((s,i)=>['P015_'+s,{topic_id:100+i}]))},labels:{P015:'Gserver'},map:{schema_version:1,generation:'TGserver ZERO',repos:{'owner/new-project':{default:'P015'}}},manifest:{}};}
test('new repo maps to existing identity; ledger completion never implies producer/runtime readiness',()=>{
 const f=fixture(), before=JSON.stringify(f), r=report(f);
 assert.equal(r.project_id,'P015'); assert.equal(r.topic_ledger,'COMPLETE');
 assert.equal(r.development_producer,'RUNTIME_NOT_VERIFIED');assert.equal(r.system_capture,'RUNTIME_NOT_VERIFIED');
 assert.equal(r.groups[0].free_project_slots,9);assert.equal(r.groups[0].operational_topic_budget,50);
 assert.equal(r.groups[0].registered_projects,1);assert.equal(r.groups[0].ledger_topic_routes,5);
 assert.deepEqual(r.system_sources,[]);assert.equal(JSON.stringify(f),before);
 assert.ok(!JSON.stringify(r).includes('topic_id'));
});
test('unknown repo/stream and historical missing topic never authorize provisioning',()=>{
 const f=fixture();f.stream='unknown';assert.equal(report(f).source_registration,'REPO_STREAM_NOT_MAPPED');
 delete f.stream;delete f.state.P015.P015_info;
 assert.equal(report(f).topic_ledger,'INCOMPLETE_RECONCILE_BEFORE_CREATE');
});
test('capacity, physical-group aliasing, invalid prefix and detached mappings fail before operations',()=>{
 for(const change of [f=>f.registry.groups.G002.capacity.max_projects=11,f=>f.registry.groups.G002.capacity.max_topics=4,f=>f.registry.projects.P015.topic_prefix='old_',f=>f.map.repos['owner/new-project'].default='P999',f=>f.manifest.unknown='P999']){
  const f=fixture();change(f);assert.throws(()=>report(f));
 }
 const f=fixture();f.registry.groups.G002.telegram_chat_id='private-fixture';
 f.registry.groups.G003={projects:[],capacity:{max_projects:10},telegram_chat_id:'private-fixture'};
 assert.throws(()=>audit(f.registry,f.state,[],f.labels),/GROUP_PHYSICAL_ID_DUPLICATE/);
});

test('an unrelated broken Repo mapping also fails the whole registration audit',()=>{
 const f=fixture();f.map.repos['owner/other']={runtime:'P999'};
 assert.throws(()=>report(f),/READER_MAP_REGISTRY_MISMATCH/);
 f.map.repos['owner/other']={};assert.throws(()=>report(f),/ZERO_MAP_INVALID/);
});

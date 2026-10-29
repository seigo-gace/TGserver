'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {makePlan,apply,rollForward,hash,encode,FILES,capacity,main}=require('./project-register');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tg-register-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const registry={version:1,groups:{G001:{telegram_chat_id:'-100123456',label:'fixture',projects:['P001'],capacity:{max_projects:1,max_topics:5}},G002:{telegram_chat_id:'-100234567',label:'fixture-two',projects:[],capacity:{max_projects:10,max_topics:1000}}},projects:{P001:{name:'existing',storage_group_id:'G001',topic_prefix:'P001_'}}};
  const docs={registry,labels:{P001:'Existing'},map:{schema_version:1,generation:'TGserver ZERO',repos:{'owner/existing':{default:'P001'}}},manifest:{old:'P001'},state:{P001:Object.fromEntries(['error','warn','info','debug','trace'].map((s,i)=>['P001_'+s,{topic_id:i+1}]))}};
  for(const [key,file] of Object.entries(FILES)) {fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),encode(docs[key]));}
  return {root,docs,write:(key)=>fs.writeFileSync(path.join(root,FILES[key]),encode(docs[key]))};
}
const request={repo:'owner/new',name:'new-project',display_name:'New Project',containers:['new-service']};
function run(root,plan) {return apply(root,plan,hash(encode(plan)));}
test('full group spills into existing next group; coordinated four-file apply preserves exact topic ledger',t=>{
  const {root}=fixture(t), before=fs.readFileSync(path.join(root,FILES.state));
  const plan=makePlan(root,'project',request);
  assert.equal(plan.summary.group,'G002');assert.equal(plan.summary.project_id,'P002');
  assert.equal(run(root,plan).changed_files,4);
  assert.deepEqual(fs.readFileSync(path.join(root,FILES.state)),before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,FILES.manifest))).old,'P001');
  const again=makePlan(root,'project',request);assert.equal(run(root,again).changed_files,0);
});
test('capacity combines project budget and configured topic budget without a new 20-topic policy',()=>{
  assert.equal(capacity({capacity:{max_projects:10,max_topics:1000}}),10);
  assert.equal(capacity({capacity:{max_projects:10,max_topics:20}}),4);
});
test('full selected group and all groups full require enrollment rather than overfill',t=>{
  const {root,docs,write}=fixture(t);
  assert.throws(()=>makePlan(root,'project',{...request,group:'G001'}),/GROUP_FULL/);
  docs.registry.groups.G002.capacity.max_topics=0;write('registry');
  assert.throws(()=>makePlan(root,'project',request),/GROUP_REQUIRED/);
});
test('existing identity and repository casing are reused; conflicting identity and streams fail',t=>{
  const {root}=fixture(t);
  assert.equal(run(root,makePlan(root,'project',{repo:'OWNER/EXISTING'})).changed_files,0);
  const p=makePlan(root,'project',{repo:'owner/existing',stream:'runtime',project_id:'P001'});
  assert.equal(p.summary.project_id,'P001');assert.equal(Object.keys(p.after).length,1);
  assert.throws(()=>makePlan(root,'project',{repo:'owner/existing',name:'different'}),/CONFLICT/);
  assert.throws(()=>makePlan(root,'project',{repo:'owner/other',name:'existing',display_name:'Other'}),/SELECT_EXISTING/);
  assert.throws(()=>makePlan(root,'project',{repo:'owner/other',stream:'__proto__'}),/INVALID/);
});
test('historically missing topic blocks new registration; never create or change state',t=>{
  const {root,docs,write}=fixture(t);delete docs.state.P001.P001_info;write('state');
  assert.throws(()=>makePlan(root,'project',request),/RECONCILE_LIVE_LEDGER_FIRST/);
});
test('group enrollment is idempotent and does not expose physical IDs in summary',t=>{
  const {root}=fixture(t), req={telegram_chat_id:'-100345678',label:'third',max_projects:10,max_topics:50};
  const plan=makePlan(root,'group',req);assert.equal(plan.summary.group,'G003');
  assert.ok(!JSON.stringify(plan.summary).includes(req.telegram_chat_id));
  assert.equal(run(root,plan).provider_calls,0);
  assert.equal(run(root,makePlan(root,'group',req)).changed_files,0);
  assert.throws(()=>makePlan(root,'group',{...req,max_topics:20}),/CONFLICT/);
});
test('changed state or modified after payload rejects plan before any source write',t=>{
  const {root}=fixture(t), plan=makePlan(root,'project',request);
  plan.after.labels='{}';assert.throws(()=>run(root,plan),/STALE_OR_MODIFIED/);
  const fresh=makePlan(root,'project',request);
  fs.appendFileSync(path.join(root,FILES.state),'\n');
  assert.throws(()=>run(root,fresh),/STALE_OR_MODIFIED/);
  assert.throws(()=>apply(root,fresh,'0'.repeat(64)),/DIGEST/);
});
test('provision lock is shared and a pending journal blocks new apply',t=>{
  const {root}=fixture(t), plan=makePlan(root,'project',request), lock=path.join(root,FILES.state)+'.provision.lock';
  fs.writeFileSync(lock,'another owner');assert.throws(()=>run(root,plan),{code:'EEXIST'});
  assert.equal(fs.readFileSync(lock,'utf8'),'another owner');fs.unlinkSync(lock);
  fs.writeFileSync(path.join(root,'.tgs-state/registration-transaction.json'),'{}');
  assert.throws(()=>run(root,plan),/RECOVER_PENDING/);
  assert.equal(main(['status','--root',root]).ledger_status,'RECOVERY_REQUIRED');
});
test('interruption after first file write is recoverable without topic mutation',t=>{
  const {root}=fixture(t), plan=makePlan(root,'project',request);
  const journal={...plan,schema:'tgzero.registration-transaction.v1'};
  fs.writeFileSync(path.join(root,'.tgs-state/registration-transaction.json'),encode(journal));
  fs.writeFileSync(path.join(root,FILES.registry),plan.after.registry);
  assert.equal(rollForward(root,journal).changed_files,4);
  assert.equal(run(root,makePlan(root,'project',request)).changed_files,0);
});
test('recovery refuses unrelated modifications and retains journal',t=>{
  const {root}=fixture(t), journal={...makePlan(root,'project',request),schema:'tgzero.registration-transaction.v1'};
  const location=path.join(root,'.tgs-state/registration-transaction.json');fs.writeFileSync(location,encode(journal));
  fs.writeFileSync(path.join(root,FILES.labels),'{}');
  assert.throws(()=>rollForward(root,journal),/TRANSACTION_EXTERNAL_CHANGE/);
  assert.ok(fs.existsSync(location));
});
test('lookup resolves case-insensitive repository to canonical project, topic IDs and authority files',t=>{
 const {root}=fixture(t);
 const result=main(['lookup','--root',root,'--repo','OWNER/EXISTING']);
 assert.equal(result.project_id,'P001');assert.equal(result.topics.P001_info.topic_id,3);
 assert.equal(result.authority.state,path.join(root,FILES.state));
 assert.throws(()=>main(['lookup','--root',root,'--repo','owner/absent']),/REPO_STREAM_NOT_MAPPED/);
 assert.throws(()=>main(['lookup','--root',root,'--repo','owner/existing','--project','P999']),/MAPPING_CONFLICT/);
});

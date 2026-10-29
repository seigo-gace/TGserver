'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tgzero-provision-'));
 const state=path.join(dir,'topics.json'),registry=path.join(dir,'registry.json');
 fs.writeFileSync(state,'{}\n');
 fs.writeFileSync(registry,JSON.stringify({groups:{G002:{telegram_chat_id:'fixture',projects:['P015'],capacity:{max_projects:10,max_topics:1000}}},projects:{P015:{storage_group_id:'G002',topic_prefix:'P015_'}}}));
 const stub=path.join(dir,'provider.cjs');
 fs.writeFileSync(stub,`const Module=require('module'),fs=require('fs'),load=Module._load;
 Module._load=function(name,...rest){if(name==='node-telegram-bot-api')return class{async getMe(){return{id:1}}async getChat(){return{is_forum:true}}async getChatMember(){return{status:'creator'}}async createForumTopic(){fs.appendFileSync(process.env.CALLS,'create\\n');if(process.env.FAIL==='provider')throw Error('private provider diagnostic');const rename=fs.renameSync;if(process.env.FAIL==='persist')fs.renameSync=function(a,b){if(b===process.env.STATE)throw Error('disk full');return rename(a,b)};return{message_thread_id:123}}};return load.call(this,name,...rest)};`);
 const run=(fail='provider')=>spawnSync(process.execPath,['-r',stub,'-r','ts-node/register','scripts/topics-provision.ts','--project','P015','--confirm-live-state','--baseline-sha256',crypto.createHash('sha256').update(fs.readFileSync(state)).digest('hex'),'--registry',registry,'--state',state],{cwd:root,encoding:'utf8',timeout:20000,env:{...process.env,TELEGRAM_BOT_TOKEN:'nonsecret-fixture',STATE:state,CALLS:path.join(dir,'calls'),FAIL:fail}});
 return {dir,state,registry,run};
}
test('concurrent provisioners fail before any provider call',()=>{
 const f=fixture();try{fs.writeFileSync(f.state+'.provision.lock','other-owner');const r=f.run();assert.equal(r.status,1,r.stderr);assert.match(r.stderr,/TOPIC_PROVISION_LOCKED/);assert.equal(fs.existsSync(path.join(f.dir,'calls')),false);assert.equal(fs.readFileSync(f.state+'.provision.lock','utf8'),'other-owner');}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});
test('incomplete registration transaction blocks provider mutation before any create call',()=>{
 const f=fixture();try{fs.writeFileSync(path.join(f.dir,'registration-transaction.json'),'{}');const r=f.run();assert.equal(r.status,1,r.stderr);assert.match(r.stderr,/RECOVER_PENDING_REGISTRATION_TRANSACTION_FIRST/);assert.equal(fs.existsSync(path.join(f.dir,'calls')),false);assert.deepEqual(JSON.parse(fs.readFileSync(f.state)),{});}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});
test('ambiguous provider failure retains durable intent and blocks blind retry',()=>{
 const f=fixture();try{const first=f.run();assert.equal(first.status,1,first.stderr);assert.match(first.stderr,/RECONCILE_INTENT/);assert.ok(!first.stderr.includes('private provider diagnostic'));assert.equal(fs.existsSync(f.state+'.provision-intent.json'),true);const next=f.run();assert.equal(next.status,1,next.stderr);assert.match(next.stderr,/PROVIDER_INTENT_UNRESOLVED/);assert.equal(fs.readFileSync(path.join(f.dir,'calls'),'utf8'),'create\n');assert.deepEqual(JSON.parse(fs.readFileSync(f.state)),{});}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});

test('provider success followed by disk failure keeps returned ID in recovery intent',()=>{
 const f=fixture();try{const r=f.run('persist');assert.equal(r.status,1,r.stderr);assert.match(r.stderr,/RECONCILE_INTENT/);assert.equal(JSON.parse(fs.readFileSync(f.state+'.provision-intent.json')).topic_id,123);assert.deepEqual(JSON.parse(fs.readFileSync(f.state)),{});const next=f.run();assert.match(next.stderr,/PROVIDER_INTENT_UNRESOLVED/);assert.equal(fs.readFileSync(path.join(f.dir,'calls'),'utf8'),'create\n');}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});
test('group verification checks existing provider permissions without creating topics or writing state',()=>{
 const f=fixture();try{
 const r=spawnSync(process.execPath,['-r',path.join(f.dir,'provider.cjs'),'-r','ts-node/register','scripts/topics-provision.ts','--verify-group','G002','--registry',f.registry],{cwd:root,encoding:'utf8',timeout:20000,env:{...process.env,TELEGRAM_BOT_TOKEN:'nonsecret-fixture',CALLS:path.join(f.dir,'calls')}});
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/GROUP_PROVIDER_VERIFIED_CREATE_CALLS_ZERO/);
 assert.equal(fs.existsSync(path.join(f.dir,'calls')),false);assert.equal(fs.readFileSync(f.state,'utf8'),'{}\n');
 }finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});

#!/usr/bin/env node
'use strict';
// Offline administrative registration. No Telegram calls, runtime reload, or topic relocation.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {report} = require('./project-onboarding-audit');
const FILES = {registry:'storage-registry.json', labels:'config/topic-display-labels.json',
  map:'.github/tgserver-zero-project-map.json', manifest:'collector/server-log-projects.json', state:'.tgs-state/topics.json'};
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const encode = value => JSON.stringify(value, null, 2) + '\n';
function fail(code) { throw new Error(code); }
function capacity(group) {
  return Math.min(10, group.capacity.max_projects, Math.floor((group.capacity.max_topics ?? 50)/5));
}
function load(root) {
  const docs={}, before={};
  for (const [key, name] of Object.entries(FILES)) {
    const file=path.join(root,name), stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('REGULAR_FILE_REQUIRED');
    const raw=fs.readFileSync(file,'utf8'); before[key]=hash(raw); docs[key]=JSON.parse(raw);
  }
  report({...docs,repo:'_audit/_audit'}); // validate all mappings, ledger and capacities
  return {docs,before};
}
function text(value) { return typeof value==='string' && value.trim()===value && value.length>0 && value.length<=100 && !/[\r\n\x00-\x1f]/.test(value); }
function nextId(prefix, ids) {
  const number=Math.max(0,...ids.map(id=>Number(id.slice(1))))+1;
  if(number>999) fail('IDENTITY_RANGE_EXHAUSTED');
  return prefix+String(number).padStart(3,'0');
}
function makePlan(root, kind, request, at = new Date().toISOString()) {
  const {docs,before}=load(root), {registry,labels,map,manifest}=docs;
  const allowed=kind==='project' ? ['repo','stream','project_id','name','display_name','group','containers'] :
    kind==='group' ? ['telegram_chat_id','label','max_projects','max_topics'] : [];
  if (!request || Array.isArray(request) || !allowed.length || Object.keys(request).some(k=>!allowed.includes(k))) fail('INVALID_REQUEST');
  let summary;
  if (kind==='group') {
    if (typeof request.telegram_chat_id!=='string' || !/^-100\d+$/.test(request.telegram_chat_id) || !text(request.label) ||
      !Number.isInteger(request.max_projects) || request.max_projects<1 || request.max_projects>10 ||
      !Number.isSafeInteger(request.max_topics) || request.max_topics<5) fail('INVALID_GROUP_REQUEST');
    const existing=Object.entries(registry.groups).find(([,g])=>String(g.telegram_chat_id)===request.telegram_chat_id);
    if(existing) {
      if(existing[1].label!==request.label || existing[1].capacity.max_projects!==request.max_projects || existing[1].capacity.max_topics!==request.max_topics) fail('EXISTING_GROUP_REQUEST_CONFLICT');
      summary={status:'ALREADY_REGISTERED',group:existing[0]};
    } else {
      const id=nextId('G',Object.keys(registry.groups));
      registry.groups[id]={telegram_chat_id:request.telegram_chat_id,label:request.label,projects:[],capacity:{max_projects:request.max_projects,max_topics:request.max_topics}};
      summary={status:'GROUP_SOURCE_ONLY_PROVIDER_NOT_VERIFIED',group:id};
    }
  } else {
    const stream=request.stream ?? 'default';
    if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(request.repo) || !text(stream) || ['__proto__','constructor','prototype'].includes(stream) ||
      (request.containers!==undefined && (!Array.isArray(request.containers) || new Set(request.containers).size!==request.containers.length || request.containers.some(c=>typeof c!=='string' || !/^[A-Za-z0-9_.-]+$/.test(c))))) fail('INVALID_PROJECT_REQUEST');
    // GitHub repository identity is case insensitive. Do not create casing aliases.
    const repo=Object.keys(map.repos).find(r=>r.toLowerCase()===request.repo.toLowerCase()) || request.repo;
    const mapped=map.repos[repo]?.[stream];
    let id=request.project_id || mapped;
    if (mapped && request.project_id && mapped!==request.project_id) fail('EXISTING_MAPPING_CONFLICT');
    if(id) {
      const p=registry.projects[id];
      if (!p || (request.name && p.name!==request.name) || (request.display_name && labels[id]!==request.display_name) || (request.group && p.storage_group_id!==request.group)) fail('EXISTING_PROJECT_REQUEST_CONFLICT');
    } else {
      if(!text(request.name) || !text(request.display_name)) fail('PROJECT_NAMES_REQUIRED');
      if(Object.values(registry.projects).some(p=>p.name.toLowerCase()===request.name.toLowerCase()) || Object.values(labels).includes(request.display_name)) fail('SELECT_EXISTING_PROJECT_ID');
      // Missing historical routes must be reconciled, never guessed or recreated.
      const {audit:ledgerAudit}=require('./topic-ledger-audit');
      if(ledgerAudit(registry,docs.state,[],labels).status!=='CONSISTENT') fail('RECONCILE_LIVE_LEDGER_FIRST');
      const group=request.group || Object.keys(registry.groups).sort().find(g=>registry.groups[g].projects.length<capacity(registry.groups[g]));
      if(!group) fail('GROUP_REQUIRED');
      if(!registry.groups[group] || registry.groups[group].projects.length>=capacity(registry.groups[group])) fail('GROUP_FULL_OR_UNKNOWN');
      id=nextId('P',Object.keys(registry.projects));
      registry.projects[id]={name:request.name,storage_group_id:group,topic_prefix:id+'_',created_at:at,assigned_at:at};
      registry.groups[group].projects.push(id); labels[id]=request.display_name;
    }
    if(!map.repos[repo]) map.repos[repo]={};
    map.repos[repo][stream]=id;
    for(const container of request.containers || []) {
      if(manifest[container] && manifest[container]!==id) fail('CONTAINER_ALREADY_ASSIGNED');
      manifest[container]=id;
    }
    summary={status:mapped?'ALREADY_REGISTERED':'SOURCE_REGISTERED_NOT_RUNTIME',repo,stream,project_id:id,group:registry.projects[id].storage_group_id};
  }
  report({...docs,repo:'_audit/_audit'});
  const after={};
  for(const [key,value] of Object.entries(docs)) if(key!=='state') {
    // Preserve exact bytes for unchanged files, including formatting.
    const original=fs.readFileSync(path.join(root,FILES[key]),'utf8');
    if(JSON.stringify(JSON.parse(original))!==JSON.stringify(value)) after[key]=encode(value);
  }
  return {schema:'tgzero.registration-plan.v1',kind,request,at,before,after,summary};
}
function atomic(file, content, mode=0o600) {
  const tmp=file+'.new-'+crypto.randomUUID();
  const fd=fs.openSync(tmp,'wx',mode);
  try {fs.writeFileSync(fd,content);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  fs.renameSync(tmp,file);
  const dir=fs.openSync(path.dirname(file),'r');try {fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
function locked(root, action) {
  const lock=path.join(root,FILES.state)+'.provision.lock';
  const fd=fs.openSync(lock,'wx',0o600);
  try {fs.writeFileSync(fd,'registration pid='+process.pid+'\n'); return action();}
  finally {fs.closeSync(fd);fs.unlinkSync(lock);}
}
function journalPath(root) {return path.join(root,'.tgs-state/registration-transaction.json');}
function rollForward(root, journal) {
  if(journal.schema!=='tgzero.registration-transaction.v1' || !journal.after || Object.keys(journal.after).some(k=>!FILES[k] || k==='state')) fail('INVALID_JOURNAL');
  // Check every file before writing anything; preserve unrelated concurrent changes.
  for(const key of Object.keys(FILES)) {
    const current=hash(fs.readFileSync(path.join(root,FILES[key])));
    if(current!==journal.before[key] && (!Object.hasOwn(journal.after,key) || current!==hash(journal.after[key]))) fail('TRANSACTION_EXTERNAL_CHANGE');
  }
  for(const [key,content] of Object.entries(journal.after)) {
    const target=path.join(root,FILES[key]);
    if(hash(fs.readFileSync(target))!==hash(content)) atomic(target,content,fs.statSync(target).mode & 0o777);
  }
  // Retain a private recovery record (before contents included) instead of deleting history.
  fs.renameSync(journalPath(root),journalPath(root)+'.completed-'+crypto.randomUUID());
  return {...journal.summary,changed_files:Object.keys(journal.after).length,provider_calls:0,runtime:'NOT_RELOADED'};
}
function apply(root, plan, digest) {
  return locked(root,()=>{
    if(fs.existsSync(journalPath(root))) fail('RECOVER_PENDING_TRANSACTION_FIRST');
    if(hash(encode(plan))!==digest) fail('PLAN_DIGEST_MISMATCH');
    if(plan.schema!=='tgzero.registration-plan.v1') fail('INVALID_PLAN');
    const fresh=makePlan(root,plan.kind,plan.request,plan.at);
    if(encode(fresh)!==encode(plan)) fail('STALE_OR_MODIFIED_PLAN');
    if(!Object.keys(plan.after).length) return {...plan.summary,changed_files:0,provider_calls:0,runtime:'NOT_RELOADED'};
    const original=Object.fromEntries(Object.keys(plan.after).map(k=>[k,fs.readFileSync(path.join(root,FILES[k]),'utf8')]));
    atomic(journalPath(root),encode({...plan,schema:'tgzero.registration-transaction.v1',original}));
    return rollForward(root,{...plan,schema:'tgzero.registration-transaction.v1',original});
  });
}
function main(args) {
  const command=args.shift(), opts={};
  for(let i=0;i<args.length;i+=2) {
    if(!['--root','--request','--plan','--digest','--repo','--stream','--project'].includes(args[i]) || !args[i+1] || opts[args[i]]) fail('INVALID_ARGUMENT');
    opts[args[i]]=args[i+1];
  }
  const root=path.resolve(opts['--root'] || path.join(__dirname,'..'));
  if(command==='lookup') {
    const {docs,before}=load(root), repo=opts['--repo'], stream=opts['--stream'] || 'default';
    const key=repo && Object.keys(docs.map.repos).find(r=>r.toLowerCase()===repo.toLowerCase());
    const mapped=key && docs.map.repos[key][stream], id=opts['--project'] || mapped;
    if(repo && !mapped) fail('REPO_STREAM_NOT_MAPPED');
    if(mapped && id!==mapped) fail('EXISTING_MAPPING_CONFLICT');
    const p=docs.registry.projects[id];if(!p) fail('PROJECT_NOT_FOUND');
    const aliases=Object.entries(docs.map.repos).flatMap(([r,streams])=>Object.entries(streams).filter(([,v])=>v===id).map(([s])=>({repo:r,stream:s})));
    return {project_id:id,name:p.name,display_name:docs.labels[id],group:p.storage_group_id,topic_prefix:p.topic_prefix,
      aliases,topics:docs.state[id] || {},state_sha256:before.state,
      authority:Object.fromEntries(Object.entries(FILES).map(([k,v])=>[k,path.join(root,v)])),runtime:'NOT_VERIFIED'};
  }
  if(command==='status') {
    if(fs.existsSync(journalPath(root))) return {mode:'READ_ONLY',provider_calls:0,pending_transaction:true,
      ledger_status:'RECOVERY_REQUIRED',next:'VERIFY_LOCK_OWNER_THEN_RECOVER',runtime:'NOT_VERIFIED'};
    const {docs,before}=load(root), r=report({...docs,repo:'_audit/_audit'});
    return {mode:'READ_ONLY',provider_calls:0,groups:r.groups,registered_projects:Object.keys(docs.registry.projects).length,
      state_sha256:before.state,ledger_status:require('./topic-ledger-audit').audit(docs.registry,docs.state,[],docs.labels).status,
      pending_transaction:fs.existsSync(journalPath(root)),runtime:'NOT_VERIFIED',group_project_limit_ceiling:10};
  }
  if(command==='plan-project' || command==='plan-group') {
    if(!opts['--request'] || !opts['--plan']) fail('REQUEST_AND_PRIVATE_PLAN_REQUIRED');
    if(fs.existsSync(journalPath(root))) fail('RECOVER_PENDING_TRANSACTION_FIRST');
    const plan=makePlan(root,command.slice(5),JSON.parse(fs.readFileSync(opts['--request'],'utf8')));
    // Never overwrite any source file or an existing private plan.
    const fd=fs.openSync(opts['--plan'],'wx',0o600);
    try{fs.writeFileSync(fd,encode(plan));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    return {...plan.summary,changed_files:Object.keys(plan.after).length,plan_sha256:hash(encode(plan)),provider_calls:0,runtime:'NOT_VERIFIED'};
  }
  if(command==='apply') {
    if(!opts['--plan'] || !opts['--digest']) fail('PLAN_AND_DIGEST_REQUIRED');
    return apply(root,JSON.parse(fs.readFileSync(opts['--plan'],'utf8')),opts['--digest']);
  }
  if(command==='recover') return locked(root,()=>rollForward(root,JSON.parse(fs.readFileSync(journalPath(root),'utf8'))));
  fail('COMMAND_REQUIRED');
}
if(require.main===module) {try{console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}catch(e){console.error('REGISTRATION_ERROR='+(/^[A-Z_]+$/.test(e.message)?e.message:e.code || 'INVALID_INPUT'));process.exitCode=1;}}
module.exports={capacity,makePlan,apply,rollForward,main,hash,encode,FILES};

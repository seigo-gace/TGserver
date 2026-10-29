#!/usr/bin/env node
"use strict";
// Read-only ZERO onboarding report. Source registration is never runtime proof.
const path = require('node:path');
const { audit, readJsonFile } = require('./topic-ledger-audit');
function report({registry, state, labels, map, manifest, repo, stream = 'default'}) {
  if (map.generation !== 'TGserver ZERO' || map.schema_version !== 1) throw new Error('ZERO_MAP_REQUIRED');
  for (const [name, project] of Object.entries(manifest)) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || !registry.projects[project]) throw new Error('SYSTEM_MANIFEST_INVALID');
  }
  const groups = Object.entries(registry.groups).map(([id, group]) => ({
    group: id, registered_projects: group.projects.length,
    ledger_topic_routes: group.projects.reduce((count, project) => count + Object.keys(state[project] || {}).length, 0),
    free_project_slots: Math.max(0, Math.min(10, group.capacity.max_projects, Math.floor((group.capacity.max_topics ?? 50)/5)) - group.projects.length),
    planned_topics: group.projects.length * 5,
    operational_topic_budget: Math.min(10, group.capacity.max_projects, Math.floor((group.capacity.max_topics ?? 50)/5)) * 5,
  }));
  // Validate the whole registry/state, even when a requested repo is not mapped.
  const ledger = audit(registry, state, [], labels);
  if (!map.repos || Array.isArray(map.repos) || typeof map.repos !== 'object') throw new Error('ZERO_MAP_INVALID');
  const repoIdentities = new Set();
  for (const [repository, streams] of Object.entries(map.repos)) {
    if(repoIdentities.has(repository.toLowerCase())) throw new Error('DUPLICATE_REPOSITORY_IDENTITY');
    repoIdentities.add(repository.toLowerCase());
    if (!/^[^/\s]+\/[^/\s]+$/.test(repository) || !streams || Array.isArray(streams) || typeof streams !== 'object' || !Object.keys(streams).length) throw new Error('ZERO_MAP_INVALID');
    for (const [name, id] of Object.entries(streams)) {
      if (!name.trim() || /[\r\n]/.test(name) || ['__proto__','constructor','prototype'].includes(name) || typeof id !== 'string' || !registry.projects[id]) throw new Error('READER_MAP_REGISTRY_MISMATCH');
    }
  }
  const project = map.repos?.[repo]?.[stream];
  if (project && !registry.projects[project]) throw new Error('READER_MAP_REGISTRY_MISMATCH');
  const routes = project ? ledger.projects.find(p => p.project_id === project) : null;
  return {
    schema: 'tgzero.project-onboarding-audit.v1', mode: 'READ_ONLY', writes: 0, provider_calls: 0,
    repo, stream, project_id: project || null, groups,
    source_registration: project ? 'REGISTERED' : 'REPO_STREAM_NOT_MAPPED',
    topic_ledger: routes ? (routes.routes.every(r => r.status === 'PRESENT') ? 'COMPLETE' : 'INCOMPLETE_RECONCILE_BEFORE_CREATE') : 'NOT_SELECTED',
    system_sources: Object.entries(manifest).filter(([,id]) => id === project).map(([name]) => name),
    system_capture: 'RUNTIME_NOT_VERIFIED', development_producer: 'RUNTIME_NOT_VERIFIED',
    telegram_raw: 'NOT_VERIFIED', search: 'NOT_VERIFIED',
    next: !project ? 'CHECK_EXISTING_REGISTRY_AND_REPO_AUTHORITY_BEFORE_ADDITIVE_REGISTRATION' :
      routes.routes.some(r => r.status !== 'PRESENT') ? 'AUDIT_LIVE_BACKUPS_AND_PROVIDER_HISTORY_DO_NOT_RECREATE' :
      'VERIFY_LOADED_RUNTIME_MAP_AND_PRODUCER_THEN_CORRELATE_SAME_EVENT_RAW_AND_SEARCH',
  };
}
function main() {
  const args = process.argv.slice(2), opts = {};
  const allowed = new Set(['repo','stream','registry','state','labels','map','manifest']);
  for (let i=0;i<args.length;i+=2) {
    const key=args[i].replace(/^--/,'');
    if (!args[i].startsWith('--') || !allowed.has(key) || opts[key] || !args[i+1] || args[i+1].startsWith('--')) throw new Error('INVALID_ARGUMENT');
    opts[key]=args[i+1];
  }
  if (!opts.repo) throw new Error('REPO_REQUIRED');
  const root=path.resolve(__dirname,'..');
  const defaults={registry:'storage-registry.json',state:'.tgs-state/topics.json',labels:'config/topic-display-labels.json',map:'.github/tgserver-zero-project-map.json',manifest:'collector/server-log-projects.json'};
  const inputs=Object.fromEntries(Object.entries(defaults).map(([key,file])=>[key,readJsonFile(opts[key] || path.join(root,file))]));
  const result=report({...inputs,repo:opts.repo,stream:opts.stream});
  console.log(JSON.stringify(result,null,2));
  if (result.source_registration !== 'REGISTERED' || result.topic_ledger !== 'COMPLETE') process.exitCode=2;
}
if(require.main===module) {try{main();}catch(e){console.error('ONBOARDING_AUDIT_ERROR='+e.message);process.exitCode=1;}}
module.exports={report};

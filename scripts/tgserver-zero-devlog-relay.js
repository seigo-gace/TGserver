'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

const PREFIX = '[DEVLOG]';
const RELAY_REPOSITORY = 'seigo-gace/TGserver';
const SCHEMA = 'gace.development.event.v1';
const TRUSTED_COMMENT_ACTORS = new Set(['seigo-gace','chatgpt-codex-connector[bot]']);
const ALLOWED_KEYS = new Set([
  'kind','occurred_at','session_id','sequence','repo','stream','event_type','severity',
  'summary','outcome','evidence','privacy','source_instance','task_issue','branch',
  'commit_sha','pr_number','workflow_run_id','artifact_id','environment','policy','request_id',
]);
const PRIVACY_KEYS = new Set(['redacted','contains_internal_reasoning']);
const EVENT_TYPES = new Set([
  'SESSION_START','MASTER_INSTRUCTION','FOUND','FAILED','BLOCKER','REPLAN','MUTATION',
  'TEST_RESULT','COMMIT','PUSH','PR_UPDATE','CI_RESULT','APPROVAL_BOUNDARY','DEPLOY',
  'RUNTIME_VERIFY','SESSION_END','HANDOFF',
]);
const OUTCOMES = new Set(['PASS','FAIL','BLOCKED','NOT_RUN','NOT_VERIFIED','OBSERVED','UNKNOWN','N_A']);
const SEVERITIES = new Set(['error','warn','info','debug','trace']);
const SECRET_LIKE = /(?:-----BEGIN [^-]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:ghp_|github_pat_|whsec_)[A-Za-z0-9_]{8,}|(?:api[_-]?key|secret|password|passwd|token|access[_-]?token|refresh[_-]?token|credential)\s*[:=]\s*["']?[^\s"',;}]{8,})/i;
const REASONING_LIKE = /(?:^|\b)(?:analysis|reasoning|chain[-_\s]*of[-_\s]*thought|internal[-_\s]*reasoning)\s*[:=]/i;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function safeString(value, code, max = 4000) {
  if (typeof value !== 'string' || value.length < 1 || value.length > max) fail(code);
  if (SECRET_LIKE.test(value)) fail('SECRET_LIKE_CONTENT_REJECTED');
  if (REASONING_LIKE.test(value)) fail('INTERNAL_REASONING_FORBIDDEN');
  return value;
}
function resolveStream(projectMap, repo, requestedStream) {
  const repoMap = projectMap?.repos?.[repo];
  if (!repoMap || typeof repoMap !== 'object' || Array.isArray(repoMap)) fail('UNREGISTERED_REPOSITORY');
  let stream = requestedStream;
  if (!stream) {
    const keys = Object.keys(repoMap);
    if (keys.length !== 1 || !repoMap.default) fail('STREAM_REQUIRED');
    stream = 'default';
  }
  if (typeof stream !== 'string' || !repoMap[stream]) fail('UNREGISTERED_STREAM');
  return stream;
}
function computeEventId(event) {
  return crypto.createHash('sha256').update([
    event.schema,event.source_surface,event.project.repository,event.project.stream,
    event.session_id,String(event.sequence),
  ].join('\n'),'utf8').digest('hex');
}
function parseComment(event, projectMap) {
  if (event?.action !== 'created') fail('INVALID_ACTION');
  if (event?.repository?.full_name !== RELAY_REPOSITORY) fail('INVALID_RELAY_REPOSITORY');
  const owner = event?.repository?.owner?.login;
  const actor = event?.comment?.user?.login;
  if (owner !== 'seigo-gace' || !TRUSTED_COMMENT_ACTORS.has(actor)) fail('TRUSTED_ACTOR_REQUIRED');
  if (event?.issue?.pull_request) fail('PULL_REQUEST_COMMENT_REJECTED');
  const body = event?.comment?.body;
  if (typeof body !== 'string' || !body.startsWith(PREFIX)) fail('INVALID_DEVLOG_PREFIX');
  let raw;
  try { raw = JSON.parse(body.slice(PREFIX.length).trim()); } catch { fail('INVALID_JSON_BODY'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_REQUEST_OBJECT');
  for (const key of Object.keys(raw)) if (!ALLOWED_KEYS.has(key)) fail('UNKNOWN_REQUEST_FIELD:' + key);
  if (raw.kind !== 'gace-chat-devlog') fail('INVALID_KIND');
  if (typeof raw.occurred_at !== 'string' || !RFC3339_UTC.test(raw.occurred_at) || Number.isNaN(Date.parse(raw.occurred_at))) fail('INVALID_OCCURRED_AT');
  safeString(raw.session_id,'INVALID_SESSION_ID',200);
  if (!Number.isSafeInteger(raw.sequence) || raw.sequence < 1) fail('INVALID_SEQUENCE');
  safeString(raw.repo,'INVALID_REPOSITORY',200);
  if (!EVENT_TYPES.has(raw.event_type)) fail('INVALID_EVENT_TYPE');
  if (!SEVERITIES.has(raw.severity)) fail('INVALID_SEVERITY');
  safeString(raw.summary,'INVALID_SUMMARY',4000);
  if (!OUTCOMES.has(raw.outcome)) fail('INVALID_OUTCOME');
  if (raw.request_id !== undefined && (typeof raw.request_id !== 'string' || !/^req_[a-f0-9]{24}$/.test(raw.request_id))) fail('INVALID_REQUEST_ID');
  const evidence = raw.evidence === undefined ? [] : raw.evidence;
  if (!Array.isArray(evidence) || evidence.length > 20) fail('INVALID_EVIDENCE');
  for (const item of evidence) safeString(item,'INVALID_EVIDENCE_ITEM',2048);
  if (!raw.privacy || typeof raw.privacy !== 'object' || Array.isArray(raw.privacy)) fail('INVALID_PRIVACY');
  for (const key of Object.keys(raw.privacy)) if (!PRIVACY_KEYS.has(key)) fail('UNKNOWN_PRIVACY_FIELD:' + key);
  if (raw.privacy.redacted !== true || raw.privacy.contains_internal_reasoning !== false) fail('INVALID_PRIVACY');

  const stream = resolveStream(projectMap, raw.repo, raw.stream);
  const canonical = {
    schema: SCHEMA,
    event_id: '',
    occurred_at: raw.occurred_at,
    source_surface: 'chat',
    session_id: raw.session_id,
    sequence: raw.sequence,
    project: { repository: raw.repo, stream },
    log_domain: 'development',
    event_type: raw.event_type,
    severity: raw.severity,
    summary: raw.summary,
    outcome: raw.outcome,
    privacy: { redacted: true },
  };
  for (const key of ['source_instance','task_issue','branch','commit_sha','pr_number','workflow_run_id','artifact_id','environment','policy','request_id']) {
    if (raw[key] !== undefined) canonical[key] = raw[key];
  }
  if (evidence.length) canonical.evidence = evidence;
  canonical.event_id = computeEventId(canonical);
  return canonical;
}
function requestMode(mapPath,eventPath,outputPath,metaPath) {
  const map = JSON.parse(fs.readFileSync(mapPath,'utf8'));
  const gh = JSON.parse(fs.readFileSync(eventPath,'utf8'));
  const canonical = parseComment(gh,map);
  fs.writeFileSync(outputPath, JSON.stringify(canonical,null,2) + '\n');
  fs.writeFileSync(metaPath, JSON.stringify({
    schema:'gace-chat-devlog-relay-meta/v1',
    event_id:canonical.event_id,
    repository:canonical.project.repository,
    stream:canonical.project.stream,
    session_id:canonical.session_id,
    sequence:canonical.sequence,
    event_type:canonical.event_type,
    outcome:canonical.outcome,
    ...(canonical.request_id ? {request_id:canonical.request_id} : {}),
  },null,2) + '\n');
  console.log('DEVLOG_EVENT_ID=' + canonical.event_id);
  console.log('DEVLOG_REPOSITORY=' + canonical.project.repository);
  console.log('DEVLOG_STREAM=' + canonical.project.stream);
}
if (require.main === module) {
  try {
    const [mode,...args] = process.argv.slice(2);
    if (mode !== 'request' || args.length !== 4) fail('USAGE_ERROR');
    requestMode(...args);
  } catch (error) {
    console.error('CHAT_DEVLOG_RELAY_ERROR=' + (error?.code || error?.message || 'UNKNOWN'));
    process.exit(2);
  }
}
module.exports = { parseComment, resolveStream, computeEventId };

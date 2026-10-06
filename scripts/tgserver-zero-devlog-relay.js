'use strict';

const fs = require('node:fs');

const PREFIX = '[DEVLOG]';
const RELAY_REPOSITORY = 'seigo-gace/TGserver';
const ALLOWED_KEYS = new Set([
  'kind', 'event_id', 'occurred_at', 'source_surface', 'session_id', 'sequence',
  'repo', 'stream', 'event_type', 'severity', 'summary', 'outcome', 'evidence', 'privacy',
]);
const PRIVACY_KEYS = new Set(['redacted', 'contains_internal_reasoning']);
const EVENT_TYPES = new Set([
  'SESSION_START', 'MASTER_INSTRUCTION', 'FOUND', 'FAILED', 'BLOCKER', 'REPLAN',
  'MUTATION', 'TEST_RESULT', 'COMMIT', 'PUSH', 'PR_UPDATE', 'CI_RESULT',
  'APPROVAL_BOUNDARY', 'DEPLOY', 'RUNTIME_VERIFY', 'SESSION_END', 'HANDOFF',
]);
const OUTCOMES = new Set(['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN', 'NOT_VERIFIED', 'OBSERVED', 'UNKNOWN', 'N_A']);
const SEVERITIES = new Set(['error', 'warn', 'info', 'debug', 'trace']);
const SECRET_LIKE = /(?:-----BEGIN [^-]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:ghp_|github_pat_|whsec_)[A-Za-z0-9_]{8,}|(?:api[_-]?key|secret|password|passwd|token|access[_-]?token|refresh[_-]?token|credential)\s*[:=]\s*["']?[^\s"',;}]{8,})/i;
const REASONING_LIKE = /(?:^|\b)(?:analysis|reasoning|chain[-_\s]*of[-_\s]*thought|internal[-_\s]*reasoning)\s*[:=]/i;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const HTTP_TIMEOUT_MS = 20_000;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function assertSafeString(value, code) {
  if (SECRET_LIKE.test(value)) fail(`SECRET_LIKE_${code}_REJECTED`);
  if (REASONING_LIKE.test(value)) fail('INTERNAL_REASONING_FORBIDDEN');
}

function resolveProject(projectMap, repo, requestedStream) {
  const repoMap = projectMap?.repos?.[repo];
  if (!repoMap || typeof repoMap !== 'object' || Array.isArray(repoMap)) fail('UNREGISTERED_REPO');

  let stream = requestedStream;
  if (stream === undefined || stream === null || stream === '') {
    const keys = Object.keys(repoMap);
    if (keys.length !== 1 || !repoMap.default) fail('STREAM_REQUIRED');
    stream = 'default';
  }
  if (typeof stream !== 'string' || !repoMap[stream]) fail('UNREGISTERED_STREAM');

  const projectId = repoMap[stream];
  if (typeof projectId !== 'string' || !/^P\d+$/.test(projectId)) fail('INVALID_PROJECT_MAP');
  return { stream, projectId };
}

function parseComment(event, projectMap) {
  if (event?.action !== 'created') fail('INVALID_ACTION');
  if (event?.repository?.full_name !== RELAY_REPOSITORY) fail('INVALID_RELAY_REPOSITORY');
  const owner = event?.repository?.owner?.login;
  if (owner !== 'seigo-gace' || event?.comment?.user?.login !== owner) fail('OWNER_ONLY');
  if (event?.issue?.pull_request) fail('PULL_REQUEST_COMMENT_REJECTED');

  const comment = event?.comment?.body;
  if (typeof comment !== 'string' || !comment.startsWith(PREFIX)) fail('INVALID_DEVLOG_PREFIX');
  const payloadText = comment.slice(PREFIX.length).trim();
  if (!payloadText) fail('EMPTY_DEVLOG_PAYLOAD');

  let raw;
  try { raw = JSON.parse(payloadText); }
  catch { fail('INVALID_JSON_BODY'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_REQUEST_OBJECT');
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) fail(`UNKNOWN_REQUEST_FIELD:${key}`);
  }

  if (raw.kind !== 'tgserver-zero-devlog') fail('INVALID_KIND');
  if (typeof raw.event_id !== 'string' || !/^[0-9a-f]{64}$/.test(raw.event_id)) fail('INVALID_EVENT_ID');
  if (typeof raw.occurred_at !== 'string' || !RFC3339_UTC.test(raw.occurred_at) || Number.isNaN(Date.parse(raw.occurred_at))) fail('INVALID_OCCURRED_AT');
  if (raw.source_surface !== 'chat') fail('INVALID_SOURCE_SURFACE');
  if (typeof raw.session_id !== 'string' || raw.session_id.length < 1 || raw.session_id.length > 200) fail('INVALID_SESSION_ID');
  assertSafeString(raw.session_id, 'SESSION_ID');
  if (!Number.isSafeInteger(raw.sequence) || raw.sequence < 1) fail('INVALID_SEQUENCE');
  if (typeof raw.repo !== 'string' || raw.repo.length < 1 || raw.repo.length > 200) fail('INVALID_REPO');
  if (!EVENT_TYPES.has(raw.event_type)) fail('INVALID_EVENT_TYPE');
  if (!SEVERITIES.has(raw.severity)) fail('INVALID_SEVERITY');
  if (typeof raw.summary !== 'string' || raw.summary.length < 1 || raw.summary.length > 4000) fail('INVALID_SUMMARY');
  assertSafeString(raw.summary, 'SUMMARY');
  if (!OUTCOMES.has(raw.outcome)) fail('INVALID_OUTCOME');

  const evidence = raw.evidence === undefined ? [] : raw.evidence;
  if (!Array.isArray(evidence) || evidence.length > 20) fail('INVALID_EVIDENCE');
  for (const item of evidence) {
    if (typeof item !== 'string' || item.length < 1 || item.length > 1024) fail('INVALID_EVIDENCE_ITEM');
    assertSafeString(item, 'EVIDENCE');
  }

  if (!raw.privacy || typeof raw.privacy !== 'object' || Array.isArray(raw.privacy)) fail('INVALID_PRIVACY');
  for (const key of Object.keys(raw.privacy)) {
    if (!PRIVACY_KEYS.has(key)) fail(`UNKNOWN_PRIVACY_FIELD:${key}`);
  }
  if (raw.privacy.redacted !== true || raw.privacy.contains_internal_reasoning !== false) fail('INVALID_PRIVACY');

  const { stream, projectId } = resolveProject(projectMap, raw.repo, raw.stream);
  const storedEvent = {
    schema: 'tgserver-zero-chat-devlog/v1',
    event_id: raw.event_id,
    occurred_at: raw.occurred_at,
    source_surface: 'chat',
    session_id: raw.session_id,
    sequence: raw.sequence,
    project: { repository: raw.repo, stream },
    event_type: raw.event_type,
    severity: raw.severity,
    summary: raw.summary,
    outcome: raw.outcome,
    evidence,
    privacy: { redacted: true, contains_internal_reasoning: false },
    text: raw.summary,
  };
  const request = {
    project_id: projectId,
    severity: raw.severity,
    message: JSON.stringify(storedEvent),
    hint: 'gace-chat-devlog',
    event_timestamp: raw.occurred_at,
  };
  const meta = {
    schema: 'tgserver-zero-chat-devlog-meta/v1',
    event_id: raw.event_id,
    repo: raw.repo,
    stream,
    project_id: projectId,
    session_id: raw.session_id,
    sequence: raw.sequence,
    event_type: raw.event_type,
    outcome: raw.outcome,
  };
  return { request, meta };
}

function buildHeaders(clientId, clientSecret) {
  if (!clientId || !clientSecret) fail('CLOUDFLARE_SERVICE_TOKEN_MISSING');
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'CF-Access-Client-Id': clientId,
    'CF-Access-Client-Secret': clientSecret,
  };
}

async function sendEvent({ baseUrl, request, meta, clientId, clientSecret, fetchImpl = fetch }) {
  const normalizedBase = String(baseUrl || '').replace(/\/$/, '');
  if (!/^https:\/\/[^/]+(?:\/.*)?$/i.test(normalizedBase)) fail('LEGACY_TGSERVER_URL_INVALID');
  const headers = buildHeaders(clientId, clientSecret);

  let response;
  try {
    response = await fetchImpl(`${normalizedBase}/ingest`, {
      method: 'POST', headers, body: JSON.stringify(request), signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    fail('INGEST_TRANSPORT_FAILED');
  }

  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch { fail('INVALID_INGEST_RESPONSE'); }
  if (!response.ok) fail(`INGEST_HTTP_${response.status}`);
  if (!['accepted', 'duplicate'].includes(body?.status) || typeof body?.hash !== 'string' || !body.hash) fail('INVALID_INGEST_RECEIPT');

  return {
    schema: 'tgserver-zero-chat-devlog-result/v1',
    event_id: meta.event_id,
    repo: meta.repo,
    stream: meta.stream,
    project_id: meta.project_id,
    ingest_status: body.status,
    hash: body.hash,
  };
}

function requestMode(mapPath, eventPath, requestPath, metaPath) {
  const projectMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const { request, meta } = parseComment(event, projectMap);
  fs.writeFileSync(requestPath, `${JSON.stringify(request)}\n`);
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`DEVLOG_EVENT_ID=${meta.event_id}`);
  console.log(`DEVLOG_REPO=${meta.repo}`);
  console.log(`DEVLOG_STREAM=${meta.stream}`);
  console.log(`DEVLOG_PROJECT_ID=${meta.project_id}`);
}

async function sendMode(baseUrl, requestPath, metaPath, resultPath) {
  const request = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const result = await sendEvent({
    baseUrl,
    request,
    meta,
    clientId: process.env.CF_ACCESS_CLIENT_ID || '',
    clientSecret: process.env.CF_ACCESS_CLIENT_SECRET || '',
  });
  fs.writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`DEVLOG_RELAY_STATUS=${result.ingest_status}`);
  console.log(`DEVLOG_EVENT_ID=${result.event_id}`);
  console.log(`DEVLOG_PROJECT_ID=${result.project_id}`);
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    if (mode === 'request' && args.length === 4) requestMode(...args);
    else if (mode === 'send' && args.length === 4) await sendMode(...args);
    else fail('USAGE_ERROR');
  }).catch((error) => {
    console.error(`TGZERO_DEVLOG_RELAY_ERROR=${error?.code || error?.message || 'UNKNOWN'}`);
    process.exit(2);
  });
}

module.exports = { parseComment, resolveProject, buildHeaders, sendEvent, assertSafeString };

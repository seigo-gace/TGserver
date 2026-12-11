'use strict';

const fs = require('node:fs');

const ALLOWED_REQUEST_KEYS = new Set([
  'kind',
  'repo',
  'stream',
  'query',
  'event_id',
  'hash',
  'sha256',
  'request_id',
  'severity',
  'from',
  'to',
  'purpose',
  'mode',
  'cursor',
]);
const SEVERITIES = new Set(['error', 'warn', 'info', 'debug', 'trace']);
const MODES = new Set(['search', 'audit_failures']);
const CURSOR_MAX_OFFSET = 100_000;
const FORBIDDEN_KEY = /(authorization|cookie|api[_-]?key|secret|password|private[_-]?key|access[_-]?token|refresh[_-]?token)/i;
const SECRET_LIKE_VALUE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|secret|password|access[_-]?token|refresh[_-]?token)\s*[:=]\s*["']?[^\s"',}]{8,})/i;

function fail(message) {
  const err = new Error(message);
  err.code = message;
  throw err;
}

function parseCursor(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'string') fail('INVALID_CURSOR');
  const match = value.match(/^v1:(?:(?:legacy|scope):)?(\d+)$/);
  if (!match) fail('INVALID_CURSOR');
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > CURSOR_MAX_OFFSET) fail('INVALID_CURSOR');
  return offset;
}

function rejectSecretLikeInput(value, code) {
  if (typeof value === 'string' && SECRET_LIKE_VALUE.test(value)) fail(code);
}

function parseIssueRequest(issueBody, projectMap) {
  let raw;
  try {
    raw = JSON.parse(issueBody || '');
  } catch {
    fail('INVALID_JSON_BODY');
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_REQUEST_OBJECT');
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_REQUEST_KEYS.has(key)) fail(`UNKNOWN_REQUEST_FIELD:${key}`);
  }
  if (raw.kind !== 'tgserver-zero-search') fail('INVALID_KIND');
  if (typeof raw.repo !== 'string' || !raw.repo) fail('INVALID_REPO');
  if (raw.query !== undefined && (typeof raw.query !== 'string' || raw.query.length > 1024)) fail('INVALID_QUERY');
  if (raw.purpose !== undefined && (typeof raw.purpose !== 'string' || raw.purpose.length > 512)) fail('INVALID_PURPOSE');
  rejectSecretLikeInput(raw.query, 'SECRET_LIKE_QUERY_REJECTED');
  rejectSecretLikeInput(raw.purpose, 'SECRET_LIKE_PURPOSE_REJECTED');
  if (raw.severity !== undefined && raw.severity !== null && !SEVERITIES.has(raw.severity)) fail('INVALID_SEVERITY');

  const mode = raw.mode === undefined || raw.mode === null || raw.mode === '' ? 'search' : raw.mode;
  if (typeof mode !== 'string' || !MODES.has(mode)) fail('INVALID_MODE');
  const startOffset = parseCursor(raw.cursor);
  const legacyCursor = typeof raw.cursor === 'string' && raw.cursor.startsWith('v1:legacy:');
  const scopeCursor = typeof raw.cursor === 'string' && raw.cursor.startsWith('v1:scope:');
  if (mode === 'audit_failures' && startOffset !== 0) fail('AUDIT_FAILURE_CURSOR_UNSUPPORTED');

  for (const key of ['from', 'to']) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) fail(`INVALID_${key.toUpperCase()}`);
    }
  }

  // Reject an inverted time window before reaching the shared TGserver API.
  // Otherwise a valid indexed log may be misreported as absent.
  if (raw.from && raw.to && Date.parse(raw.from) > Date.parse(raw.to)) fail('INVALID_TIME_RANGE');

  const repoMap = projectMap?.repos?.[raw.repo];
  if (!repoMap || typeof repoMap !== 'object') fail('UNREGISTERED_REPO');

  let stream = raw.stream;
  if (stream === undefined || stream === null || stream === '') {
    const keys = Object.keys(repoMap);
    if (keys.length !== 1 || !repoMap.default) fail('STREAM_REQUIRED');
    stream = 'default';
  }
  if (typeof stream !== 'string' || !repoMap[stream]) fail('UNREGISTERED_STREAM');

  const projectId = repoMap[stream];
  if (!/^P\d+$/.test(projectId)) fail('INVALID_PROJECT_MAP');

  const search = {
    query: raw.query || '',
    project_id: projectId,
  };
  for (const [key, pattern] of [
    ['event_id', /^[a-f0-9]{64}$/],
    ['hash', /^[a-f0-9]{16}$/],
    ['sha256', /^[a-f0-9]{64}$/],
    ['request_id', /^req_[a-f0-9]{24}$/],
  ]) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'string' || !pattern.test(raw[key])) fail('INVALID_SEARCH_IDENTITY:' + key);
      search[key] = raw[key];
    }
  }
  let inferredIdentity = null;
  // Existing callers pass an entire request/event ID as query; promote it without requiring caller changes.
  if (mode === 'search' && !search.event_id && !search.hash && !search.request_id && !search.sha256) {
    const q = search.query.trim();
    const key = /^req_[a-f0-9]{24}$/.test(q) ? 'request_id' : /^[a-f0-9]{64}$/i.test(q) ? 'sha256' : null;
    if (key) { search[key] = q.toLowerCase(); search.query = ''; inferredIdentity = key; }
  }
  if ((legacyCursor || scopeCursor) && (mode !== 'search' || !['event_id','hash','request_id','sha256'].some(k => search[k]))) fail('INVALID_LEGACY_CURSOR');
  for (const key of ['severity', 'from', 'to']) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') search[key] = value;
  }

  const meta = {
    generation: 'TGserver ZERO',
    repo: raw.repo,
    stream,
    project_id: projectId,
    purpose: raw.purpose || '',
    mode,
    start_offset: startOffset,
    cursor: startOffset === 0 ? null : `v1:${scopeCursor?'scope:':legacyCursor?'legacy:':''}${startOffset}`,
    legacy_identity_cursor: legacyCursor,
    scope_identity_cursor: scopeCursor,
    inferred_identity_query: inferredIdentity,
  };
  return { search, meta };
}

function scrub(value) {
  if (value == null) return value;
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .replace(/(?:api[_-]?key|secret|password|token)\s*[:=]\s*\S+/gi, (m) => `${m.split(/[:=]/)[0]}=[REDACTED]`);
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = FORBIDDEN_KEY.test(key) ? '[REDACTED]' : scrub(child);
    }
    return out;
  }
  return value;
}

function requestMode(mapPath, eventPath, requestPath, metaPath) {
  const projectMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const issueBody = event?.issue?.body;
  const { search, meta } = parseIssueRequest(issueBody, projectMap);
  fs.writeFileSync(requestPath, `${JSON.stringify(search)}\n`);
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`TGZERO_REPO=${meta.repo}`);
  console.log(`TGZERO_STREAM=${meta.stream}`);
  console.log(`TGZERO_PROJECT_ID=${meta.project_id}`);
  console.log(`TGZERO_MODE=${meta.mode}`);
  console.log(`TGZERO_START_OFFSET=${meta.start_offset}`);
  console.log(`TGZERO_FILTER_KEYS=${Object.keys(search).join(',')}`);
}

function sanitizeMode(rawPath, outputPath) {
  const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
  const safe = scrub(raw);
  fs.writeFileSync(outputPath, `${JSON.stringify(safe, null, 2)}\n`);
  const hits = Array.isArray(raw?.hits) ? raw.hits.length : 0;
  const estimated = Number.isFinite(raw?.estimatedTotalHits) ? raw.estimatedTotalHits : '';
  console.log(`TGZERO_SEARCH_HITS=${hits}`);
  console.log(`TGZERO_ESTIMATED_TOTAL_HITS=${estimated}`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `hits=${hits}\n`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `estimated_total_hits=${estimated}\n`);
  }
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === 'request' && args.length === 4) requestMode(...args);
    else if (mode === 'sanitize' && args.length === 2) sanitizeMode(...args);
    else fail('USAGE_ERROR');
  } catch (err) {
    console.error(`TGZERO_BRIDGE_ERROR=${err?.code || err?.message || 'UNKNOWN'}`);
    process.exit(2);
  }
}

module.exports = { parseIssueRequest, parseCursor, scrub, rejectSecretLikeInput };

'use strict';

const fs = require('node:fs');

const ALLOWED_REQUEST_KEYS = new Set([
  'kind',
  'repo',
  'workspace',
  'stream',
  'query',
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
  const match = value.match(/^v1:(\d+)$/);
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
  if (raw.repo !== undefined && (typeof raw.repo !== 'string' || !raw.repo)) fail('INVALID_REPO');
  if (raw.workspace !== undefined && (typeof raw.workspace !== 'string' || !raw.workspace)) fail('INVALID_WORKSPACE');
  const hasRepo = typeof raw.repo === 'string' && raw.repo.length > 0;
  const hasWorkspace = typeof raw.workspace === 'string' && raw.workspace.length > 0;
  if (!hasRepo && !hasWorkspace) fail('IDENTITY_REQUIRED');
  if (hasRepo && hasWorkspace) fail('IDENTITY_CONFLICT');
  if (raw.query !== undefined && (typeof raw.query !== 'string' || raw.query.length > 1024)) fail('INVALID_QUERY');
  if (raw.purpose !== undefined && (typeof raw.purpose !== 'string' || raw.purpose.length > 512)) fail('INVALID_PURPOSE');
  rejectSecretLikeInput(raw.query, 'SECRET_LIKE_QUERY_REJECTED');
  rejectSecretLikeInput(raw.purpose, 'SECRET_LIKE_PURPOSE_REJECTED');
  if (raw.severity !== undefined && raw.severity !== null && !SEVERITIES.has(raw.severity)) fail('INVALID_SEVERITY');

  const mode = raw.mode === undefined || raw.mode === null || raw.mode === '' ? 'search' : raw.mode;
  if (typeof mode !== 'string' || !MODES.has(mode)) fail('INVALID_MODE');
  const startOffset = parseCursor(raw.cursor);
  if (mode === 'audit_failures' && startOffset !== 0) fail('AUDIT_FAILURE_CURSOR_UNSUPPORTED');

  for (const key of ['from', 'to']) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) fail(`INVALID_${key.toUpperCase()}`);
    }
  }

  const identityMap = hasRepo
    ? projectMap?.repos?.[raw.repo]
    : projectMap?.workspaces?.[raw.workspace];
  if (!identityMap || typeof identityMap !== 'object') {
    fail(hasRepo ? 'UNREGISTERED_REPO' : 'UNREGISTERED_WORKSPACE');
  }

  let stream = raw.stream;
  if (stream === undefined || stream === null || stream === '') {
    const keys = Object.keys(identityMap);
    if (keys.length !== 1 || !identityMap.default) fail('STREAM_REQUIRED');
    stream = 'default';
  }
  if (typeof stream !== 'string' || !identityMap[stream]) fail('UNREGISTERED_STREAM');

  const projectId = identityMap[stream];
  if (!/^P\d+$/.test(projectId)) fail('INVALID_PROJECT_MAP');

  const search = {
    query: raw.query || '',
    project_id: projectId,
  };
  for (const key of ['severity', 'from', 'to']) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') search[key] = value;
  }

  const meta = {
    generation: 'TGserver ZERO',
    repo: hasRepo ? raw.repo : null,
    workspace: hasWorkspace ? raw.workspace : null,
    identity_type: hasRepo ? 'repo' : 'workspace',
    stream,
    project_id: projectId,
    purpose: raw.purpose || '',
    mode,
    start_offset: startOffset,
    cursor: startOffset === 0 ? null : `v1:${startOffset}`,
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
  console.log(`TGZERO_IDENTITY_TYPE=${meta.identity_type}`);
  console.log(`TGZERO_REPO=${meta.repo || ''}`);
  console.log(`TGZERO_WORKSPACE=${meta.workspace || ''}`);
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

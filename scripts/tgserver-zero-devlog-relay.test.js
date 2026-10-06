'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseComment, sendEvent } = require('./tgserver-zero-devlog-relay');

const projectMap = { repos: { 'seigo-gace/TGserver': { default: 'P001' }, 'seigo-gace/debug-ai': { runtime: 'P004', kb: 'P005' } } };
const eventId = 'a'.repeat(64);

function payload(overrides = {}) {
  return {
    kind: 'tgserver-zero-devlog', event_id: eventId, occurred_at: '2026-10-06T06:30:00Z', source_surface: 'chat',
    session_id: 'chat-session-1', sequence: 1, repo: 'seigo-gace/TGserver', stream: 'default',
    event_type: 'MUTATION', severity: 'info', summary: 'bounded observable checkpoint', outcome: 'PASS',
    evidence: ['https://github.com/seigo-gace/TGserver/issues/50'],
    privacy: { redacted: true, contains_internal_reasoning: false }, ...overrides,
  };
}

function githubEvent(value = payload(), overrides = {}) {
  return {
    action: 'created', repository: { full_name: 'seigo-gace/TGserver', owner: { login: 'seigo-gace' } },
    issue: { number: 50, title: 'ZERO: relay GPT CHAT development events through owner-only GitHub comments' },
    comment: { user: { login: 'seigo-gace' }, body: `[DEVLOG]\n${JSON.stringify(value)}` }, ...overrides,
  };
}

test('builds a bounded legacy ingest request from an owner CHAT checkpoint', () => {
  const result = parseComment(githubEvent(), projectMap);
  assert.equal(result.request.project_id, 'P001');
  assert.equal(result.request.event_timestamp, '2026-10-06T06:30:00Z');
  assert.equal(result.request.hint, 'gace-chat-devlog');
  const stored = JSON.parse(result.request.message);
  assert.equal(stored.schema, 'tgserver-zero-chat-devlog/v1');
  assert.equal(stored.event_id, eventId);
  assert.equal(stored.text, payload().summary);
  assert.deepEqual(stored.project, { repository: 'seigo-gace/TGserver', stream: 'default' });
});

test('same comment produces the same request bytes for retry', () => {
  const one = parseComment(githubEvent(), projectMap);
  const two = parseComment(githubEvent(), projectMap);
  assert.equal(JSON.stringify(one.request), JSON.stringify(two.request));
});

test('requires explicit stream for multi-stream repository', () => {
  const value = payload({ repo: 'seigo-gace/debug-ai' });
  delete value.stream;
  assert.throws(() => parseComment(githubEvent(value), projectMap), /STREAM_REQUIRED/);
  assert.equal(parseComment(githubEvent({ ...value, stream: 'runtime' }), projectMap).request.project_id, 'P004');
});

test('rejects non-owner and pull request comments', () => {
  assert.throws(() => parseComment(githubEvent(payload(), { comment: { user: { login: 'someone-else' }, body: `[DEVLOG]\n${JSON.stringify(payload())}` } }), projectMap), /OWNER_ONLY/);
  assert.throws(() => parseComment(githubEvent(payload(), { issue: { number: 50, pull_request: { url: 'x' } } }), projectMap), /PULL_REQUEST_COMMENT_REJECTED/);
});

test('rejects caller project_id, command, arbitrary target url and unknown fields', () => {
  for (const extra of [{ project_id: 'P001' }, { command: 'rm -rf /' }, { url: 'https://attacker.invalid' }]) {
    assert.throws(() => parseComment(githubEvent(payload(extra)), projectMap), /UNKNOWN_REQUEST_FIELD/);
  }
});

test('rejects unregistered repositories and malformed stable event ids', () => {
  assert.throws(() => parseComment(githubEvent(payload({ repo: 'seigo-gace/not-mapped' })), projectMap), /UNREGISTERED_REPO/);
  assert.throws(() => parseComment(githubEvent(payload({ event_id: 'short' })), projectMap), /INVALID_EVENT_ID/);
});

test('rejects secret-like or internal-reasoning-like content', () => {
  assert.throws(() => parseComment(githubEvent(payload({ summary: 'Bearer abcdefghijklmnop' })), projectMap), /SECRET_LIKE_SUMMARY_REJECTED/);
  assert.throws(() => parseComment(githubEvent(payload({ summary: 'analysis: hidden chain details' })), projectMap), /INTERNAL_REASONING_FORBIDDEN/);
  assert.throws(() => parseComment(githubEvent(payload({ evidence: ['token=abcdefghijklmnop'] })), projectMap), /SECRET_LIKE_EVIDENCE_REJECTED/);
});

test('requires explicit privacy acknowledgement and CHAT surface', () => {
  assert.throws(() => parseComment(githubEvent(payload({ privacy: { redacted: false, contains_internal_reasoning: false } })), projectMap), /INVALID_PRIVACY/);
  assert.throws(() => parseComment(githubEvent(payload({ source_surface: 'codex' })), projectMap), /INVALID_SOURCE_SURFACE/);
});

test('sends only to fixed /ingest path with existing Cloudflare credentials', async () => {
  let observed;
  const parsed = parseComment(githubEvent(), projectMap);
  const result = await sendEvent({
    baseUrl: 'https://logs.example.test/', request: parsed.request, meta: parsed.meta, clientId: 'id', clientSecret: 'secret-value',
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'accepted', hash: 'hash-1' }) };
    },
  });
  assert.equal(observed.url, 'https://logs.example.test/ingest');
  assert.equal(observed.options.method, 'POST');
  assert.equal(observed.options.headers['CF-Access-Client-Id'], 'id');
  assert.equal(JSON.parse(observed.options.body).project_id, 'P001');
  assert.equal(result.ingest_status, 'accepted');
  assert.equal(result.event_id, eventId);
});

test('send fails closed for invalid URL, missing credentials and bad receipt', async () => {
  const parsed = parseComment(githubEvent(), projectMap);
  await assert.rejects(() => sendEvent({ baseUrl: 'http://127.0.0.1:3000', request: parsed.request, meta: parsed.meta, clientId: 'id', clientSecret: 'secret' }), /LEGACY_TGSERVER_URL_INVALID/);
  await assert.rejects(() => sendEvent({ baseUrl: 'https://logs.example.test', request: parsed.request, meta: parsed.meta, clientId: '', clientSecret: '' }), /CLOUDFLARE_SERVICE_TOKEN_MISSING/);
  await assert.rejects(() => sendEvent({ baseUrl: 'https://logs.example.test', request: parsed.request, meta: parsed.meta, clientId: 'id', clientSecret: 'secret', fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'rejected' }) }) }), /INVALID_INGEST_RECEIPT/);
});

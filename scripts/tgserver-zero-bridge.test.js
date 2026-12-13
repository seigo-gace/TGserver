'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseIssueRequest, parseCursor, scrub } = require('./tgserver-zero-bridge');

const projectMap = {
  repos: {
    'seigo-gace/TGserver': { default: 'P001' },
    'seigo-gace/debug-ai': { runtime: 'P004', kb: 'P005' },
  },
};

test('maps a single-stream repository without requiring stream', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    query: 'error marker',
    severity: 'error',
  });
  const result = parseIssueRequest(body, projectMap);
  assert.deepEqual(result.search, {
    query: 'error marker',
    project_id: 'P001',
    severity: 'error',
  });
  assert.equal(result.meta.stream, 'default');
  assert.equal(result.meta.mode, 'search');
  assert.equal(result.meta.start_offset, 0);
});

test('requires stream when one repository maps to multiple TGserver ZERO projects', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/debug-ai',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /STREAM_REQUIRED/);
});

test('maps an explicit multi-stream repository', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/debug-ai',
    stream: 'kb',
    from: '2026-10-01T00:00:00Z',
  });
  const result = parseIssueRequest(body, projectMap);
  assert.equal(result.search.project_id, 'P005');
  assert.equal(result.meta.stream, 'kb');
});

test('current project map registers all source-mapped single-stream repositories with dedicated IDs', () => {
  const mapPath = path.resolve(__dirname, '../.github/tgserver-zero-project-map.json');
  const currentMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const expected = {
    'seigo-gace/asteria': 'P007',
    'G-ACE-inc/server-core': 'P008',
    'seigo-gace/astera-app': 'P010',
    'seigo-gace/Libral-Vault': 'P011',
    'seigo-gace/modular-catalog': 'P012',
    'seigo-gace/webhook-gateway': 'P013',
    'seigo-gace/G-ACEserver': 'P015',
  };

  for (const [repo, projectId] of Object.entries(expected)) {
    const body = JSON.stringify({
      kind: 'tgserver-zero-search',
      repo,
    });
    const result = parseIssueRequest(body, currentMap);
    assert.equal(result.search.project_id, projectId);
    assert.equal(result.meta.stream, 'default');
  }
});

test('accepts only bounded continuation cursor format', () => {
  assert.equal(parseCursor('v1:2000'), 2000);
  assert.throws(() => parseCursor('2000'), /INVALID_CURSOR/);
  assert.throws(() => parseCursor('v1:100001'), /INVALID_CURSOR/);
});

test('audit failure mode cannot take an arbitrary continuation cursor', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    mode: 'audit_failures',
    cursor: 'v1:100',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /AUDIT_FAILURE_CURSOR_UNSUPPORTED/);
});

test('rejects secret-like issue input but does not reject normal token words', () => {
  const bad = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    query: 'Bearer abcdefghijklmnop',
  });
  assert.throws(() => parseIssueRequest(bad, projectMap), /SECRET_LIKE_QUERY_REJECTED/);

  const good = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    query: 'token refresh failed without credential value',
  });
  assert.doesNotThrow(() => parseIssueRequest(good, projectMap));
});

test('fails closed for an unregistered repository', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/not-registered',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /UNREGISTERED_REPO/);
});

test('rejects unknown request fields so issue text cannot become API options', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    command: 'rm -rf /',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /UNKNOWN_REQUEST_FIELD:command/);
});

test('scrubs secret-shaped keys and bearer/token text recursively', () => {
  const safe = scrub({
    authorization: 'Bearer abc',
    nested: {
      message: 'token=abc hello',
      keep: 'normal',
    },
  });
  assert.equal(safe.authorization, '[REDACTED]');
  assert.equal(safe.nested.message, 'token=[REDACTED] hello');
  assert.equal(safe.nested.keep, 'normal');
});

test('inverted date ranges fail clearly instead of returning false zero across projects', () => {
  const request={kind:'tgserver-zero-search',repo:'seigo-gace/TGserver',
    from:'2026-10-08T18:00:00Z',to:'2026-10-08T17:00:00Z'};
  assert.throws(()=>parseIssueRequest(JSON.stringify(request),projectMap),/INVALID_TIME_RANGE/);
  request.from='2026-10-08T17:00:00Z';
  assert.doesNotThrow(()=>parseIssueRequest(JSON.stringify(request),projectMap));
});

test('accepts exact identity filters while maintaining project scoping', () => {
  const base = { kind:'tgserver-zero-search', repo:'seigo-gace/TGserver' };
  const event_id = 'a'.repeat(64);
  const request_id = 'req_' + 'b'.repeat(24);
  assert.deepEqual(parseIssueRequest(JSON.stringify({...base,event_id,request_id}),projectMap).search,
    {query:'',project_id:'P001',event_id,request_id});
  assert.throws(() => parseIssueRequest(JSON.stringify({...base,event_id:'x" OR project_id=P002'}),projectMap), /INVALID_SEARCH_IDENTITY/);
});

test('existing bare request and event ID queries use exact lookup automatically',()=>{
 const base={kind:'tgserver-zero-search',repo:'seigo-gace/TGserver'};
 const id='req_'+'a'.repeat(24);
 assert.deepEqual(parseIssueRequest(JSON.stringify({...base,query:id}),projectMap).search,{query:'',project_id:'P001',request_id:id});
 assert.equal(parseIssueRequest(JSON.stringify({...base,query:id,cursor:'v1:legacy:100'}),projectMap).meta.legacy_identity_cursor,true);
 assert.throws(()=>parseIssueRequest(JSON.stringify({...base,query:'ordinary',cursor:'v1:legacy:100'}),projectMap),/INVALID_LEGACY_CURSOR/);
});

test("bare 64-hex search is a digest lookup while explicit canonical event_id remains strict",()=>{
 const base={kind:"tgserver-zero-search",repo:"seigo-gace/TGserver"};
 const sha256="A".repeat(64);
 assert.deepEqual(parseIssueRequest(JSON.stringify({...base,query:sha256}),projectMap).search,{query:"",project_id:"P001",sha256:sha256.toLowerCase()});
 assert.deepEqual(parseIssueRequest(JSON.stringify({...base,event_id:sha256.toLowerCase()}),projectMap).search,{query:"",project_id:"P001",event_id:sha256.toLowerCase()});
});

test("scope fallback cursor stays bound to exact identity and cannot become generic scan",()=>{
 const base={kind:"tgserver-zero-search",repo:"seigo-gace/TGserver",query:"req_"+"a".repeat(24)};
 assert.equal(parseIssueRequest(JSON.stringify({...base,cursor:"v1:scope:100"}),projectMap).meta.scope_identity_cursor,true);
 assert.throws(()=>parseIssueRequest(JSON.stringify({...base,query:"ordinary",cursor:"v1:scope:100"}),projectMap),/INVALID_LEGACY_CURSOR/);
});

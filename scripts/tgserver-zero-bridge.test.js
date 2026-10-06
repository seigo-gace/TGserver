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
  workspaces: {
    'ai-core': { default: 'P009' },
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


test('maps a registered workspace source without inventing a repository', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    workspace: 'ai-core',
  });
  const result = parseIssueRequest(body, projectMap);
  assert.equal(result.search.project_id, 'P009');
  assert.equal(result.meta.identity_type, 'workspace');
  assert.equal(result.meta.workspace, 'ai-core');
  assert.equal(result.meta.repo, null);
  assert.equal(result.meta.stream, 'default');
});

test('fails closed for an unknown workspace', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    workspace: 'not-registered',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /UNREGISTERED_WORKSPACE/);
});

test('requires exactly one identity source', () => {
  const missing = JSON.stringify({
    kind: 'tgserver-zero-search',
  });
  assert.throws(() => parseIssueRequest(missing, projectMap), /IDENTITY_REQUIRED/);

  const conflict = JSON.stringify({
    kind: 'tgserver-zero-search',
    repo: 'seigo-gace/TGserver',
    workspace: 'ai-core',
  });
  assert.throws(() => parseIssueRequest(conflict, projectMap), /IDENTITY_CONFLICT/);
});

test('direct project_id remains rejected for workspace requests', () => {
  const body = JSON.stringify({
    kind: 'tgserver-zero-search',
    workspace: 'ai-core',
    project_id: 'P009',
  });
  assert.throws(() => parseIssueRequest(body, projectMap), /UNKNOWN_REQUEST_FIELD:project_id/);
});

test('current project map registers ai-core only in workspace namespace', () => {
  const mapPath = path.resolve(__dirname, '../.github/tgserver-zero-project-map.json');
  const currentMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const result = parseIssueRequest(JSON.stringify({
    kind: 'tgserver-zero-search',
    workspace: 'ai-core',
  }), currentMap);
  assert.equal(result.search.project_id, 'P009');
  assert.equal(currentMap.repos['ai-core'], undefined);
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

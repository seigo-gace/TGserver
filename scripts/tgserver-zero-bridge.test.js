'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseIssueRequest, scrub } = require('./tgserver-zero-bridge');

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

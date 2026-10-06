'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PAGE_SIZE,
  MAX_PAGES,
  MAX_RECORDS,
  collectEvidence,
  failureLike,
} = require('./tgserver-zero-collect');

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function pagedFetch(total, apiMeta = {}) {
  return async (url, options = {}) => {
    if (url.endsWith('/health')) return response({ status: 'ok', version: 'test' });
    if (!url.endsWith('/search')) return response({}, 404);
    const request = JSON.parse(options.body || '{}');
    const offset = Number(request.offset || 0);
    const limit = Number(request.limit || 20);
    const end = Math.min(total, offset + limit);
    const hits = [];
    for (let i = offset; i < end; i += 1) {
      hits.push({
        id: `id-${i}`,
        project_id: 'P004',
        severity: 'info',
        message: `record ${i}`,
        timestamp: `2026-10-04T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
        event_timestamp: `2026-10-04T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
        ingested_at: '2026-10-04T01:00:00.000Z',
        telegram_message_ids: [1000 + i],
      });
    }
    return response({ hits, estimatedTotalHits: total, tgserver_zero: apiMeta });
  };
}

const base = {
  baseUrl: 'https://zero.test',
  request: { query: '', project_id: 'P004' },
  meta: {
    repo: 'seigo-gace/debug-ai',
    stream: 'runtime',
    project_id: 'P004',
    mode: 'search',
    start_offset: 0,
    purpose: 'test',
  },
  clientId: 'client-id',
  clientSecret: 'client-secret',
};

const healthyMeta = {
  index_search_verified: true,
  index_health: 'HEALTHY',
  latest_ingested_at: '2026-10-04T01:00:00.000Z',
  producer_verified: true,
  producer_verification_basis: 'INDEXED_NEW_SCHEMA_INGEST_EVIDENCE',
  index_coverage_state: 'FULL_INDEX_COVERAGE_NOT_PROVEN',
};

test('collects more than one page and reports full query completeness', async () => {
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(250, healthyMeta) });
  assert.equal(PAGE_SIZE, 100);
  assert.equal(evidence.RETURNED_COUNT, 250);
  assert.equal(evidence.ESTIMATED_TOTAL, 250);
  assert.equal(evidence.COMPLETE, true);
  assert.equal(evidence.SEARCH_COMPLETENESS, 'FULL_COMPLETE');
  assert.equal(evidence.NEXT_CURSOR, null);
  assert.equal(evidence.bounds.pages_fetched, 3);
  assert.equal(evidence.INDEX_COVERAGE_STATE, 'FULL_INDEX_COVERAGE_NOT_PROVEN');
});

test('safe bounds can never be reported as full completion', async () => {
  const total = MAX_RECORDS + 500;
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(total, healthyMeta) });
  assert.equal(MAX_PAGES * PAGE_SIZE, MAX_RECORDS);
  assert.equal(evidence.RETURNED_COUNT, MAX_RECORDS);
  assert.equal(evidence.COMPLETE, false);
  assert.equal(evidence.SEARCH_COMPLETENESS, 'PARTIAL_BOUND');
  assert.equal(evidence.NEXT_CURSOR, `v1:${MAX_RECORDS}`);
  assert.equal(evidence.REMAINING_ESTIMATE, 500);
  assert.match(evidence.REMAINING_STATE, /500/);
});

test('zero hits remain inconclusive when full index coverage is not proven', async () => {
  const evidence = await collectEvidence({ ...base, fetchImpl: pagedFetch(0, healthyMeta) });
  assert.equal(evidence.COMPLETE, true);
  assert.equal(evidence.RETURNED_COUNT, 0);
  assert.equal(evidence.NEGATIVE_EVIDENCE_STATE, 'INCONCLUSIVE_INDEX_COVERAGE_UNPROVEN');
});

test('zero hits distinguish unknown producer from verified absence', async () => {
  const evidence = await collectEvidence({
    ...base,
    fetchImpl: pagedFetch(0, {
      ...healthyMeta,
      latest_ingested_at: null,
      producer_verified: false,
      producer_verification_basis: 'NO_NEW_SCHEMA_INGEST_EVIDENCE',
    }),
  });
  assert.equal(evidence.NEGATIVE_EVIDENCE_STATE, 'INCONCLUSIVE_PRODUCER_UNKNOWN');
});


test('workspace identity is preserved in evidence metadata', async () => {
  const evidence = await collectEvidence({
    ...base,
    request: { query: '', project_id: 'P009' },
    meta: {
      repo: null,
      workspace: 'ai-core',
      identity_type: 'workspace',
      stream: 'default',
      project_id: 'P009',
      mode: 'search',
      start_offset: 0,
      purpose: 'workspace reader test',
    },
    fetchImpl: pagedFetch(0, healthyMeta),
  });
  assert.equal(evidence.repository, null);
  assert.equal(evidence.workspace, 'ai-core');
  assert.equal(evidence.identity_type, 'workspace');
  assert.equal(evidence.project_id, 'P009');
});

test('failure-like audit search catches internal failures independent of severity', () => {
  assert.equal(failureLike('status=FAIL severity=info'), true);
  assert.equal(failureLike('{"exit_code":9,"status":"done"}'), true);
  assert.equal(failureLike('{"exit_code":0,"status":"done"}'), false);
});

test('artifact sanitizer still removes secret-shaped result content', async () => {
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/health')) return response({ status: 'ok' });
    const request = JSON.parse(options.body || '{}');
    if (request.offset > 0) return response({ hits: [], estimatedTotalHits: 1, tgserver_zero: healthyMeta });
    return response({
      hits: [{
        id: 'secret-hit',
        project_id: 'P004',
        severity: 'info',
        message: 'token=abcdefghijk should not escape',
        timestamp: '2026-10-04T00:00:00.000Z',
        ingested_at: '2026-10-04T01:00:00.000Z',
      }],
      estimatedTotalHits: 1,
      tgserver_zero: healthyMeta,
    });
  };
  const evidence = await collectEvidence({ ...base, fetchImpl });
  assert.match(evidence.hits[0].message, /\[REDACTED\]/);
  assert.doesNotMatch(evidence.hits[0].message, /abcdefghijk/);
});

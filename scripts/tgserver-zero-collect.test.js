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

test('time range is post-filtered without sending unsupported string comparison to Meilisearch v1.7', async () => {
  const searchRequests = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/health')) return response({ status: 'ok' });
    const request = JSON.parse(options.body || '{}');
    searchRequests.push(request);
    return response({
      hits: [
        { id: 'a', project_id: 'P004', timestamp: '2026-10-04T00:00:00.000Z', message: 'a' },
        { id: 'b', project_id: 'P004', timestamp: '2026-10-04T01:00:00.000Z', message: 'b' },
        { id: 'c', project_id: 'P004', event_timestamp: '2026-10-04T02:00:00.000Z', timestamp: '2026-10-04T02:00:00.000Z', message: 'c' },
      ],
      estimatedTotalHits: 3,
      tgserver_zero: healthyMeta,
    });
  };
  const evidence = await collectEvidence({
    ...base,
    request: {
      ...base.request,
      from: '2026-10-04T01:00:00.000Z',
      to: '2026-10-04T02:00:00.000Z',
    },
    fetchImpl,
  });
  assert.equal(searchRequests.length, 1);
  assert.equal('from' in searchRequests[0], false);
  assert.equal('to' in searchRequests[0], false);
  assert.equal(evidence.RETURNED_COUNT, 2);
  assert.equal(evidence.ESTIMATED_TOTAL, 2);
  assert.equal(evidence.ESTIMATED_TOTAL_KIND, 'EXACT_POST_FILTER_COUNT');
  assert.equal(evidence.COMPLETE, true);
  assert.deepEqual(evidence.hits.map((hit) => hit.id), ['b', 'c']);
});

test('invalid time range fails closed before search', async () => {
  await assert.rejects(
    collectEvidence({
      ...base,
      request: {
        ...base.request,
        from: '2026-10-05T00:00:00Z',
        to: '2026-10-04T00:00:00Z',
      },
      fetchImpl: pagedFetch(1, healthyMeta),
    }),
    /SEARCH_TIME_RANGE_INVALID/,
  );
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

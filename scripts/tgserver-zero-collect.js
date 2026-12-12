'use strict';

const fs = require('node:fs');
const { scrub } = require('./tgserver-zero-bridge');

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_RECORDS = 2000;
const MAX_ARTIFACT_BYTES = 12 * 1024 * 1024;
const ARTIFACT_OVERHEAD_RESERVE = 256 * 1024;
const MAX_HIT_PAYLOAD_BYTES = MAX_ARTIFACT_BYTES - ARTIFACT_OVERHEAD_RESERVE;
const SEARCH_TIMEOUT_MS = 20_000;
const FAILURE_TERMS = ['FAIL', 'ERROR', 'UNKNOWN', 'BLOCKED', 'exit_code'];

function failureLike(message) {
  if (typeof message !== 'string') return false;
  return /\b(?:FAIL(?:ED|URE)?|ERROR|UNKNOWN|BLOCKED)\b/i.test(message)
    || /\bexit[_ -]?code\b\s*["']?\s*[:=]\s*["']?(?!0(?:\D|$))\d+/i.test(message);
}

function nextCursor(offset) {
  return Number.isSafeInteger(offset) && offset >= 0 ? `v1:${offset}` : null;
}

// The engine may drop words / use typo tolerance. Verify each requested term
// against returned content and identifiers before treating a candidate as a hit.
function matchesQuery(hit, query) {
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase();
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  if (!terms.length) return true;
  const fields = [hit.message, hit.id, hit.hash, hit.event_id, hit.project_id, hit.severity,
    ...(Array.isArray(hit.request_ids) ? hit.request_ids : []), ...(Array.isArray(hit.sha256s) ? hit.sha256s : [])].map(normalize);
  return terms.every(term => fields.some(field => field.includes(term)));
}

function hitKey(hit, fallback) {
  return typeof hit?.id === 'string' && hit.id ? hit.id : fallback;
}

function normalizeHit(hit) {
  const messageIds = Array.isArray(hit?.telegram_message_ids)
    ? hit.telegram_message_ids.filter((v) => Number.isSafeInteger(v) && v > 0)
    : Number.isSafeInteger(hit?.telegram_message_id) && hit.telegram_message_id > 0
      ? [hit.telegram_message_id]
      : [];
  return {
    ...hit,
    event_timestamp: typeof hit?.event_timestamp === 'string'
      ? hit.event_timestamp
      : typeof hit?.timestamp === 'string' ? hit.timestamp : null,
    ingested_at: typeof hit?.ingested_at === 'string' ? hit.ingested_at : null,
    telegram_message_ids: messageIds,
    telegram_correlation_scope: messageIds.length > 0
      ? (hit?.telegram_correlation_scope || 'legacy_or_batch')
      : null,
  };
}

function artifactBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

async function requestJson(url, options, fetchImpl = fetch, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))) {
  // Both existing bridge operations are read-only (health GET, search POST).
  // Retry only upstream 502/503/504. Do not hide persistent failures.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if ([502, 503, 504].includes(response.status) && attempt < 2) {
      await response.text(); // drain before retry
      console.log("TGZERO_TRANSIENT_UPSTREAM_RETRY=" + response.status + " attempt=" + (attempt + 1));
      await sleep(200 * (attempt + 1));
      continue;
    }
    const raw = await response.text();
    if (!response.ok) throw new Error("HTTP_" + response.status);
    let body;
    try { body = raw ? JSON.parse(raw) : {}; }
    catch { throw new Error("INVALID_JSON_RESPONSE:" + response.status); }
    return { status: response.status, body };
  }
  throw new Error("SEARCH_RETRY_EXHAUSTED");
}

function buildHeaders(clientId, clientSecret) {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'CF-Access-Client-Id': clientId,
    'CF-Access-Client-Secret': clientSecret,
  };
}

async function collectOneScan({
  baseUrl,
  headers,
  baseRequest,
  query,
  failureOnly,
  startOffset,
  remainingPages,
  remainingRecords,
  remainingBytes,
  fetchImpl,
  postFilter,
}) {
  const hits = [];
  const seen = new Set();
  let offset = startOffset;
  let pages = 0;
  let rawPositionsConsumed = 0;
  let estimatedFirst = null;
  let estimatedLast = null;
  let indexChanged = false;
  let duplicateShift = false;
  let stopReason = null;
  let apiMeta = null;
  let reachedNaturalEnd = false;
  let indexResultCap = null;

  while (pages < remainingPages && hits.length < remainingRecords) {
    const request = {
      ...baseRequest,
      query,
      offset,
      limit: PAGE_SIZE,
    };
    if (failureOnly) request.failure_only = true;
    else delete request.failure_only;

    let body;
    try {
      ({ body } = await requestJson(`${baseUrl}/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
      }, fetchImpl));
    } catch (error) {
      // A failed later page must not discard already recovered log evidence.
      // No page yielded -> keep the real error, never fake a successful query.
      if (pages === 0) throw error;
      const code = typeof error?.message === 'string' && /^HTTP_(?:502|503|504)$/.test(error.message)
        ? error.message : 'REQUEST_FAILURE';
      stopReason = 'UPSTREAM_' + code;
      break;
    }

    if (!body || !Array.isArray(body.hits)) {
      // A 200 page without hits is not proof of an empty index.
      // Previously this became COMPLETE=true, RETURNED_COUNT=0.
      if (pages === 0) throw new Error('SEARCH_RESPONSE_INVALID');
      stopReason = 'UPSTREAM_SEARCH_RESPONSE_INVALID';
      break;
    }
    const pendingSource = body.tgserver_zero?.result_source === "RAW_CONFIRMED_PENDING_INDEX";
    const pendingIncomplete = body.tgserver_zero?.pending_lookup_complete === false;
    const pageHits = body.hits;
    // Meili v1.7's default maxTotalHits is 1000; old runtimes do not expose it.
    // Never interpret reaching an unknown/capped window as exhaustion of the corpus.
    const configuredCap = body.tgserver_zero?.index_max_total_hits;
    indexResultCap = Number.isSafeInteger(configuredCap) && configuredCap > 0 ? configuredCap : 1000;
    const estimated = Number.isSafeInteger(body?.estimatedTotalHits) && body.estimatedTotalHits >= 0
      ? body.estimatedTotalHits
      : null;
    if (estimatedFirst === null) estimatedFirst = estimated;
    estimatedLast = estimated;
    if (estimatedFirst !== null && estimated !== null && estimated !== estimatedFirst) indexChanged = true;
    if (!apiMeta && body?.tgserver_zero && typeof body.tgserver_zero === 'object') apiMeta = body.tgserver_zero;

    let acceptedFromPage = 0;
    for (let i = 0; i < pageHits.length; i += 1) {
      const normalized = normalizeHit(pageHits[i]);
      const key = hitKey(normalized, `${offset}:${i}`);

      if (seen.has(key)) {
        duplicateShift = true;
        rawPositionsConsumed += 1;
        continue;
      }
      seen.add(key);
      if (postFilter && !postFilter(normalized)) {
        rawPositionsConsumed += 1;
        continue;
      }

      const candidate = [...hits, normalized];
      if (candidate.length > remainingRecords) {
        stopReason = 'MAX_RECORDS';
        break;
      }
      if (artifactBytes(candidate) > remainingBytes) {
        stopReason = 'MAX_ARTIFACT_BYTES';
        break;
      }
      hits.push(normalized);
      acceptedFromPage += 1;
      rawPositionsConsumed += 1;
    }

    pages += 1;
    if (pendingSource || pendingIncomplete) {
      stopReason = pendingSource ? "RAW_CONFIRMED_PENDING_INDEX" : "PENDING_LOOKUP_INCOMPLETE";
      break;
    }
    if (stopReason) break;

    const nextOffset = offset + pageHits.length;
    if (nextOffset >= indexResultCap || (offset >= indexResultCap && pageHits.length === 0)) {
      stopReason = 'INDEX_RESULT_CAP';
      break;
    }
    const pageComplete = pageHits.length < PAGE_SIZE
      || (estimated !== null && nextOffset >= estimated);
    if (pageComplete) {
      offset = nextOffset;
      reachedNaturalEnd = true;
      break;
    }
    if (pageHits.length === 0 || (acceptedFromPage === 0 && duplicateShift)) {
      stopReason = 'NO_PROGRESS';
      break;
    }
    offset = nextOffset;
  }

  if (!stopReason && !reachedNaturalEnd && pages >= remainingPages) stopReason = 'MAX_PAGES';
  if (!stopReason && !reachedNaturalEnd && hits.length >= remainingRecords) stopReason = 'MAX_RECORDS';

  const consumedEnd = startOffset + rawPositionsConsumed;
  const complete = stopReason === null && reachedNaturalEnd && !indexChanged && !duplicateShift;

  return {
    hits,
    pages,
    estimatedFirst,
    estimatedLast,
    complete,
    indexChanged,
    duplicateShift,
    stopReason,
    nextOffset: complete || stopReason === 'INDEX_RESULT_CAP' ? null : consumedEnd,
    indexResultCap,
    apiMeta,
  };
}

function negativeEvidenceState({ zeroHit, complete, indexHealth, producerVerified, indexCoverageState }) {
  if (!zeroHit) return 'HIT_PRESENT';
  if (!complete) return 'INCONCLUSIVE_SEARCH_PARTIAL';
  if (indexHealth !== 'HEALTHY') return 'INCONCLUSIVE_INDEX_UNHEALTHY_OR_UNKNOWN';
  if (!producerVerified) return 'INCONCLUSIVE_PRODUCER_UNKNOWN';
  if (indexCoverageState !== 'FULL_INDEX_COVERAGE_VERIFIED') return 'INCONCLUSIVE_INDEX_COVERAGE_UNPROVEN';
  return 'NO_HIT_VERIFIED';
}

async function collectEvidence({ baseUrl, request, meta, clientId, clientSecret, fetchImpl = fetch }) {
  const normalizedBase = String(baseUrl || '').replace(/\/$/, '');
  if (!/^https:\/\//.test(normalizedBase)) throw new Error('LEGACY_TGSERVER_URL_INVALID');
  if (!clientId || !clientSecret) throw new Error('CLOUDFLARE_SERVICE_TOKEN_MISSING');

  const headers = buildHeaders(clientId, clientSecret);
  const health = await requestJson(`${normalizedBase}/health`, { method: 'GET', headers }, fetchImpl);

  const mode = meta.mode || 'search';
  const identityKeys = ['event_id', 'hash', 'request_id', 'sha256'];
  const identities = Object.fromEntries(identityKeys.filter(k => typeof request[k] === 'string').map(k => [k, request[k]]));
  const typedIdentity = Object.keys(identities).length > 0;
  const structuredSupported = health.body?.search_identity_filters === true;
  const numericTimeSupported = health.body?.search_numeric_time_filters === true;
  // Older runtimes silently ignore unknown fields; use their keyword route, then verify the identity locally.
  let scopedIdentity = typedIdentity && meta.scope_identity_cursor === true;
  let legacyIdentity = typedIdentity && (!structuredSupported || meta.legacy_identity_cursor === true || scopedIdentity);
  const searchRequest = {...request};
  const legacyRequest = {...request};
  for (const key of identityKeys) delete legacyRequest[key];
  legacyRequest.query = [request.query || '', Object.values(identities)[0]].filter(Boolean).join(' ');
  if (legacyIdentity) {
    for (const key of identityKeys) delete searchRequest[key];
    searchRequest.query = scopedIdentity ? '' : legacyRequest.query;
  }
  const matchesIdentity = (hit) => Object.entries(identities).every(([key,value]) => {
    if (key === 'hash') return hit.hash === value || hit.id === value;
    if (key === 'sha256') return (Array.isArray(hit.sha256s) && hit.sha256s.includes(value)) ||
      hit.event_id === value || (typeof hit.message === 'string' && (hit.message.match(/\b[a-fA-F0-9]{64}\b/g) || []).some(x=>x.toLowerCase()===value));
    if (key === 'event_id') {
      if (hit.event_id === value) return true;
      try { if (JSON.parse(hit.message)?.gace_development_event?.event_id === value) return true; } catch { /* legacy non-JSON */ }
      return false;
    }
    if (Array.isArray(hit.request_ids) && hit.request_ids.includes(value)) return true;
    return typeof hit.message === 'string' && (hit.message.match(/\breq_[a-f0-9]{24}\b/g) || []).includes(value);
  });
  const startOffset = Number.isSafeInteger(meta.start_offset) ? meta.start_offset : 0;
  // Legacy Meilisearch v1.7 indexes ISO timestamps as strings. Its range
  // filtering is unsupported: sending from/to caused real upstream HTTP 502.
  // Keep the indexed query unchanged and filter indexed hits after retrieval.
  const hasTimeWindow = Boolean(request.from || request.to);
  const afterTime = request.from ? Date.parse(request.from) : null;
  const beforeTime = request.to ? Date.parse(request.to) : null;
  const inTimeWindow = (hit) => {
    if (!hasTimeWindow) return true;
    const timestamp = hit.event_timestamp || hit.timestamp;
    const actual = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    return Number.isFinite(actual)
      && (afterTime === null || actual >= afterTime)
      && (beforeTime === null || actual <= beforeTime);
  };

  const scans = mode === 'audit_failures'
    ? [
        { label: 'indexed_failure_flag', query: searchRequest.query || '', failureOnly: true, postFilter: null },
        ...FAILURE_TERMS.map((term) => ({
          label: `legacy_keyword_${term.toLowerCase()}`,
          query: [searchRequest.query || '', term].filter(Boolean).join(' '),
          failureOnly: false,
          postFilter: failureLike,
        })),
      ]
    : [{ label: scopedIdentity ? 'legacy_scope_scan' : legacyIdentity ? 'legacy_exact_identity' : 'search', query: searchRequest.query || '', failureOnly: false, postFilter: null }];
  // An exact-field miss does not rule out older documents without those fields.
  const mayFallback = mode === 'search' && typedIdentity && !legacyIdentity && startOffset === 0;
  const mayScopeScan = mode === 'search' && typedIdentity && !scopedIdentity && startOffset === 0;
  // Request IDs and digests are one-to-many. During legacy migration an exact
  // hit does not prove that all other matching older documents were indexed.
  const multiIdentity = Boolean(identities.request_id || identities.sha256);
  const needsLegacyUnion = multiIdentity && !numericTimeSupported;

  if (mode === 'audit_failures' && startOffset !== 0) throw new Error('AUDIT_FAILURE_CURSOR_UNSUPPORTED');

  const allHits = [];
  const allSeen = new Set();
  const scanEvidence = [];
  let pagesUsed = 0;
  let indexChanged = false;
  let duplicateShift = false;
  let apiMeta = null;
  let stoppedByBound = null;
  let estimatedTotal = 0;
  let estimatedKnown = true;
  let nextOffsetForSearch = null;

  for (const scan of scans) {
    if (pagesUsed >= MAX_PAGES || allHits.length >= MAX_RECORDS) {
      stoppedByBound = pagesUsed >= MAX_PAGES ? 'MAX_PAGES' : 'MAX_RECORDS';
      break;
    }
    const currentBytes = artifactBytes(allHits);
    if (currentBytes >= MAX_HIT_PAYLOAD_BYTES) {
      stoppedByBound = 'MAX_ARTIFACT_BYTES';
      break;
    }
    const fallback = scan.label === 'legacy_after_structured_miss';
    const scopeScan = scan.label === 'legacy_scope_scan';
    const result = await collectOneScan({
      baseUrl: normalizedBase,
      headers,
      baseRequest: {
        ...(fallback || scopeScan ? legacyRequest : searchRequest),
        ...(mode === 'audit_failures' ? { severity: undefined } : {}),
        from: numericTimeSupported ? request.from : undefined,
        to: numericTimeSupported ? request.to : undefined,
      },
      query: scan.query,
      failureOnly: scan.failureOnly,
      startOffset: mode === 'search' ? startOffset : 0,
      remainingPages: MAX_PAGES - pagesUsed,
      remainingRecords: MAX_RECORDS - allHits.length,
      remainingBytes: MAX_HIT_PAYLOAD_BYTES - currentBytes,
      fetchImpl,
      postFilter: (hit) => (!request.project_id || hit.project_id === request.project_id) && inTimeWindow(hit) && matchesIdentity(hit) && matchesQuery(hit, request.query) && (!scan.postFilter || scan.postFilter(hit)),
    });
    pagesUsed += result.pages;
    indexChanged ||= result.indexChanged;
    duplicateShift ||= result.duplicateShift;
    if ((!apiMeta || fallback || scopeScan) && result.apiMeta) apiMeta = result.apiMeta;
    if (result.estimatedFirst === null) estimatedKnown = false;
    else estimatedTotal += result.estimatedFirst;
    scanEvidence.push({
      label: scan.label,
      returned: result.hits.length,
      estimated_total: result.estimatedFirst,
      complete: result.complete,
      stop_reason: result.stopReason,
      index_result_cap: result.indexResultCap,
    });

    for (const hit of result.hits) {
      const key = hitKey(hit, `${scan.label}:${allHits.length}`);
      if (allSeen.has(key)) continue;
      allSeen.add(key);
      allHits.push(hit);
    }

    if (mayScopeScan && needsLegacyUnion && scan.label === 'search' && result.complete && allHits.length > 0 && result.apiMeta?.identity_metadata_ready !== true) {
      scopedIdentity = true;
      legacyIdentity = true;
      scans.push({label:'legacy_scope_scan',query:'',failureOnly:false,postFilter:null});
    }
    if (mayFallback && scan.label === 'search' && result.complete && allHits.length === 0) {
      legacyIdentity = true;
      scans.push({label:'legacy_after_structured_miss',query:legacyRequest.query,failureOnly:false,postFilter:null});
    }
    // Keyword tokenization can miss a request ID even when its exact text is
    // present. On a completed empty legacy scan, try bounded project candidates
    // without asking Meili to tokenize the identifier, then verify locally.
    if (mayScopeScan && ['legacy_exact_identity','legacy_after_structured_miss'].includes(scan.label) &&
        result.complete && (allHits.length === 0 || (needsLegacyUnion && result.apiMeta?.identity_metadata_ready !== true))) {
      scopedIdentity = true;
      legacyIdentity = true;
      scans.push({label:'legacy_scope_scan',query:'',failureOnly:false,postFilter:null});
    }
    if (!result.complete) {
      stoppedByBound = result.stopReason || (result.indexChanged ? 'INDEX_CHANGED' : result.duplicateShift ? 'DUPLICATE_SHIFT' : 'PARTIAL');
      if (mode === 'search') nextOffsetForSearch = result.nextOffset;
      break;
    }
  }

  const allScansComplete = scanEvidence.length === scans.length && scanEvidence.every((s) => s.complete);
  const complete = allScansComplete && !stoppedByBound && !indexChanged && !duplicateShift;
  const locallyFiltered = Boolean(request.query?.trim());
  const capped = stoppedByBound === 'INDEX_RESULT_CAP';
  const estimatedKind = capped ? 'CAPPED_INDEX_ESTIMATE_NOT_TOTAL' : hasTimeWindow || typedIdentity || locallyFiltered
    ? (typedIdentity ? 'INDEX_QUERY_UPPER_BOUND_IDENTITY_VERIFIED_LOCALLY' : (hasTimeWindow ? 'INDEX_QUERY_UPPER_BOUND_TIME_FILTERED_LOCALLY' : 'INDEX_QUERY_UPPER_BOUND_TERMS_VERIFIED_LOCALLY'))
    : mode === 'search' ? 'EXACT_QUERY_ESTIMATE' : 'UPPER_BOUND_WITH_OVERLAP';
  const estimated = capped ? null : hasTimeWindow || typedIdentity || locallyFiltered
    ? (complete ? allHits.length : null)
    : estimatedKnown ? estimatedTotal : null;
  const remainingEstimate = capped ? null : hasTimeWindow || typedIdentity || locallyFiltered
    ? (complete ? 0 : null)
    : mode === 'search' && estimated !== null
    ? Math.max(0, estimated - startOffset - allHits.length)
    : complete ? 0 : null;
  const remainingState = capped ? 'UNKNOWN_INDEX_RESULT_CAP' : complete
    ? 'NONE'
    : mode === 'search' && remainingEstimate !== null
      ? `AT_LEAST_${remainingEstimate}_INDEX_POSITIONS_ESTIMATED`
      : 'UNKNOWN_MULTI_SCAN_OR_UNSTABLE_INDEX';

  const latestIngestAt = typeof apiMeta?.latest_ingested_at === 'string' ? apiMeta.latest_ingested_at : null;
  const producerVerified = apiMeta?.producer_verified === true;
  const producerVerificationBasis = typeof apiMeta?.producer_verification_basis === 'string'
    ? apiMeta.producer_verification_basis
    : 'UNKNOWN';
  const indexSearchVerified = apiMeta?.index_search_verified === true;
  const indexHealth = apiMeta?.index_health === 'HEALTHY'
    ? 'HEALTHY'
    : apiMeta?.index_health === 'UNHEALTHY' ? 'UNHEALTHY' : 'UNKNOWN';
  const indexCoverageState = typeof apiMeta?.index_coverage_state === 'string'
    ? apiMeta.index_coverage_state
    : 'UNKNOWN';
  const newSchemaHits = allHits.filter((h) => typeof h.ingested_at === 'string' && h.ingested_at).length;
  const legacyTimeHits = allHits.length - newSchemaHits;
  const correlatedHits = allHits.filter((h) => Array.isArray(h.telegram_message_ids) && h.telegram_message_ids.length > 0).length;
  const zeroHit = allHits.length === 0;

  const completeness = complete
    ? 'FULL_COMPLETE'
    : stoppedByBound === 'INDEX_RESULT_CAP' ? 'PARTIAL_INDEX_RESULT_CAP'
    : typeof stoppedByBound === 'string' && stoppedByBound.startsWith('UPSTREAM_')
      ? 'PARTIAL_UPSTREAM_ERROR'
      : stoppedByBound === 'MAX_RECORDS' || stoppedByBound === 'MAX_PAGES' || stoppedByBound === 'MAX_ARTIFACT_BYTES'
      ? 'PARTIAL_BOUND'
      : indexChanged
        ? 'PARTIAL_INDEX_CHANGED'
        : duplicateShift
          ? 'PARTIAL_DUPLICATE_SHIFT'
          : 'PARTIAL';

  const evidence = {
    schema_version: 'tgserver-zero-audit-evidence/v2',
    generation: 'TGserver ZERO',
    repository: meta.repo,
    stream: meta.stream,
    project_id: meta.project_id,
    mode,
    purpose: meta.purpose || '',
    RETURNED_COUNT: allHits.length,
    ESTIMATED_TOTAL: estimated,
    ESTIMATED_TOTAL_KIND: estimatedKind,
    COMPLETE: complete,
    SEARCH_COMPLETENESS: completeness,
    NEXT_CURSOR: mode === 'search' && !complete && !['RAW_CONFIRMED_PENDING_INDEX','PENDING_LOOKUP_INCOMPLETE'].includes(stoppedByBound) ? (legacyIdentity && typedIdentity && Number.isSafeInteger(nextOffsetForSearch) ? `v1:${scopedIdentity?'scope':'legacy'}:${nextOffsetForSearch}` : nextCursor(nextOffsetForSearch)) : null,
    REMAINING_ESTIMATE: remainingEstimate,
    REMAINING_STATE: remainingState,
    INDEX_HEALTH: indexHealth,
    INDEX_PENDING_BATCHES: Number.isSafeInteger(apiMeta?.pending_index_batches) ? apiMeta.pending_index_batches : null,
    IDENTITY_FILTERS_SUPPORTED: apiMeta?.identity_filters_supported === true,
    RESULT_SOURCE: apiMeta?.result_source || "UNKNOWN",
    PENDING_LOOKUP_COMPLETE: typeof apiMeta?.pending_lookup_complete === "boolean" ? apiMeta.pending_lookup_complete : null,
    TIME_LOOKUP_MODE: hasTimeWindow ? (numericTimeSupported ? 'INDEX_NUMERIC_RANGE_AND_LOCAL_VERIFICATION' : 'LEGACY_LOCAL_RANGE_VERIFICATION') : 'NOT_APPLICABLE',
    IDENTITY_METADATA_READY: apiMeta?.identity_metadata_ready === true,
    KEYWORD_MATCH_MODE: locallyFiltered ? 'ALL_TERMS_VERIFIED' : 'NOT_APPLICABLE',
    IDENTITY_LOOKUP_MODE: typedIdentity ? (scopedIdentity ? 'SCOPED_LEGACY_EXACT_SCAN' : legacyIdentity ? 'LEGACY_KEYWORD_EXACT_VERIFICATION' : 'STRUCTURED_EXACT_VERIFICATION') : 'KEYWORD',
    INDEX_SEARCH_VERIFIED: indexSearchVerified,
    PRODUCER_VERIFIED: producerVerified,
    PRODUCER_VERIFICATION_BASIS: producerVerificationBasis,
    LAST_INGEST_AT: latestIngestAt,
    INDEX_COVERAGE_STATE: indexCoverageState,
    NEGATIVE_EVIDENCE_STATE: negativeEvidenceState({
      zeroHit,
      complete,
      indexHealth,
      producerVerified,
      indexCoverageState,
    }),
    EVENT_TIME_FIELD: 'event_timestamp',
    INGEST_TIME_FIELD: 'ingested_at',
    NEW_TIME_SCHEMA_HITS: newSchemaHits,
    LEGACY_TIME_SCHEMA_HITS: legacyTimeHits,
    TELEGRAM_CORRELATED_HITS: correlatedHits,
    TELEGRAM_RAW_CORRELATION: correlatedHits === allHits.length && allHits.length > 0
      ? 'ALL_RETURNED_HITS_CORRELATED'
      : correlatedHits > 0 ? 'PARTIAL_RETURNED_HITS_CORRELATED' : 'NOT_PRESENT_IN_RETURNED_HITS',
    bounds: {
      page_size: PAGE_SIZE,
      max_pages: MAX_PAGES,
      max_records: MAX_RECORDS,
      max_artifact_bytes: MAX_ARTIFACT_BYTES,
      hit_payload_bytes_limit: MAX_HIT_PAYLOAD_BYTES,
      pages_fetched: pagesUsed,
      stop_reason: stoppedByBound,
    },
    health: scrub(health.body),
    scans: scanEvidence,
    hits: allHits,
  };

  return scrub(evidence);
}

function writeOutputs(evidence, outputPath) {
  const encoded = `${JSON.stringify(evidence, null, 2)}\n`;
  if (Buffer.byteLength(encoded, 'utf8') > MAX_ARTIFACT_BYTES) throw new Error('ARTIFACT_SIZE_BOUND_EXCEEDED');
  fs.writeFileSync(outputPath, encoded);
  console.log(`TGZERO_RETURNED_COUNT=${evidence.RETURNED_COUNT}`);
  console.log(`TGZERO_ESTIMATED_TOTAL=${evidence.ESTIMATED_TOTAL ?? 'unknown'}`);
  console.log(`TGZERO_COMPLETE=${evidence.COMPLETE}`);
  console.log(`TGZERO_SEARCH_COMPLETENESS=${evidence.SEARCH_COMPLETENESS}`);
  console.log(`TGZERO_INDEX_HEALTH=${evidence.INDEX_HEALTH}`);
  console.log(`TGZERO_PRODUCER_VERIFIED=${evidence.PRODUCER_VERIFIED}`);
  console.log(`TGZERO_NEGATIVE_EVIDENCE_STATE=${evidence.NEGATIVE_EVIDENCE_STATE}`);
  if (process.env.GITHUB_OUTPUT) {
    const out = [
      `hits=${evidence.RETURNED_COUNT}`,
      `estimated_total_hits=${evidence.ESTIMATED_TOTAL ?? ''}`,
      `complete=${evidence.COMPLETE}`,
      `search_completeness=${evidence.SEARCH_COMPLETENESS}`,
      `next_cursor=${evidence.NEXT_CURSOR ?? ''}`,
      `remaining_estimate=${evidence.REMAINING_ESTIMATE ?? ''}`,
      `remaining_state=${evidence.REMAINING_STATE}`,
      `index_health=${evidence.INDEX_HEALTH}`,
      `index_coverage_state=${evidence.INDEX_COVERAGE_STATE}`,
      `producer_verified=${evidence.PRODUCER_VERIFIED}`,
      `producer_verification_basis=${evidence.PRODUCER_VERIFICATION_BASIS}`,
      `last_ingest_at=${evidence.LAST_INGEST_AT ?? ''}`,
      `negative_evidence_state=${evidence.NEGATIVE_EVIDENCE_STATE}`,
      `telegram_raw_correlation=${evidence.TELEGRAM_RAW_CORRELATION}`,
    ];
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${out.join('\n')}\n`);
  }
}

async function cli() {
  const [mode, baseUrl, requestPath, metaPath, outputPath] = process.argv.slice(2);
  if (mode !== 'collect' || !baseUrl || !requestPath || !metaPath || !outputPath) {
    throw new Error('USAGE_ERROR');
  }
  const request = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const evidence = await collectEvidence({
    baseUrl,
    request,
    meta,
    clientId: process.env.CF_ACCESS_CLIENT_ID || '',
    clientSecret: process.env.CF_ACCESS_CLIENT_SECRET || '',
  });
  writeOutputs(evidence, outputPath);
}

if (require.main === module) {
  cli().catch((error) => {
    console.error(`TGZERO_COLLECT_ERROR=${error?.message || 'UNKNOWN'}`);
    process.exit(2);
  });
}

module.exports = {
  PAGE_SIZE,
  requestJson,
  MAX_PAGES,
  MAX_RECORDS,
  MAX_ARTIFACT_BYTES,
  MAX_HIT_PAYLOAD_BYTES,
  failureLike,
  normalizeHit,
  matchesQuery,
  collectOneScan,
  collectEvidence,
  negativeEvidenceState,
  nextCursor,
};

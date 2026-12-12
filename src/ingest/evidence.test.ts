import test from "node:test";
import assert from "node:assert/strict";
import { sanitize } from "./sanitizer";
import { containsAuditFailure } from "./classifier";
import { normalizeSearchWindow, SEARCH_OFFSET_MAX, SEARCH_PAGE_LIMIT_MAX } from "./search-window";

test("legacy timestamp remains event time while TGserver assigns ingested_at", () => {
  const result = sanitize({
    project_id: "P004",
    severity: "info",
    message: "archive event",
    timestamp: "2026-10-01T00:00:00Z",
    ingested_at: "2000-01-01T00:00:00Z",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.entry.timestamp, "2026-10-01T00:00:00.000Z");
  assert.equal(result.entry.event_timestamp, "2026-10-01T00:00:00.000Z");
  assert.notEqual(result.entry.ingested_at, "2000-01-01T00:00:00.000Z");
  assert.ok(!Number.isNaN(Date.parse(result.entry.ingested_at)));
});

test("event_timestamp is accepted without breaking legacy timestamp alias", () => {
  const result = sanitize({
    project_id: "P004",
    severity: "debug",
    message: "event-time test",
    event_timestamp: "2026-09-30T12:34:56Z",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.entry.event_timestamp, "2026-09-30T12:34:56.000Z");
  assert.equal(result.entry.timestamp, result.entry.event_timestamp);
});

test("internal failure evidence is independent of outer severity", () => {
  assert.equal(containsAuditFailure("status=FAIL outer severity info"), true);
  assert.equal(containsAuditFailure('{"exit_code": 17, "status":"done"}'), true);
  assert.equal(containsAuditFailure('{"exit_code": 0, "status":"done"}'), false);
  assert.equal(containsAuditFailure("normal successful operation"), false);
});

test("search pagination window is bounded", () => {
  assert.deepEqual(normalizeSearchWindow({ offset: SEARCH_OFFSET_MAX, limit: SEARCH_PAGE_LIMIT_MAX }), {
    offset: SEARCH_OFFSET_MAX,
    limit: SEARCH_PAGE_LIMIT_MAX,
  });
  assert.throws(() => normalizeSearchWindow({ offset: SEARCH_OFFSET_MAX + 1, limit: 1 }), /SEARCH_OFFSET_OUT_OF_RANGE/);
  assert.throws(() => normalizeSearchWindow({ offset: 0, limit: SEARCH_PAGE_LIMIT_MAX + 1 }), /SEARCH_LIMIT_OUT_OF_RANGE/);
});

import { assertIndexTaskSucceeded, canonicalTelegramMarker, searchIdentity } from "./search-identity";
import { computeDevelopmentEventId, toLegacyLog, type CanonicalDevelopmentEvent } from "./development-event";

test("canonical identity is retained independently of human readable summary", () => {
  const event: CanonicalDevelopmentEvent = {
    schema: "gace.development.event.v1", event_id: "", occurred_at: "2026-12-11T00:00:00Z",
    source_surface: "chat", session_id: "test", sequence: 1,
    project: { repository: "owner/repo", stream: "default" }, log_domain: "development",
    event_type: "CI_RESULT", severity: "info", summary: "observed test", outcome: "OBSERVED",
    privacy: { redacted: true },
  };
  event.event_id = computeDevelopmentEventId(event);
  const result = sanitize(toLegacyLog(event, "P008"));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(searchIdentity(result.entry).event_id, event.event_id);
  assert.match(canonicalTelegramMarker(result.entry) ?? "", new RegExp(event.event_id));
  assert.match(canonicalTelegramMarker(result.entry) ?? "", /occurred_at=2026-12-11T00:00:00.000Z/);
  assert.equal(canonicalTelegramMarker({ ...result.entry, hint: undefined }), null);
  assert.deepEqual(searchIdentity({ ...result.entry, message: "req_007204837e87dece01d880ed" }).request_ids, ["req_007204837e87dece01d880ed"]);
  assert.deepEqual(searchIdentity({ ...result.entry, message: "no request" }).request_ids, []);
});

test("Meili queued or failed tasks are not index completion", () => {
  assert.doesNotThrow(() => assertIndexTaskSucceeded({ status: "succeeded" }));
  for (const status of ["enqueued", "processing", "failed", "canceled"]) {
    assert.throws(() => assertIndexTaskSucceeded({ status }), /MEILI_INDEX_TASK_/);
  }
});

import { PendingIndexQueue } from "./pending-index";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogDocument } from "../types";

test("index recovery survives restart and waits for the same task without reposting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zero-index-pending-"));
  const doc: LogDocument = {
    id: "1234567890abcdef", hash: "1234567890abcdef", project_id: "P008",
    severity: "info", message: "test", timestamp: "2026-12-11T00:00:00.000Z",
    event_timestamp: "2026-12-11T00:00:00.000Z", ingested_at: "2026-12-11T00:00:01.000Z",
    audit_failure: false, telegram_message_id: 1,
  };
  let submissions = 0;
  let succeed = false;
  const adapter = {
    submit: async (docs: LogDocument[]) => { assert.deepEqual(docs, [doc]); submissions++; return 7; },
    wait: async (uid: number) => { assert.equal(uid, 7); if (!succeed) throw new Error("timeout"); return { status: "succeeded" }; },
  };
  try {
    const first = new PendingIndexQueue(dir, adapter, () => {});
    await first.enqueue([doc]);
    await first.drain();
    assert.equal(await first.pendingCount(), 1);
    assert.equal(submissions, 1);
    const resumed = new PendingIndexQueue(dir, adapter, () => {}, () => Date.now() + 2000);
    succeed = true;
    await resumed.drain();
    assert.equal(await resumed.pendingCount(), 0);
    assert.equal(submissions, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("raw-confirmed pending identity remains available during index outage without crossing projects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zero-index-lookup-"));
  const requestId = "req_" + "a".repeat(24);
  const doc: LogDocument = {
    id:"1234567890abcdef", hash:"1234567890abcdef", project_id:"P008",
    severity:"info", message:"observed", timestamp:"2026-12-11T00:00:00.000Z",
    event_timestamp:"2026-12-11T00:00:00.000Z", ingested_at:"2026-12-11T00:00:01.000Z",
    audit_failure:false, request_ids:[requestId], telegram_message_id:123,
  };
  const queue = new PendingIndexQueue(dir, {submit:async()=>{throw Error("offline");}, wait:async()=>({status:"failed"})},()=>{});
  try {
    await queue.enqueue([doc,{...doc,id:"1234567890abcdee",hash:"1234567890abcdee",project_id:"P009"}, {...doc,id:"1234567890abcded",hash:"1234567890abcded",telegram_message_id:undefined}]);
    const result = await queue.lookup(d=>d.project_id==="P008" && d.request_ids?.includes(requestId)===true,100);
    assert.deepEqual(result.hits,[doc]);
    assert.equal(result.complete,true);
    await queue.drain();
    assert.equal((await queue.lookup(d=>d.project_id==="P008",100)).hits.length,1);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

import { telegramSearchMarker } from "./search-identity";
test("legacy JSON operational record retains hidden request identity and time",()=>{
  const requestId="req_"+"b".repeat(24);
  const entry=sanitize({project_id:"P008",severity:"info",message:JSON.stringify({text:"operation result",request_id:requestId}),timestamp:"2026-12-11T00:00:00.000Z"});
  assert.equal(entry.ok,true);
  if(!entry.ok)return;
  assert.match(telegramSearchMarker(entry.entry) ?? "",new RegExp(requestId));
  assert.match(telegramSearchMarker(entry.entry) ?? "",/occurred_at=2026-12-11T00:00:00.000Z/);
  assert.match(telegramSearchMarker({...entry.entry,message:"ordinary log"}) ?? "",/^TGS-LOG project=P008 log_hash=[a-f0-9]{16} occurred_at=/);
  assert.match(telegramSearchMarker({...entry.entry,message:"ordinary log"}) ?? "",/ingested_at=.* severity=info/);
});

import { meiliErrorCode } from "./search-identity";
test("Meili v0.49 actual nested API errors are recognized without masking unrelated failures",()=>{
  assert.equal(meiliErrorCode({cause:{code:"index_not_found"}}),"index_not_found");
  assert.equal(meiliErrorCode({cause:{code:"task_not_found"}}),"task_not_found");
  assert.equal(meiliErrorCode({code:"index_not_found"}),"index_not_found");
  assert.equal(meiliErrorCode(new Error("unrelated")),undefined);
});

test("permanent failed batch does not block subsequent saved log indexing", async () => {
  const dir = await mkdtemp(join(tmpdir(),"zero-index-fair-"));
  const base: LogDocument={id:"1111111111111111",hash:"1111111111111111",project_id:"P008",severity:"info",message:"first",
    timestamp:"2026-12-11T00:00:00.000Z",event_timestamp:"2026-12-11T00:00:00.000Z",ingested_at:"2026-12-11T00:00:00.000Z",audit_failure:false,telegram_message_id:1};
  let now=1000;
  let submits=0;
  const queue=new PendingIndexQueue(dir,{
    submit:async docs=>{submits++;return docs[0].id===base.id?1:2;},
    wait:async uid=>({status:uid===1?"failed":"succeeded"}),
  },()=>{},()=>now);
  try {
    await queue.enqueue([base]);
    await queue.enqueue([{...base,id:"2222222222222222",hash:"2222222222222222",message:"second"}]);
    await queue.drain();
    assert.equal(submits,2);
    assert.equal(await queue.pendingCount(),1);
    await queue.drain();
    assert.equal(submits,2);
    now+=300000;
    await queue.drain();
    assert.equal(submits,3);
    assert.equal(await queue.pendingCount(),1);
  } finally {await rm(dir,{recursive:true,force:true});}
});

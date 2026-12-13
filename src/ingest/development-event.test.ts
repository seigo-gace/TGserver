import assert from "node:assert/strict";
import { createHash } from "crypto";
import test from "node:test";
import type { IngestResult } from "../types";
import {
  CanonicalDevelopmentEvent,
  computeDevelopmentEventId,
  DevelopmentEventError,
  DevelopmentEventIngress,
  DevelopmentEventRedis,
  DevelopmentProjectMap,
} from "./development-event";
import { IngestPipeline } from "./pipeline";

class FakeRedis implements DevelopmentEventRedis {
  private readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, ...args: Array<string | number>): Promise<unknown> {
    if (args.includes("NX") && this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }

  async del(key: string): Promise<number> {
    return this.values.delete(key) ? 1 : 0;
  }
}

const projectMap: DevelopmentProjectMap = {
  schema_version: 1,
  generation: "TGserver ZERO",
  repos: {
    "seigo-gace/debug-ai": { runtime: "P004", kb: "P005" },
    "seigo-gace/TGserver": { default: "P001" },
  },
};

function makeEvent(overrides: Partial<CanonicalDevelopmentEvent> = {}): CanonicalDevelopmentEvent {
  const event = {
    schema: "gace.development.event.v1",
    event_id: "",
    occurred_at: "2026-10-05T06:30:00Z",
    source_surface: "chat",
    session_id: "session-001",
    sequence: 1,
    project: { repository: "seigo-gace/debug-ai", stream: "runtime" },
    log_domain: "development",
    event_type: "FOUND",
    severity: "info",
    summary: "Canonical ingress test",
    outcome: "OBSERVED",
    privacy: { redacted: true },
    evidence: [{ kind: "commit", ref: "abc123" }],
    ...overrides,
  } as CanonicalDevelopmentEvent;
  if (!overrides.event_id) event.event_id = computeDevelopmentEventId(event);
  return event;
}

function pipeline(
  seen: unknown[],
  result: IngestResult = { status: "accepted", hash: "hash-1" },
  optionsSeen: unknown[] = [],
) {
  return {
    async ingest(raw: unknown, options?: { requireRawDelivery?: boolean }): Promise<IngestResult> {
      seen.push(raw);
      optionsSeen.push(options);
      return result;
    },
  };
}

async function expectCode(action: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof DevelopmentEventError);
    assert.equal(error.code, code);
    return true;
  });
}

test("event_id is the lowercase SHA-256 of the exact six-line canonical string", () => {
  const event = makeEvent();
  const canonical = [
    event.schema,
    event.source_surface,
    event.project.repository,
    event.project.stream,
    event.session_id,
    String(event.sequence),
  ].join("\n");
  const expected = createHash("sha256").update(canonical, "utf8").digest("hex");
  assert.equal(event.event_id, expected);
  assert.match(event.event_id, /^[a-f0-9]{64}$/);
});

test("valid event resolves repository+stream centrally and requires raw delivery before completion", async () => {
  const seen: unknown[] = [];
  const optionsSeen: unknown[] = [];
  const ingress = new DevelopmentEventIngress(
    pipeline(seen, { status: "accepted", hash: "hash-1" }, optionsSeen),
    new FakeRedis(),
    projectMap,
    (projectId) => projectId === "P004" || projectId === "P005" || projectId === "P001",
    24 * 60 * 60 * 1000,
  );
  const event = makeEvent();

  const result = await ingress.ingest(event);
  assert.equal(result.status, "accepted");
  assert.equal(result.project_id, "P004");
  assert.equal(seen.length, 1);
  assert.deepEqual(optionsSeen, [{ requireRawDelivery: true }]);

  const legacy = seen[0] as Record<string, unknown>;
  assert.equal(legacy.project_id, "P004");
  assert.equal(legacy.event_timestamp, event.occurred_at);
  assert.equal(legacy.severity, event.severity);
  assert.equal(legacy.hint, "gace-development-event");
  const message = JSON.parse(String(legacy.message));
  assert.equal(message.text, event.summary);
  assert.equal(message.gace_development_event.event_id, event.event_id);
  assert.equal("ingested_at" in legacy, false);
  assert.equal("project_id" in event, false);

  const retry = await ingress.ingest(event);
  assert.equal(retry.status, "duplicate");
  assert.equal(seen.length, 1);
});

test("pipeline keeps legacy non-blocking behavior but can require raw delivery for canonical ingress", async () => {
  let resolveDelivery!: () => void;
  const delivery = new Promise<void>((resolve) => { resolveDelivery = resolve; });
  let addCalls = 0;
  const receipts = {
    isDuplicate: () => false,
    markSeen: () => undefined,
  };
  const router = {
    resolve: () => ({ chatId: "1", topicId: 1, topicName: "P004_info" }),
  };
  const batcher = {
    onFlushed: async () => undefined,
    add: () => {
      addCalls += 1;
      return delivery;
    },
  };
  const indexer = {
    add: async () => undefined,
    attachTelegramCorrelation: async () => undefined,
  };
  const selfLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const ingestPipeline = new IngestPipeline(
    receipts as never,
    router as never,
    batcher as never,
    indexer as never,
    selfLog as never,
  );

  const base = {
    project_id: "P004",
    severity: "info",
    event_timestamp: "2026-10-05T06:30:00Z",
  };
  let durableSettled = false;
  const durable = ingestPipeline.ingest(
    { ...base, message: "canonical raw delivery" },
    { requireRawDelivery: true },
  ).then((result) => {
    durableSettled = true;
    return result;
  });

  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(durableSettled, false);

  const legacy = await ingestPipeline.ingest({ ...base, message: "legacy non-blocking" });
  assert.equal(legacy.status, "accepted");
  assert.equal(durableSettled, false);

  resolveDelivery();
  const durableResult = await durable;
  assert.equal(durableResult.status, "accepted");
  assert.equal(addCalls, 2);
});

test("same event_id with changed payload is rejected as conflict", async () => {
  const seen: unknown[] = [];
  const ingress = new DevelopmentEventIngress(
    pipeline(seen),
    new FakeRedis(),
    projectMap,
    () => true,
    24 * 60 * 60 * 1000,
  );
  const first = makeEvent();
  await ingress.ingest(first);
  const changed = { ...first, summary: "changed summary but same stable identity" };

  await expectCode(() => ingress.ingest(changed), "EVENT_ID_PAYLOAD_CONFLICT");
  assert.equal(seen.length, 1);
});

test("event_id mismatch and unregistered mapping fail closed before legacy ingest", async () => {
  const seen: unknown[] = [];
  const ingress = new DevelopmentEventIngress(
    pipeline(seen),
    new FakeRedis(),
    projectMap,
    () => true,
    24 * 60 * 60 * 1000,
  );
  await expectCode(() => ingress.ingest(makeEvent({ event_id: "a".repeat(64) })), "EVENT_ID_MISMATCH");

  const unknownRepo = makeEvent({ project: { repository: "seigo-gace/unknown", stream: "default" } });
  await expectCode(() => ingress.ingest(unknownRepo), "UNREGISTERED_REPOSITORY");

  const unknownStream = makeEvent({ project: { repository: "seigo-gace/debug-ai", stream: "default" } });
  await expectCode(() => ingress.ingest(unknownStream), "UNREGISTERED_STREAM");
  assert.equal(seen.length, 0);
});

test("summary and evidence bounds are enforced", async () => {
  const ingress = new DevelopmentEventIngress(
    pipeline([]),
    new FakeRedis(),
    projectMap,
    () => true,
    24 * 60 * 60 * 1000,
  );
  await expectCode(() => ingress.ingest(makeEvent({ summary: "x".repeat(4001) })), "SUMMARY_TOO_LARGE");
  await expectCode(() => ingress.ingest(makeEvent({ evidence: Array.from({ length: 21 }, (_, i) => ({ i })) })), "INVALID_EVIDENCE");
});

test("registry mismatch fails closed and rejected legacy ingest releases the claim", async () => {
  const event = makeEvent();
  const mismatched = new DevelopmentEventIngress(
    pipeline([]),
    new FakeRedis(),
    projectMap,
    () => false,
    24 * 60 * 60 * 1000,
  );
  await expectCode(() => mismatched.ingest(event), "PROJECT_MAP_REGISTRY_MISMATCH");

  const redis = new FakeRedis();
  const seen: unknown[] = [];
  const rejected = new DevelopmentEventIngress(
    pipeline(seen, { status: "rejected", reason: "test rejection" }),
    redis,
    projectMap,
    () => true,
    24 * 60 * 60 * 1000,
  );
  await expectCode(() => rejected.ingest(event), "LEGACY_INGEST_REJECTED");
  await expectCode(() => rejected.ingest(event), "LEGACY_INGEST_REJECTED");
  assert.equal(seen.length, 2);
});

test("observed Host request identity survives Canonical ingress; malformed identity rejected", async () => {
  const seen: unknown[] = [];
  const ingress = new DevelopmentEventIngress(pipeline(seen), new FakeRedis(), projectMap, () => true, 86400000);
  const request_id = "req_" + "a".repeat(24);
  const event = makeEvent({request_id});
  await ingress.ingest(event);
  assert.equal(JSON.parse((seen[0] as {message:string}).message).gace_development_event.request_id, request_id);
  await expectCode(() => ingress.ingest(makeEvent({sequence:2, request_id:"not-an-id"})), "INVALID_REQUEST_ID");
});

test("canonical delivery does not expose an index-only event before raw confirmation", async () => {
  let indexCalls = 0;
  let resolveDelivery!: () => void;
  const delivery = new Promise<void>(resolve => { resolveDelivery=resolve; });
  const batcher={onFlushed:async(_entries:unknown[],_ids:number[])=>{},add:()=>delivery};
  const receipts={isDuplicate:()=>false,markSeen:()=>{}};
  const indexer={add:async()=>{indexCalls++;},attachTelegramCorrelation:async()=>{indexCalls++;}};
  const router={resolve:()=>({chatId:"1",topicId:1,topicName:"P004_info"})};
  const selfLog={info:()=>{},warn:()=>{},error:()=>{}};
  const p=new IngestPipeline(receipts as never,router as never,batcher as never,indexer as never,selfLog as never);
  const raw={project_id:"P004",severity:"info",message:"canonical confirmed log",event_timestamp:"2026-12-11T12:00:00Z"};
  const result=p.ingest(raw,{requireRawDelivery:true});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(indexCalls,0);
  const s = await import("./sanitizer");
  const entry=s.sanitize(raw);
  assert.equal(entry.ok,true);
  if(!entry.ok)throw Error("invalid test input");
  await batcher.onFlushed([entry.entry],[123]);
  resolveDelivery();
  assert.equal((await result).status,"accepted");
  assert.equal(indexCalls,1);
});

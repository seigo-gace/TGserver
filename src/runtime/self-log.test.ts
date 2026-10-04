import assert from "node:assert/strict";
import test from "node:test";
import { IngestPipeline } from "../ingest/pipeline";
import type { LogBatcher } from "../ingest/batcher";
import type { LogIndexer } from "../ingest/indexer";
import type { ReceiptStore } from "../ingest/receipts";
import type { Router } from "../ingest/router";
import {
  buildTgserverSelfLog,
  isTgserverSelfLog,
  TgserverSelfLogger,
  TgserverSelfLogRecord,
} from "./self-log";

function createPipeline(selfLog: TgserverSelfLogger): IngestPipeline {
  const receipts = {
    isDuplicate: () => false,
    markSeen: () => undefined,
  } as unknown as ReceiptStore;
  const router = {
    resolve: () => ({ chatId: "-1001", topicId: 1, topicName: "P013_info" }),
  } as unknown as Router;
  const batcher = {
    onFlushed: () => undefined,
    add: async () => undefined,
  } as unknown as LogBatcher;
  const indexer = {
    add: async () => undefined,
    attachTelegramCorrelation: async () => undefined,
  } as unknown as LogIndexer;
  return new IngestPipeline(receipts, router, batcher, indexer, selfLog);
}

test("TGserver self-log emits fixed P001 metadata and ignores arbitrary fields", () => {
  const record = buildTgserverSelfLog({
    severity: "warn",
    event: "routing_skipped",
    sourceProjectId: "P013",
    code: "TOPIC_NOT_PROVISIONED",
    timestamp: "2026-10-04T12:00:00.000Z",
    secret: "must-not-leak",
  } as any);

  assert.equal(record.project_id, "P001");
  assert.equal(record.hint, "tgserver-runtime");
  assert.equal(record.timestamp, "2026-10-04T12:00:00.000Z");
  assert.deepEqual(JSON.parse(record.message), {
    event: "routing_skipped",
    component: "tgserver-ingest",
    source_project_id: "P013",
    code: "TOPIC_NOT_PROVISIONED",
  });
  assert.equal(record.message.includes("must-not-leak"), false);
});

test("TGserver runtime event stays P001-only and carries no arbitrary payload", () => {
  const record = buildTgserverSelfLog({
    severity: "info",
    event: "runtime_started",
    timestamp: "2026-10-04T12:00:00.000Z",
    secret: "must-not-leak",
  } as any);

  assert.equal(record.project_id, "P001");
  assert.equal(record.hint, "tgserver-runtime");
  assert.deepEqual(JSON.parse(record.message), {
    event: "runtime_started",
    component: "tgserver-runtime",
  });
  assert.equal(record.message.includes("must-not-leak"), false);
});

test("TGserver self-log is bounded while a delivery is in flight", async () => {
  const seen: TgserverSelfLogRecord[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let calls = 0;
  const logger = new TgserverSelfLogger(async (record) => {
    seen.push(record);
    calls += 1;
    if (calls === 1) await firstGate;
    return { status: "accepted", hash: `hash-${calls}` };
  }, 2, () => undefined);

  logger.info("ingest_accepted", { sourceProjectId: "P010" });
  logger.info("ingest_accepted", { sourceProjectId: "P011" });
  logger.info("ingest_accepted", { sourceProjectId: "P012" });
  logger.info("ingest_accepted", { sourceProjectId: "P013" });
  releaseFirst();
  await logger.flush();

  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map((entry) => JSON.parse(entry.message).source_project_id), ["P010", "P012", "P013"]);
});

test("TGserver self-log delivery failure is fail-open and stays local", async () => {
  const warnings: string[] = [];
  const logger = new TgserverSelfLogger(
    async () => { throw new Error("provider detail must not escape"); },
    8,
    (message) => warnings.push(message),
  );

  logger.error("telegram_delivery_failed", { sourceProjectId: "P013" });
  await assert.doesNotReject(() => logger.flush());
  assert.deepEqual(warnings, ["[self-log] P001 ingest failed; kept local only"]);
  assert.equal(warnings.join(" ").includes("provider detail"), false);
});

test("IngestPipeline produces one P001 runtime event for external logs and never self-recurses", async () => {
  const captured: TgserverSelfLogRecord[] = [];
  const logger = new TgserverSelfLogger(async (record) => {
    captured.push(record);
    return { status: "accepted", hash: `self-${captured.length}` };
  });
  const pipeline = createPipeline(logger);

  const result = await pipeline.ingest({
    project_id: "P013",
    severity: "info",
    message: "external runtime event",
    timestamp: "2026-10-04T12:00:00.000Z",
  });
  assert.equal(result.status, "accepted");
  await logger.flush();
  assert.equal(captured.length, 1);
  assert.deepEqual(JSON.parse(captured[0].message), {
    event: "ingest_accepted",
    component: "tgserver-ingest",
    source_project_id: "P013",
  });

  captured.length = 0;
  const selfRecord = buildTgserverSelfLog({ severity: "info", event: "ingest_accepted", sourceProjectId: "P013" });
  assert.equal(isTgserverSelfLog(selfRecord), true);
  await pipeline.ingest(selfRecord);
  await logger.flush();
  assert.equal(captured.length, 0);
});

test("default IngestPipeline emits exactly one startup event to P001 without recursion", async () => {
  const delivered: Array<{ project_id: string; hint?: string; message: string }> = [];
  const receipts = {
    isDuplicate: () => false,
    markSeen: () => undefined,
  } as unknown as ReceiptStore;
  const router = {
    resolve: (projectId: string, severity: string) => {
      assert.equal(projectId, "P001");
      assert.equal(severity, "info");
      return { chatId: "-1001", topicId: 5, topicName: "P001_info" };
    },
  } as unknown as Router;
  const batcher = {
    onFlushed: () => undefined,
    add: async (entry: any) => { delivered.push(entry); },
  } as unknown as LogBatcher;
  const indexer = {
    add: async () => undefined,
    attachTelegramCorrelation: async () => undefined,
  } as unknown as LogIndexer;

  new IngestPipeline(receipts, router, batcher, indexer);
  for (let attempt = 0; attempt < 5 && delivered.length === 0; attempt += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].project_id, "P001");
  assert.equal(delivered[0].hint, "tgserver-runtime");
  assert.deepEqual(JSON.parse(delivered[0].message), {
    event: "runtime_started",
    component: "tgserver-runtime",
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import os from "os";
import path from "path";
import { createHmac, randomBytes } from "crypto";
import { once } from "events";
import express from "express";
import { developmentWebhookRouter } from "../api/development-webhooks";
import { DEVELOPMENT_EVENT_TYPES, DevelopmentEvent, redactDevelopment, validateDevelopmentEvent } from "./development-event";
import { DevelopmentIngest, DevelopmentPorts } from "./development-ingest";
import type { LogDocument } from "../types";

function event(): DevelopmentEvent {
  return { schema: "gace.development.event.v1", event_id: "test-event-1", occurred_at: "2026-10-01T00:00:00Z",
    source_surface: "codex", source_instance: "generic-hmac-sha256:devlog", session_id: "session-1", turn_id: null,
    change_unit_id: null, project: { repository: "seigo-gace/TGserver", stream: "default" },
    event_type: "FAILED", severity: "info", summary: "observable failure", details: { exit_code: 1 }, evidence: [],
    privacy: { redacted: true, contains_internal_reasoning: false } };
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgs-development-"));
  let sends = 0;
  let indices = 0;
  const documents: LogDocument[] = [];
  const ports: DevelopmentPorts = {
    resolve: () => ({ chatId: "test-group", topicId: 1, topicName: "P001_info" }),
    send: async () => { sends++; return [42]; },
    index: async doc => { indices++; documents.push(doc); },
  };
  const projects = { "seigo-gace/TGserver": { default: "P001" } };
  return { dir, ports, projects, create: () => new DevelopmentIngest(dir, projects, ports),
    counts: () => ({ sends, indices }), documents, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("canonical schema rejects spoofed project/time/privacy and all reasoning", () => {
  for (const kind of DEVELOPMENT_EVENT_TYPES) assert.equal(validateDevelopmentEvent({ ...event(), event_type: kind }).event_type, kind);
  for (const change of [
    { project: { ...event().project, project_id: "P002" } }, { ingested_at: "spoofed" },
    { occurred_at: "invalid" }, { event_type: "UNKNOWN" }, { turn_id: undefined },
    { details: { nested: { analysis: "excluded" } } }, { privacy: { redacted: false, contains_internal_reasoning: false } },
  ]) assert.throws(() => validateDevelopmentEvent({ ...event(), ...change }));
});

test("redaction covers structured secrets, bearer, Telegram and PEM before validation", () => {
  const value = randomBytes(32).toString("hex");
  const dirty = { ...event(), details: { api_key: value, password: value,
    text: `Authorization: Bearer ${value}; token=${value}; {"api_key":"${value}"}; ${"123456789:" + value}; -----BEGIN PRIVATE KEY-----\n${value}\n-----END PRIVATE KEY-----` } };
  const cleaned = redactDevelopment(dirty);
  assert.ok(!JSON.stringify(cleaned).includes(value));
  assert.throws(() => validateDevelopmentEvent(dirty), /EVENT_NOT_REDACTED/);
  assert.equal(validateDevelopmentEvent(cleaned).schema, event().schema);
});

test("duplicate including concurrent delivery persists once, with immutable time and restart recovery", async () => {
  const f = fixture();
  try {
    const ingest = f.create();
    const results = await Promise.all([ingest.ingest(event()), ingest.ingest(event()), ingest.ingest(event())]);
    assert.deepEqual(f.counts(), { sends: 1, indices: 1 });
    assert.equal(results.filter(result => result.status === "duplicate").length, 2);
    const restarted = await f.create().ingest(event());
    assert.equal(restarted.status, "duplicate");
    assert.equal(restarted.ingested_at, results[0].ingested_at);
    assert.notEqual(restarted.ingested_at, event().occurred_at);
    assert.equal(f.documents[0].audit_failure, true);
    assert.equal(f.documents[0].event_timestamp, event().occurred_at);
    assert.deepEqual(f.documents[0].telegram_message_ids, [42]);
    assert.equal(JSON.parse(f.documents[0].message).event_id, event().event_id);
    await assert.rejects(f.create().ingest({ ...event(), summary: "different retry" }), /EVENT_ID_CONFLICT/);
    assert.deepEqual(f.counts(), { sends: 1, indices: 1 });
  } finally { f.close(); }
});

test("Telegram failure never indexes; index failure retries after restart without second Telegram save", async () => {
  const f = fixture();
  try {
    const send = f.ports.send;
    f.ports.send = async () => { throw new Error("delivery unavailable"); };
    await assert.rejects(f.create().ingest(event()), /delivery unavailable/);
    assert.equal(f.counts().indices, 0);
    f.ports.send = send;
    const index = f.ports.index;
    f.ports.index = async () => { throw new Error("index unavailable"); };
    await assert.rejects(f.create().ingest(event()), /index unavailable/);
    assert.equal(f.counts().sends, 1);
    const checkpoint = JSON.parse(fs.readFileSync(path.join(f.dir, fs.readdirSync(f.dir)[0]), "utf8"));
    assert.equal(checkpoint.indexed, false);
    f.ports.index = index;
    const result = await f.create().ingest(event());
    assert.equal(result.ingested_at, checkpoint.ingested_at);
    assert.deepEqual(f.counts(), { sends: 1, indices: 1 });
  } finally { f.close(); }
});

test("unknown mapping and unprovisioned routes do not ACK or create checkpoint", async () => {
  const f = fixture();
  try {
    assert.throws(() => f.create().ingest({ ...event(), project: { repository: "unknown/project", stream: "default" } }), /UNKNOWN_PROJECT_MAPPING/);
    f.ports.resolve = () => { throw new Error("TOPIC_NOT_PROVISIONED"); };
    await assert.rejects(f.create().ingest(event()), /TOPIC_NOT_PROVISIONED/);
    assert.equal(fs.readdirSync(f.dir).length, 0);
    assert.deepEqual(f.counts(), { sends: 0, indices: 0 });
  } finally { f.close(); }
});

test("separate checkpoint writers fail closed and corrupt recovery state never proves completion", async () => {
  const f = fixture();
  try {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const sender = f.ports.send;
    f.ports.send = async (...args) => { await held; return sender(...args); };
    const pending = f.create().ingest(event());
    await assert.rejects(f.create().ingest(event()), /DEVELOPMENT_CHECKPOINT_BUSY/);
    release();
    await pending;
    const file = path.join(f.dir, fs.readdirSync(f.dir).find(name => name.endsWith(".json"))!);
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    state.message_ids = [-1];
    fs.writeFileSync(file, JSON.stringify(state));
    await assert.rejects(f.create().ingest(event()), /DEVELOPMENT_CHECKPOINT_INVALID/);
    assert.deepEqual(f.counts(), { sends: 1, indices: 1 });
  } finally { f.close(); }
});

test("real HTTP verifies raw-body signature, source authorization, replay time and confirmed ACK", async () => {
  const f = fixture();
  const secret = randomBytes(32);
  const app = express();
  app.use(developmentWebhookRouter(f.create(), { signingSecret: () => `base64:${secret.toString("base64")}`,
    sources: { "generic-hmac-sha256:devlog": ["seigo-gace/TGserver"] } }));
  app.use(express.json()); // Must not consume signed bytes before the router.
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/internal/webhooks`;
  async function send(data: DevelopmentEvent, overrides: { timestamp?: string; corrupt?: boolean; source?: string; id?: string } = {}) {
    const body = JSON.stringify({ specversion: "1.0", id: overrides.id ?? data.event_id, source: overrides.source ?? data.source_instance,
      type: `gace.development.${data.event_type}`, time: data.occurred_at, datacontenttype: "application/json", data });
    const timestamp = overrides.timestamp ?? String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret).update(`delivery-id.${timestamp}.${body}`).digest("base64");
    return fetch(url, { method: "POST", body: overrides.corrupt ? `${body} ` : body, headers: {
      "content-type": "application/json", "webhook-id": "delivery-id", "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` } });
  }
  try {
    assert.equal((await send(event(), { corrupt: true })).status, 401);
    assert.equal((await send(event(), { timestamp: "1" })).status, 401);
    assert.equal((await send(event(), { source: "other-source" })).status, 403);
    assert.equal((await send(event(), { id: "other-id" })).status, 422);
    assert.deepEqual(f.counts(), { sends: 0, indices: 0 });
    const first = await send(event());
    assert.equal(first.headers.get("x-gace-accepted"), "true");
    const receipt = await first.json() as any;
    assert.equal(receipt.telegram, "CONFIRMED");
    assert.equal(receipt.index, "CONFIRMED");
    assert.equal((await (await send(event())).json() as any).status, "duplicate");
    assert.deepEqual(f.counts(), { sends: 1, indices: 1 });
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); f.close(); }
});

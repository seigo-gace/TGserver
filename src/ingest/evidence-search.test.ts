import test from "node:test";
import assert from "node:assert/strict";
import { sanitize } from "./sanitizer";
import { parseSearchRequest } from "./search-query";

const base = {
  project_id: "P006",
  severity: "info",
  message: "verification passed",
  timestamp: "2026-10-03T13:00:00Z",
};

test("ingest accepts bounded searchable GitHub/server metadata", () => {
  const result = sanitize({
    ...base,
    source: "github-actions",
    repo: "seigo-gace/Deterministic-Japanese-Parser-MCP",
    branch: "feat/example",
    workflow: "CI",
    run_id: "37122756038",
    module: "retrieval-router",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.entry.source, "github-actions");
  assert.equal(result.entry.run_id, "37122756038");
  assert.equal(result.entry.module, "retrieval-router");
});

test("ingest rejects malformed metadata rather than indexing unbounded values", () => {
  const result = sanitize({ ...base, repo: "x".repeat(257) });
  assert.deepEqual(result, { ok: false, error: "invalid repo" });
});

test("search accepts project severity time and evidence metadata filters", () => {
  const parsed = parseSearchRequest({
    query: "Universal Judgment",
    project_id: "P006",
    severity: "error",
    from: "2026-10-03T00:00:00Z",
    to: "2026-10-03T23:59:59Z",
    source: "github-actions",
    repo: "seigo-gace/Deterministic-Japanese-Parser-MCP",
    branch: "feat/example",
    workflow: "CI",
    run_id: "37122756038",
    module: "retrieval-router",
  });
  assert.equal(parsed.query, "Universal Judgment");
  assert.equal(parsed.options.project_id, "P006");
  assert.equal(parsed.options.severity, "error");
  assert.equal(parsed.options.source, "github-actions");
  assert.equal(parsed.options.run_id, "37122756038");
  assert.equal(parsed.options.from, "2026-10-03T00:00:00.000Z");
});

test("search rejects invalid ranges and invalid project IDs", () => {
  assert.throws(() => parseSearchRequest({ query: "x", project_id: "topic-10" }), /invalid project_id/);
  assert.throws(() => parseSearchRequest({ query: "x", from: "2026-10-04", to: "2026-10-03" }), /from must be before/);
});

test("post-Telegram persistence marks durable receipt before indexing and tolerates Meili failure", async () => {
  process.env.TELEGRAM_BOT_TOKEN ||= "test-token";
  process.env.TELEGRAM_CHAT_ID ||= "-1001";
  process.env.TELEGRAM_APP_STORAGE_CHAT_ID ||= "-1002";
  process.env.MEILI_HOST ||= "http://127.0.0.1:7700";
  process.env.MEILI_MASTER_KEY ||= "test-key";

  const { persistAfterTelegram } = require("./pipeline") as typeof import("./pipeline");
  const events: string[] = [];
  const entry = sanitize({ ...base, source: "github-actions", run_id: "1" });
  assert.equal(entry.ok, true);
  if (!entry.ok) return;

  await persistAfterTelegram(
    [entry.entry],
    { markSeen: () => events.push("telegram-durable") },
    { add: async () => { events.push("meili-index"); throw new Error("meili unavailable"); } },
  );

  assert.deepEqual(events, ["telegram-durable", "meili-index"]);
});

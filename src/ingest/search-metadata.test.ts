import test from "node:test";
import assert from "node:assert/strict";
import { sanitize } from "./sanitizer";
import { computeHash } from "./hash";
import { buildLogDocument } from "./pipeline";
import { buildMeiliSearchOptions } from "./indexer";

test("search metadata is sanitized and flattened into the index document", () => {
  const result = sanitize({
    project_id: "P004",
    severity: "error",
    message: "verify failed",
    timestamp: "2026-10-03T12:00:00Z",
    metadata: {
      source: "debugai",
      repo: "seigo-gace/debug-ai",
      branch: "automation/chatgpt-verify",
      workflow: "ChatGPT TGserver Log Read",
      run_id: "37120396068",
      module: "verify",
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(result.entry.metadata, {
    source: "debugai",
    repo: "seigo-gace/debug-ai",
    branch: "automation/chatgpt-verify",
    workflow: "ChatGPT TGserver Log Read",
    run_id: "37120396068",
    module: "verify",
  });

  const hash = computeHash(result.entry);
  const doc = buildLogDocument(result.entry, hash);
  assert.equal(doc.run_id, "37120396068");
  assert.equal(doc.repo, "seigo-gace/debug-ai");
  assert.equal(doc.module, "verify");
});

test("legacy metadata-free hash remains stable while run metadata separates equal messages", () => {
  const base = {
    project_id: "P004" as const,
    severity: "info" as const,
    message: "same message",
    timestamp: "2026-10-03T12:00:00.000Z",
  };
  const legacy = computeHash(base);
  assert.equal(legacy, computeHash({ ...base }));
  assert.notEqual(
    computeHash({ ...base, metadata: { run_id: "run-a" } }),
    computeHash({ ...base, metadata: { run_id: "run-b" } }),
  );
});

test("metadata contract rejects unknown, non-string, empty, and oversized fields", () => {
  const common = { project_id: "P004", severity: "info", message: "x" };
  assert.deepEqual(
    sanitize({ ...common, metadata: { token: "do-not-index" } }),
    { ok: false, error: "metadata has unsupported field" },
  );
  assert.deepEqual(
    sanitize({ ...common, metadata: { run_id: 123 } }),
    { ok: false, error: "metadata.run_id must be string" },
  );
  assert.deepEqual(
    sanitize({ ...common, metadata: { module: "   " } }),
    { ok: false, error: "metadata.module must not be empty" },
  );
  assert.deepEqual(
    sanitize({ ...common, metadata: { workflow: "x".repeat(257) } }),
    { ok: false, error: "metadata.workflow exceeds 256 chars" },
  );
});

test("Meilisearch filters support project, severity, time, metadata and bounded limit", () => {
  const options = buildMeiliSearchOptions({
    project_id: "P004",
    severity: "error",
    from: "2026-10-03T00:00:00.000Z",
    to: "2026-10-03T23:59:59.999Z",
    source: "debugai",
    repo: "owner/\"quoted\"",
    branch: "main",
    workflow: "verify",
    run_id: "12345",
    module: "runtime",
    limit: 75,
  });

  assert.equal(options.limit, 75);
  assert.deepEqual(options.sort, ["timestamp:desc"]);
  assert.equal(
    options.filter,
    'project_id = "P004" AND severity = "error" AND timestamp >= "2026-10-03T00:00:00.000Z" AND timestamp <= "2026-10-03T23:59:59.999Z" AND source = "debugai" AND repo = "owner/\\\"quoted\\\"" AND branch = "main" AND workflow = "verify" AND run_id = "12345" AND module = "runtime"',
  );

  assert.equal(buildMeiliSearchOptions({ limit: 101 }).limit, undefined);
});

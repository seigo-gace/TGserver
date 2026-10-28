"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { audit, desiredName, inspectState } = require("./topic-ledger-audit.js");

const levels = ["error", "warn", "info", "debug", "trace"];
const registry = {
  groups: { G002: { projects: ["P013", "P014"], capacity: { max_projects: 10 } } },
  projects: {
    P013: { name: "webhook-gateway", storage_group_id: "G002", topic_prefix: "P013_" },
    P014: { name: "gace-dev-kb", storage_group_id: "G002", topic_prefix: "P014_" },
  },
};
const labels = { P013: "Webhook Gateway", P014: "G-ACE 開発KB" };
function topics(project, firstId) {
  return Object.fromEntries(levels.map((level, index) =>
    [project + "_" + level, { topic_id: firstId + index, created_at: "2026-10-07T00:00:00Z",
      successor_serial: 0 }]));
}

test("missing mappings that are present in a backup trigger recovery, not new topics", () => {
  const current = { P013: topics("P013", 10) };
  const snapshot = structuredClone(current);
  const before = JSON.stringify(current);
  const result = audit(registry, current,
    [{ P013: topics("P013", 10), P014: topics("P014", 20) }], labels);
  assert.equal(result.status, "RECOVERY_REQUIRED");
  assert.equal(result.summary.expected, 10);
  assert.equal(result.summary.present, 5);
  assert.equal(result.summary.recoverable_from_backup, 5);
  assert.equal(result.summary.unknown_missing, 0);
  assert.equal(result.mode, "READ_ONLY");
  assert.equal(result.provider_calls, 0);
  assert.equal(result.writes, 0);
  assert.equal(JSON.stringify(current), before);
  assert.deepEqual(current, snapshot);
  assert.equal(result.projects[1].routes[0].desired_title, "P014｜G-ACE 開発KB｜エラー");
  assert.ok(!("topic_id" in result.projects[1].routes[0]));
});

test("missing historical evidence is UNKNOWN, not permission to create", () => {
  const result = audit(registry, { P013: topics("P013", 10) }, [], labels);
  assert.equal(result.status, "UNVERIFIED_MISSING");
  assert.equal(result.summary.unknown_missing, 5);
});

test("disagreeing backup IDs are never selected as a valid recovery candidate", () => {
  const first = { P014: topics("P014", 30) };
  const second = { P014: topics("P014", 60) };
  const result = audit(registry, { P013: topics("P013", 10) }, [first, second], labels);
  assert.equal(result.status, "CONFLICT");
  assert.equal(result.summary.conflicting, 5);
});

test("live and historical IDs disagreeing require investigation", () => {
  const current = { P013: topics("P013", 10), P014: topics("P014", 20) };
  const result = audit(registry, current, [{ P014: topics("P014", 40) }], labels);
  assert.equal(result.status, "CONFLICT");
  assert.equal(result.summary.historical_disagreement, 5);
});

test("same physical Topic ID cannot map to two routes in the same group", () => {
  const current = { P013: topics("P013", 10), P014: topics("P014", 10) };
  assert.throws(() => inspectState(current, registry, "live"),
    /PHYSICAL_TOPIC_ID_COLLISION/);
});

test("invalid topic key and duplicate group assignment are rejected", () => {
  const wrong = { P013: { P013_wrong: { topic_id: 777 } } };
  assert.throws(() => audit(registry, wrong, [], labels), /STATE_INVALID_TOPIC/);
  const bad = structuredClone(registry);
  bad.groups.G002.projects.push("P013");
  assert.throws(() => audit(bad, {}, [], labels), /GROUP_DUPLICATE_PROJECT/);
});

test("human-visible labels are separate from stable machine keys", () => {
  assert.equal(desiredName("P013", "info", labels), "P013｜Webhook Gateway｜情報");
  assert.equal(desiredName("P014", "warn", labels), "P014｜G-ACE 開発KB｜警告");
  const all = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, "../config/topic-display-labels.json"), "utf8"));
  for (const id of ["P001", "P013", "P014", "P015"]) {
    for (const severity of levels) {
      const title = desiredName(id, severity, all);
      assert.ok(title.startsWith(id + "｜"));
      assert.ok([...title].length <= 128);
    }
  }
});

test("provider mutation blocks group-wide or unqualified creation before any Telegram call", () => {
  const { spawnSync } = require("node:child_process");
  const root = path.resolve(__dirname, "..");
  const run = (args) => spawnSync(process.execPath,
    ["-r", "ts-node/register", "scripts/topics-provision.ts", ...args],
    { cwd: root, encoding: "utf8", timeout: 20000,
      env: { ...process.env, TELEGRAM_BOT_TOKEN: "" } });
  const group = run(["--group", "G002", "--confirm-live-state"]);
  assert.equal(group.status, 1, group.stderr);
  assert.match(group.stderr, /PROVISION_REQUIRES_SINGLE_--project/);
  const noBaseline = run(["--project", "P015", "--confirm-live-state"]);
  assert.equal(noBaseline.status, 1, noBaseline.stderr);
  assert.match(noBaseline.stderr, /PROVISION_REQUIRES_--baseline-sha256/);
  const outdated = run(["--project", "P015", "--confirm-live-state",
    "--baseline-sha256", "0".repeat(64)]);
  assert.equal(outdated.status, 1, outdated.stderr);
  assert.match(outdated.stderr, /TOPIC_LEDGER_CHANGED_REAUDIT_REQUIRED/);
});

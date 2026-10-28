"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { prepare, execute, argsFrom } = require("./topic-title-rename.js");

function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgs-rename-test-"));
  const file = (name, obj) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, JSON.stringify(obj));
    return p;
  };
  const registry = file("registry.json", {
    groups: { G002: { telegram_chat_id: "synthetic", projects: ["P014"],
      capacity: { max_projects: 10, max_topics: 1000 } } },
    projects: { P014: { storage_group_id: "G002", topic_prefix: "P014_" } },
  });
  const entry = { topic_id: 900, created_at: "2026-10-01T00:00:00Z", successor_serial: 0 };
  const state = file("state.json", { P014: { P014_info: entry } });
  const backup = file("historical.json", { P014: { P014_info: entry } });
  const labels = file("labels.json", { P014: "G-ACE 開発KB" });
  const sha = crypto.createHash("sha256").update(fs.readFileSync(state)).digest("hex");
  const args = { "--registry": registry, "--state": state, "--backup": backup,
    "--labels": labels, "--project": "P014", "--severity": "info",
    "--baseline-sha256": sha, "--current-title": "P014_info" };
  return { dir, file, args, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
test("read-only audit makes no provider calls, exposes no physical Topic ID", async () => {
  const f = temp();
  try {
    const plan = await execute(f.args, () => { throw Error("PROVIDER_CALLED"); });
    assert.equal(plan.status, "READ_ONLY");
    assert.equal(plan.provider_calls, 0);
    assert.equal(plan.desired_title, "P014｜G-ACE 開発KB｜情報");
    assert.equal(JSON.stringify(plan).includes("900"), false);
  } finally { f.remove(); }
});
test("renames exactly one historical-ID-matched existing Topic, without creating any", async () => {
  const f = temp();
  try {
    const calls = [];
    const bot = {
      getMe: async () => ({ id: 123 }),
      getChat: async () => ({ is_forum: true }),
      getChatMember: async () => ({ status: "administrator", can_manage_topics: true }),
      editForumTopic: async (...args) => { calls.push(args); return true; },
      createForumTopic: () => { throw Error("FORBIDDEN_CREATION"); },
      deleteForumTopic: () => { throw Error("FORBIDDEN_DELETION"); },
    };
    const result = await execute({ ...f.args, "--apply": true, "--confirm-live-state": true },
      () => bot);
    assert.equal(result.status, "PROVIDER_ACCEPTED_UI_READBACK_REQUIRED");
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 900);
    assert.equal(calls[0][2].name, "P014｜G-ACE 開発KB｜情報");
  } finally { f.remove(); }
});
test("cannot mutate if historic backup does not match live physical ID", async () => {
  const f = temp();
  try {
    f.file("historical.json", { P014: { P014_info: { topic_id: 901 } } });
    await assert.rejects(
      execute({ ...f.args, "--apply": true, "--confirm-live-state": true },
        () => { throw Error("PROVIDER_CALLED"); }), /HISTORICAL_TOPIC_ID_NOT_MATCHED/);
  } finally { f.remove(); }
});
test("cannot mutate if live SHA changed or no independent historical backup", async () => {
  const f = temp();
  try {
    await assert.rejects(
      execute({ ...f.args, "--apply": true, "--confirm-live-state": true,
        "--baseline-sha256": "0".repeat(64) },
        () => { throw Error("PROVIDER_CALLED"); }), /LIVE_STATE_SHA_CHANGED_OR_MISSING/);
    await assert.rejects(
      execute({ ...f.args, "--apply": true, "--confirm-live-state": true,
        "--backup": undefined }, () => { throw Error("PROVIDER_CALLED"); }),
      /EXPLICIT_FILE_PATH_REQUIRED/);
  } finally { f.remove(); }
});
test("no blanket/group mutation and rollback title must be recorded", async () => {
  const f = temp();
  try {
    assert.throws(() => argsFrom(["--group", "G002"]), /UNKNOWN_ARGUMENT/);
    assert.throws(() => prepare({ ...f.args, "--project": undefined }),
      /SINGLE_PROJECT_SEVERITY_REQUIRED/);
    await assert.rejects(
      execute({ ...f.args, "--apply": true, "--confirm-live-state": true,
        "--current-title": undefined }, () => { throw Error("PROVIDER_CALLED"); }),
      /CURRENT_TITLE_FOR_ROLLBACK_REQUIRED/);
  } finally { f.remove(); }
});
test("fails closed when forum or topic-admin privileges are missing", async () => {
  const f = temp();
  try {
    const options = { ...f.args, "--apply": true, "--confirm-live-state": true };
    await assert.rejects(execute(options, () => ({
      getMe: async () => ({ id: 123 }),
      getChat: async () => ({ is_forum: false }),
    })), /GROUP_NOT_FORUM/);
    await assert.rejects(execute(options, () => ({
      getMe: async () => ({ id: 123 }),
      getChat: async () => ({ is_forum: true }),
      getChatMember: async () => ({ status: "member" }),
    })), /TOPIC_ADMIN_PERMISSION_MISSING/);
  } finally { f.remove(); }
});

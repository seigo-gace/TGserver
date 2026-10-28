#!/usr/bin/env node
"use strict";
/**
 * Existing Telegram Topic rename: audit by default, at most one approved
 * project/severity mutation. Never creates/deletes Topic or rewrites routing.
 *
 * Source merge does not authorize runtime execution. The current VPS Topic ID
 * must independently agree with a trusted, older runtime backup.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { desiredName, inspectState } = require("./topic-ledger-audit.js");

function argsFrom(argv) {
  const flags = new Set(["--apply", "--confirm-live-state"]);
  const keys = new Set(["--registry", "--state", "--backup", "--labels", "--project",
    "--severity", "--baseline-sha256", "--current-title"]);
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags.has(a)) {
      if (args[a]) throw new Error("REPEATED_FLAG");
      args[a] = true;
    } else if (keys.has(a)) {
      const v = argv[++i];
      if (!v || v.startsWith("--") || args[a] !== undefined) throw new Error("BAD_ARGUMENT:" + a);
      args[a] = v;
    } else throw new Error("UNKNOWN_ARGUMENT");
  }
  return args;
}
function read(pathName) {
  if (!pathName) throw new Error("EXPLICIT_FILE_PATH_REQUIRED");
  const file = path.resolve(pathName);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("FILE_NOT_REGULAR");
  const raw = fs.readFileSync(file);
  return { data: JSON.parse(raw), sha256: crypto.createHash("sha256").update(raw).digest("hex") };
}
function prepare(args) {
  const project = args["--project"];
  const severity = args["--severity"];
  if (!/^P[0-9]{3}$/.test(project || "") ||
      !["error", "warn", "info", "debug", "trace"].includes(severity)) {
    throw new Error("SINGLE_PROJECT_SEVERITY_REQUIRED");
  }
  const registry = read(args["--registry"]).data;
  const state = read(args["--state"]);
  const labels = read(args["--labels"]).data;
  const definition = registry.projects?.[project];
  const group = definition && registry.groups?.[definition.storage_group_id];
  if (!group || !Array.isArray(group.projects) || !group.projects.includes(project)) {
    throw new Error("PROJECT_GROUP_NOT_REGISTERED");
  }
  const key = definition.topic_prefix + severity;
  const keyWithProject = project + "/" + key;
  const live = inspectState(state.data, registry, "live");
  const topicId = live.get(keyWithProject);
  if (!topicId) throw new Error("LIVE_TOPIC_ID_UNVERIFIED");
  const newTitle = desiredName(project, severity, labels);

  // Read-only audits still show a plan, but they never infer Provider existence.
  if (args["--apply"]) {
    if (!args["--confirm-live-state"]) throw new Error("CONFIRM_LIVE_STATE_REQUIRED");
    if (!/^[a-f0-9]{64}$/.test(args["--baseline-sha256"] || "") ||
        state.sha256 !== args["--baseline-sha256"]) {
      throw new Error("LIVE_STATE_SHA_CHANGED_OR_MISSING");
    }
    // A second, independent historical source must confirm the SAME physical ID.
    const archive = read(args["--backup"]).data;
    const prior = inspectState(archive, registry, "historical_backup");
    if (prior.get(keyWithProject) !== topicId) {
      throw new Error("HISTORICAL_TOPIC_ID_NOT_MATCHED");
    }
    const currentTitle = args["--current-title"];
    if (typeof currentTitle !== "string" || !currentTitle.trim() ||
        currentTitle.length > 128 || currentTitle === newTitle) {
      throw new Error("CURRENT_TITLE_FOR_ROLLBACK_REQUIRED");
    }
  }
  return { project, severity, groupId: definition.storage_group_id,
    chatId: group.telegram_chat_id, topicId, newTitle,
    currentTitle: args["--current-title"] || null,
    stateSha256: state.sha256 };
}
async function execute(args, adapterFactory) {
  const plan = prepare(args);
  const dryRun = !args["--apply"];
  // Deliberately exclude IDs and chat/group details from audit stdout.
  if (dryRun) return { operation: "TOPIC_RENAME_PLAN", status: "READ_ONLY",
    project: plan.project, severity: plan.severity,
    desired_title: plan.newTitle, state_sha256: plan.stateSha256,
    provider_calls: 0, changes: 0,
    warning: "Provider existence and existing title require independent live evidence" };
  const createAdapter = adapterFactory || (() => {
    require("dotenv").config();
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error("TELEGRAM_TOKEN_NOT_CONFIGURED");
    const telegram = require("node-telegram-bot-api");
    const TelegramBot = telegram.default ?? telegram;
    return new TelegramBot(token, { polling: false });
  });
  const bot = createAdapter();
  const me = await bot.getMe();
  if (!Number.isSafeInteger(Number(me?.id)) || Number(me.id) <= 0) {
    throw new Error("TELEGRAM_BOT_ID_INVALID");
  }
  const group = await bot.getChat(plan.chatId);
  if (group?.is_forum !== true) throw new Error("GROUP_NOT_FORUM");
  const admin = await bot.getChatMember(plan.chatId, Number(me.id));
  if (!(admin?.status === "creator" ||
        (admin?.status === "administrator" && admin?.can_manage_topics === true))) {
    throw new Error("TOPIC_ADMIN_PERMISSION_MISSING");
  }
  const ok = await bot.editForumTopic(plan.chatId, plan.topicId, { name: plan.newTitle });
  if (ok !== true) throw new Error("TOPIC_EDIT_NOT_CONFIRMED");
  return { operation: "TOPIC_RENAME_ONE", status: "PROVIDER_ACCEPTED_UI_READBACK_REQUIRED",
    project: plan.project, severity: plan.severity,
    desired_title: plan.newTitle, provider_calls: 1, changes: 1 };
}
async function main() {
  try {
    const out = await execute(argsFrom(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(out) + "\n");
  } catch (e) {
    // Never print provider errors: third-party messages can contain private data.
    const message = e && typeof e.message === "string" && /^[A-Z0-9_:-]+$/.test(e.message)
      ? e.message : "UNVERIFIED_FAILURE";
    process.stderr.write("TOPIC_RENAME_ERROR=" + message + "\n");
    process.exitCode = 1;
  }
}
if (require.main === module) void main();
module.exports = { argsFrom, prepare, execute };

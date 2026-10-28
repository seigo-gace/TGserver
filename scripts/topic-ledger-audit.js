#!/usr/bin/env node
"use strict";

/**
 * ZERO Topic ledger audit ONLY. Never writes files or calls Telegram.
 *
 * The GitHub tracked topics snapshot is not a live authority. Pass the
 * live runtime's registry/state paths and known, trusted runtime backups.
 * Topic ID recovery is suggested only when independent backups agree.
 */
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");

const SEVERITIES = ["error", "warn", "info", "debug", "trace"];
const SEVERITY_LABELS = {
  error: "エラー", warn: "警告", info: "情報", debug: "デバッグ", trace: "追跡",
};

function parseArgs(args) {
  const options = { backups: [] };
  const fields = {
    "--registry": "registry", "--state": "state",
    "--labels": "labels", "--project": "project",
  };
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    const key = fields[flag];
    if (flag !== "--backup" && !key) throw new Error("UNKNOWN_ARGUMENT:" + flag);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error("ARGUMENT_VALUE_MISSING:" + flag);
    if (flag === "--backup") {
      if (options.backups.length >= 16) throw new Error("TOO_MANY_BACKUPS");
      options.backups.push(value);
    } else if (options[key]) {
      throw new Error("DUPLICATE_ARGUMENT:" + flag);
    } else {
      options[key] = value;
    }
  }
  return options;
}

function readJsonFile(file) {
  const target = path.resolve(file);
  const details = fs.lstatSync(target);
  if (!details.isFile() || details.isSymbolicLink()) {
    throw new Error("SOURCE_NOT_REGULAR_FILE:" + path.basename(target));
  }
  return JSON.parse(fs.readFileSync(target, "utf8"));
}

function validatedRegistry(registry) {
  if (!registry || !registry.groups || !registry.projects) {
    throw new Error("REGISTRY_SCHEMA_INVALID");
  }
  const ids = new Set();
  const chats = new Set();
  for (const [groupId, group] of Object.entries(registry.groups)) {
    if (!/^G\d{3}$/.test(groupId) || !Array.isArray(group.projects) ||
        !Number.isSafeInteger(group.capacity?.max_projects) ||
        group.capacity.max_projects < 1 || group.capacity.max_projects > 10 ||
        group.projects.length > group.capacity.max_projects ||
        (group.capacity.max_topics !== undefined &&
          (!Number.isSafeInteger(group.capacity.max_topics) ||
           group.capacity.max_topics < group.projects.length * SEVERITIES.length))) {
      throw new Error("GROUP_CAPACITY_OR_SCHEMA_INVALID:" + groupId);
    }
    if (group.telegram_chat_id !== undefined) {
      if (chats.has(String(group.telegram_chat_id))) throw new Error("GROUP_PHYSICAL_ID_DUPLICATE");
      chats.add(String(group.telegram_chat_id));
    }
    if (new Set(group.projects).size !== group.projects.length) {
      throw new Error("GROUP_DUPLICATE_PROJECT:" + groupId);
    }
    for (const projectId of group.projects) {
      if (ids.has(projectId) ||
          registry.projects[projectId]?.storage_group_id !== groupId ||
          !new RegExp("^" + projectId + "_(?:[A-Za-z0-9]+_)*$").test(registry.projects[projectId]?.topic_prefix || "")) {
        throw new Error("PROJECT_GROUP_MISMATCH:" + projectId);
      }
      ids.add(projectId);
    }
  }
  if (Object.keys(registry.projects).length !== ids.size) {
    throw new Error("PROJECT_NOT_ASSIGNED");
  }
}

function inspectState(state, registry, label) {
  if (!state || Array.isArray(state) || typeof state !== "object") {
    throw new Error("STATE_SCHEMA_INVALID:" + label);
  }
  const byKey = new Map();
  const occupied = new Map();
  for (const [projectId, routes] of Object.entries(state)) {
    const project = registry.projects[projectId];
    if (!project || !routes || Array.isArray(routes) || typeof routes !== "object") {
      throw new Error("STATE_UNKNOWN_PROJECT:" + projectId + ":" + label);
    }
    for (const [name, entry] of Object.entries(routes)) {
      if (!SEVERITIES.some((severity) => name === project.topic_prefix + severity) ||
          !Number.isSafeInteger(entry?.topic_id) || entry.topic_id <= 0) {
        throw new Error("STATE_INVALID_TOPIC:" + projectId + ":" + name + ":" + label);
      }
      const key = projectId + "/" + name;
      byKey.set(key, entry.topic_id);
      const occupant = project.storage_group_id + "/" + entry.topic_id;
      const other = occupied.get(occupant);
      if (other && other !== key) {
        throw new Error("PHYSICAL_TOPIC_ID_COLLISION:" + label);
      }
      occupied.set(occupant, key);
    }
  }
  return byKey;
}

function desiredName(projectId, severity, labels) {
  const label = labels[projectId];
  if (typeof label !== "string" || !label.trim() ||
      /[\r\n\x00-\x1f]/.test(label)) {
    throw new Error("DISPLAY_LABEL_MISSING_OR_UNSAFE:" + projectId);
  }
  const result = projectId + "｜" + label.trim() + "｜" + SEVERITY_LABELS[severity];
  if ([...result].length > 128) throw new Error("DISPLAY_LABEL_TOO_LONG:" + projectId);
  return result;
}

function audit(registry, state, backups, labels, onlyProject) {
  validatedRegistry(registry);
  if (onlyProject && !registry.projects[onlyProject]) {
    throw new Error("UNKNOWN_SELECTED_PROJECT:" + onlyProject);
  }
  const current = inspectState(state, registry, "live");
  const archives = backups.map((backup, i) => inspectState(backup, registry, "backup_" + (i + 1)));
  const projects = [];
  const summary = { expected: 0, present: 0, recoverable_from_backup: 0,
    unknown_missing: 0, conflicting: 0, historical_disagreement: 0 };
  for (const [id, project] of Object.entries(registry.projects)) {
    if (onlyProject && id !== onlyProject) continue;
    const routes = [];
    for (const severity of SEVERITIES) {
      const routeKey = project.topic_prefix + severity;
      const key = id + "/" + routeKey;
      const liveId = current.get(key);
      const oldIds = [...new Set(archives.map((a) => a.get(key)).filter((n) => n !== undefined))];
      let status = "PRESENT";
      if (liveId === undefined) {
        if (oldIds.length > 1) status = "BACKUP_CONFLICT";
        else if (oldIds.length === 1) status = "RECOVERABLE_FROM_BACKUP";
        else status = "UNVERIFIED_MISSING";
      } else if (oldIds.some((oldId) => oldId !== liveId)) {
        status = "HISTORY_DISAGREEMENT";
      }
      summary.expected += 1;
      if (status === "PRESENT") summary.present += 1;
      if (status === "RECOVERABLE_FROM_BACKUP") summary.recoverable_from_backup += 1;
      if (status === "UNVERIFIED_MISSING") summary.unknown_missing += 1;
      if (status === "BACKUP_CONFLICT") summary.conflicting += 1;
      if (status === "HISTORY_DISAGREEMENT") summary.historical_disagreement += 1;
      routes.push({ route: routeKey, desired_title: desiredName(id, severity, labels),
        status, historical_sources: oldIds.length });
    }
    projects.push({ project_id: id, group: project.storage_group_id,
      label: labels[id], routes });
  }
  const hasConflict = summary.conflicting || summary.historical_disagreement;
  const status = hasConflict ? "CONFLICT" :
    summary.recoverable_from_backup ? "RECOVERY_REQUIRED" :
    summary.unknown_missing ? "UNVERIFIED_MISSING" : "CONSISTENT";
  return {
    schema: "tgzero.topic-ledger-audit.v1",
    mode: "READ_ONLY", writes: 0, provider_calls: 0, status,
    note: "No provider topic existence is inferred from a missing state entry. No IDs are printed.",
    backup_count: archives.length, summary, projects,
  };
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const root = path.resolve(__dirname, "..");
    const registry = readJsonFile(args.registry || path.join(root, "storage-registry.json"));
    const state = readJsonFile(args.state || path.join(root, ".tgs-state/topics.json"));
    const labels = readJsonFile(args.labels || path.join(root, "config/topic-display-labels.json"));
    const backups = args.backups.map(readJsonFile);
    const result = audit(registry, state, backups, labels, args.project);
    result.state_sha256 = createHash("sha256").update(
      fs.readFileSync(path.resolve(args.state || path.join(root, ".tgs-state/topics.json")))
    ).digest("hex");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exitCode = result.status === "CONSISTENT" ? 0 : 2;
  } catch (error) {
    process.stderr.write("TOPIC_LEDGER_AUDIT_ERROR=" +
      String(error?.message || error).replace(/[\r\n]/g, " ") + "\n");
    process.exitCode = 1;
  }
}

if (require.main === module) main();
module.exports = { audit, desiredName, inspectState, parseArgs, validatedRegistry, readJsonFile };

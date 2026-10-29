/**
 * TGserver ZERO topic audit / provisioner.
 *
 * Safety rules:
 * - Audit is read-only and is the default recommended first step.
 * - Provisioning trusts the supplied topics state as the runtime routing state, so it requires
 *   --confirm-live-state. Never point provisioning at the stale GitHub snapshot by accident.
 * - Group chat IDs come only from storage-registry.json. TELEGRAM_CHAT_ID is not used.
 * - All selected Telegram Groups are preflighted before the first provider mutation.
 * - Successful topic creation is persisted immediately so an interrupted run does not forget
 *   provider-side creations and later recreate duplicate topics.
 */

import * as fs from "fs";
import { createHash } from "crypto";
import * as path from "path";
import * as dotenv from "dotenv";
import TelegramBot from "node-telegram-bot-api";

dotenv.config();

interface TopicEntry {
  topic_id: number;
  created_at: string;
  successor_serial: number;
}

type TopicState = Record<string, Record<string, TopicEntry>>;

interface ProjectDef {
  name: string;
  storage_group_id: string;
  topic_prefix: string;
  created_at: string;
  assigned_at: string;
}

interface Registry {
  version: number;
  groups: Record<string, {
    telegram_chat_id: string;
    label: string;
    projects: string[];
    capacity: { max_projects: number; max_topics: number };
  }>;
  projects: Record<string, ProjectDef>;
}

const DEFAULT_REGISTRY_PATH = path.resolve(__dirname, "../storage-registry.json");
const DEFAULT_STATE_PATH = path.resolve(__dirname, "../.tgs-state/topics.json");
const SEVERITIES = ["error", "warn", "info", "debug", "trace"] as const;
const DISPLAY_LABELS_PATH = path.resolve(__dirname, "../config/topic-display-labels.json");
const SEVERITY_DISPLAY: Record<string, string> = {
  error: "エラー", warn: "警告", info: "情報", debug: "デバッグ", trace: "追跡",
};

function loadJson<T>(p: string): T {
  return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
}

function saveJson(p: string, data: unknown): void {
  const tmp = `${p}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + "\n", "utf-8");
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, p);
  const dir = fs.openSync(path.dirname(p), "r");
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowIso(): string {
  return new Date().toISOString();
}

function valueAfter(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

function selectedProjectIds(
  registry: Registry,
  filterProject?: string,
  filterGroup?: string,
): string[] {
  if (filterProject) return [filterProject];
  const ids = Object.keys(registry.projects);
  return filterGroup
    ? ids.filter((projectId) => registry.projects[projectId]?.storage_group_id === filterGroup)
    : ids;
}

function validateRegistry(registry: Registry): void {
  for (const [groupId, group] of Object.entries(registry.groups)) {
    if (group.projects.length > group.capacity.max_projects) {
      throw new Error(`${groupId} exceeds max_projects`);
    }
    if (new Set(group.projects).size !== group.projects.length) {
      throw new Error(`${groupId} contains duplicate project assignments`);
    }
    for (const projectId of group.projects) {
      const project = registry.projects[projectId];
      if (!project) throw new Error(`${groupId} references missing ${projectId}`);
      if (project.storage_group_id !== groupId) {
        throw new Error(`${projectId} storage_group_id mismatch`);
      }
    }
  }
}

async function preflightGroups(bot: TelegramBot, registry: Registry, groupIds: string[]): Promise<void> {
  const me = await (bot as any).getMe();
  const botId = Number(me?.id);
  if (!Number.isSafeInteger(botId) || botId <= 0) throw new Error("TELEGRAM_BOT_ID_INVALID");

  for (const groupId of groupIds) {
    const group = registry.groups[groupId];
    if (!group) throw new Error(`UNKNOWN_GROUP:${groupId}`);
    const chat = await (bot as any).getChat(group.telegram_chat_id);
    if (chat?.is_forum !== true) throw new Error(`GROUP_NOT_FORUM:${groupId}`);
    const member = await (bot as any).getChatMember(group.telegram_chat_id, botId);
    const status = String(member?.status ?? "unknown");
    const canManageTopics = status === "creator" || (status === "administrator" && member?.can_manage_topics === true);
    console.log(`[PREFLIGHT] ${groupId} forum=true bot_status=${status} can_manage_topics=${canManageTopics}`);
    if (!canManageTopics) throw new Error(`BOT_CANNOT_MANAGE_TOPICS:${groupId}:${status}`);
  }
}

async function preflightProvider(bot: TelegramBot, registry: Registry, projectIds: string[]): Promise<void> {
  await preflightGroups(bot, registry, [...new Set(projectIds.map(id => registry.projects[id]?.storage_group_id).filter(Boolean))]);
}

async function auditOrProvision(options: {
  auditOnly: boolean;
  confirmLiveState: boolean;
  registryPath: string;
  statePath: string;
  filterProject?: string;
  filterGroup?: string;
  baselineSha256?: string;
}): Promise<void> {
  const { auditOnly, confirmLiveState, registryPath, statePath, filterProject, filterGroup, baselineSha256 } = options;
  const registry = loadJson<Registry>(registryPath);
  const state = loadJson<TopicState>(statePath);
  if (!auditOnly && fs.existsSync(path.join(path.dirname(statePath), "registration-transaction.json"))) {
    throw new Error("RECOVER_PENDING_REGISTRATION_TRANSACTION_FIRST");
  }
  const displayLabels = loadJson<Record<string, string>>(DISPLAY_LABELS_PATH);
  validateRegistry(registry);
  const ledger = require("./topic-ledger-audit.js");
  ledger.validatedRegistry(registry);
  ledger.inspectState(state, registry, "live");
  if (!fs.lstatSync(statePath).isFile() || fs.lstatSync(statePath).isSymbolicLink()) {
    throw new Error("LIVE_STATE_FILE_UNSAFE");
  }

  if (!auditOnly && !confirmLiveState) {
    throw new Error("PROVISION_REQUIRES_--confirm-live-state");
  }
  // No group-wide or implicit all-project mutation: protects missing historical Topic mappings.
  if (!auditOnly && (!filterProject || filterGroup || !registry.projects[filterProject])) {
    throw new Error("PROVISION_REQUIRES_SINGLE_--project");
  }
  if (!auditOnly) {
    if (!baselineSha256 || !/^[a-f0-9]{64}$/.test(baselineSha256)) {
      throw new Error("PROVISION_REQUIRES_--baseline-sha256");
    }
    const liveSha = createHash("sha256").update(fs.readFileSync(statePath)).digest("hex");
    if (liveSha !== baselineSha256) throw new Error("TOPIC_LEDGER_CHANGED_REAUDIT_REQUIRED");
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!auditOnly && !token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const bot = !auditOnly && token ? new TelegramBot(token, { polling: false }) : null;
  const projectIds = selectedProjectIds(registry, filterProject, filterGroup);

  if (!auditOnly) {
    // A durable copy of the *actual* live state is required before any provider mutation.
    const snapshot = `${statePath}.pre-provision-${Date.now()}-${process.pid}.json`;
    fs.copyFileSync(statePath, snapshot, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(snapshot, 0o600);
    console.log("TOPIC_LEDGER_PRE_PROVISION_BACKUP=SAVED_PRIVATE");
    const registrySha = createHash("sha256").update(fs.readFileSync(registryPath)).digest("hex");
    await preflightProvider(bot as TelegramBot, registry, projectIds);
    if (createHash("sha256").update(fs.readFileSync(statePath)).digest("hex") !== baselineSha256 ||
        createHash("sha256").update(fs.readFileSync(registryPath)).digest("hex") !== registrySha) {
      throw new Error("TOPIC_LEDGER_CHANGED_REAUDIT_REQUIRED");
    }
    if (fs.existsSync(`${statePath}.provision-intent.json`)) {
      throw new Error("PROVIDER_INTENT_UNRESOLVED_RECONCILE_REQUIRED");
    }
  }

  console.log("TOPIC_STATE_AUTHORITY=SUPPLIED_FILE_NOT_RUNTIME_PROOF");
  let expected = 0;
  let present = 0;
  let missing = 0;
  let created = 0;
  let failed = 0;

  for (const projectId of projectIds) {
    const project = registry.projects[projectId];
    if (!project) {
      console.log(`[UNKNOWN_PROJECT] ${projectId}`);
      failed += 1;
      continue;
    }
    const group = registry.groups[project.storage_group_id];
    if (!group) {
      console.log(`[UNKNOWN_GROUP] ${projectId} / ${project.storage_group_id}`);
      failed += 1;
      continue;
    }

    const projectState = state[projectId] ?? {};
    for (const severity of SEVERITIES) {
      const topicName = `${project.topic_prefix}${severity}`;
      expected += 1;
      const existing = projectState[topicName];
      if (existing && Number.isSafeInteger(existing.topic_id) && existing.topic_id > 0) {
        present += 1;
        console.log(`[PRESENT] ${projectId} ${project.storage_group_id} ${topicName} topic_id=REDACTED`);
        continue;
      }

      missing += 1;
      console.log(`[UNVERIFIED_STATE_ENTRY_ABSENT] ${projectId} ${project.storage_group_id} ${topicName}`);
      if (auditOnly) continue;

      try {
        const label = displayLabels[projectId];
        if (!label || /[\r\n]/.test(label)) throw new Error("DISPLAY_LABEL_MISSING_OR_UNSAFE");
        const displayName = `${projectId}｜${label}｜${SEVERITY_DISPLAY[severity]}`;
        if ([...displayName].length > 128) throw new Error("DISPLAY_LABEL_TOO_LONG");
        // Physical Topic gets a human label; the internal routing key/topic_id is untouched.
        // If provider success/persistence is interrupted, the next run must
        // reconcile this intent rather than create another physical topic.
        saveJson(`${statePath}.provision-intent.json`, { projectId, topicName, started_at: nowIso() });
        const result = await (bot as any).createForumTopic(group.telegram_chat_id, displayName);
        const topicId = Number(result.message_thread_id);
        if (!Number.isSafeInteger(topicId) || topicId <= 0) throw new Error("INVALID_TOPIC_ID");
        saveJson(`${statePath}.provision-intent.json`, { projectId, topicName, topic_id: topicId });
        if (!state[projectId]) state[projectId] = {};
        state[projectId][topicName] = {
          topic_id: topicId,
          created_at: nowIso(),
          successor_serial: 0,
        };
        saveJson(statePath, state);
        fs.unlinkSync(`${statePath}.provision-intent.json`);
        created += 1;
        console.log(`[CREATED] ${projectId} ${project.storage_group_id} ${topicName} topic_id=REDACTED`);
        await sleep(3000);
      } catch (error) {
        failed += 1;
        console.error(`[CREATE_FAILED] ${projectId} ${project.storage_group_id} ${topicName}: PROVIDER_OR_PERSISTENCE_FAILURE`);
        throw new Error("PROVISION_STOPPED_RECONCILE_INTENT_BEFORE_RETRY");
      }
    }
  }

  if (!auditOnly) saveJson(statePath, state);

  console.log(`TOPIC_AUDIT_EXPECTED=${expected}`);
  console.log(`TOPIC_AUDIT_PRESENT=${present}`);
  console.log(`TOPIC_AUDIT_MISSING=${missing}`);
  console.log(`TOPIC_CREATED=${created}`);
  console.log(`TOPIC_CREATE_FAILED=${failed}`);
  console.log(`TOPIC_AUDIT_MODE=${auditOnly ? "AUDIT" : "PROVISION"}`);
  console.log(`TOPIC_REGISTRY_PATH=${registryPath}`);
  console.log(`TOPIC_STATE_PATH=${statePath}`);

  if (failed > 0) throw new Error(`TOPIC_OPERATION_FAILED:${failed}`);
}

const args = process.argv.slice(2);
const auditOnly = args.includes("--audit");
const confirmLiveState = args.includes("--confirm-live-state");
const filterProject = valueAfter(args, "--project");
const filterGroup = valueAfter(args, "--group");
const registryPath = path.resolve(valueAfter(args, "--registry") ?? DEFAULT_REGISTRY_PATH);
const statePath = path.resolve(valueAfter(args, "--state") ?? DEFAULT_STATE_PATH);
const baselineSha256 = valueAfter(args, "--baseline-sha256");

async function main(): Promise<void> {
  const verifyGroup = valueAfter(args, "--verify-group");
  if (verifyGroup) {
    if (!/^G\d{3}$/.test(verifyGroup) || filterProject || filterGroup || confirmLiveState || auditOnly) throw new Error("GROUP_VERIFY_ARGUMENT_CONFLICT");
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error("TELEGRAM_BOT_TOKEN_NOT_CONFIGURED");
    const registry = loadJson<Registry>(registryPath);
    validateRegistry(registry);
    await preflightGroups(new TelegramBot(token, { polling: false }), registry, [verifyGroup]);
    console.log("GROUP_PROVIDER_VERIFIED_CREATE_CALLS_ZERO");
    return;
  }
  const lockPath = `${statePath}.provision.lock`;
  let lock: number | undefined;
  try {
    if (!auditOnly) {
      try { lock = fs.openSync(lockPath, "wx", 0o600); }
      catch { throw new Error("TOPIC_PROVISION_LOCKED_RECONCILE_BEFORE_RETRY"); }
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, started_at: nowIso() }));
    }
    await auditOrProvision({
  auditOnly,
  confirmLiveState,
  registryPath,
  statePath,
  filterProject,
  filterGroup,
  baselineSha256,
    });
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockPath); }
  }
}
main().catch((error) => {
  console.error(`TOPIC_PROVISION_ERROR=${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

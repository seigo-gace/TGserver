/**
 * TGserver ZERO topic audit / provisioner.
 *
 * Safety rules:
 * - Audit is read-only and is the default recommended first step.
 * - Provisioning trusts the supplied topics state as the runtime routing state, so it requires
 *   --confirm-live-state. Never point provisioning at the stale GitHub snapshot by accident.
 * - Group chat IDs come only from storage-registry.json. TELEGRAM_CHAT_ID is not used.
 *
 * Examples:
 *   npm run topics:provision -- --audit
 *   npm run topics:provision -- --audit --group G002
 *   npm run topics:provision -- --project P006 --confirm-live-state
 *   npm run topics:provision -- --registry /tmp/registry.json --state /srv/TGserver/.tgs-state/topics.json --confirm-live-state
 */

import * as fs from "fs";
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

function loadJson<T>(p: string): T {
  return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
}

function saveJson(p: string, data: unknown): void {
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf-8");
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

async function auditOrProvision(options: {
  auditOnly: boolean;
  confirmLiveState: boolean;
  registryPath: string;
  statePath: string;
  filterProject?: string;
  filterGroup?: string;
}): Promise<void> {
  const { auditOnly, confirmLiveState, registryPath, statePath, filterProject, filterGroup } = options;
  const registry = loadJson<Registry>(registryPath);
  const state = loadJson<TopicState>(statePath);
  validateRegistry(registry);

  if (!auditOnly && !confirmLiveState) {
    throw new Error("PROVISION_REQUIRES_--confirm-live-state");
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!auditOnly && !token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const bot = !auditOnly && token ? new TelegramBot(token, { polling: false }) : null;

  const projectIds = selectedProjectIds(registry, filterProject, filterGroup);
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
        console.log(`[PRESENT] ${projectId} ${project.storage_group_id} ${topicName} topic_id=${existing.topic_id}`);
        continue;
      }

      missing += 1;
      console.log(`[MISSING] ${projectId} ${project.storage_group_id} ${topicName}`);
      if (auditOnly) continue;

      try {
        const result = await (bot as TelegramBot).createForumTopic(group.telegram_chat_id, topicName);
        const topicId = Number(result.message_thread_id);
        if (!Number.isSafeInteger(topicId) || topicId <= 0) throw new Error("INVALID_TOPIC_ID");
        if (!state[projectId]) state[projectId] = {};
        state[projectId][topicName] = {
          topic_id: topicId,
          created_at: nowIso(),
          successor_serial: 0,
        };
        created += 1;
        console.log(`[CREATED] ${projectId} ${project.storage_group_id} ${topicName} topic_id=${topicId}`);
        await sleep(1000);
      } catch (error) {
        failed += 1;
        console.error(`[CREATE_FAILED] ${projectId} ${project.storage_group_id} ${topicName}: ${error instanceof Error ? error.message : String(error)}`);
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

auditOrProvision({
  auditOnly,
  confirmLiveState,
  registryPath,
  statePath,
  filterProject,
  filterGroup,
}).catch((error) => {
  console.error(`TOPIC_PROVISION_ERROR=${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

/**
 * topics-provision.ts
 * topic_id === 0 のトピックをTelegram Bot APIで自動作成し、topics.jsonを更新する。
 *
 * 使い方:
 *   npm run topics:provision -- --project P003
 *   npm run topics:provision           # 全プロジェクトの未プロビジョン分を一括処理
 *
 * 必要な環境変数（.env）:
 *   TELEGRAM_BOT_TOKEN
 *   TELEGRAM_CHAT_ID
 */

import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import TelegramBot from "node-telegram-bot-api";

dotenv.config();

// ---- 型 ----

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

// ---- パス ----

const REGISTRY_PATH  = path.resolve(__dirname, "../storage-registry.json");
const STATE_PATH     = path.resolve(__dirname, "../.tgs-state/topics.json");

// ---- ユーティリティ ----

function loadJson<T>(p: string): T {
  return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
}

function saveJson(p: string, data: unknown): void {
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function nowIso(): string {
  return new Date().toISOString();
}

// ---- メイン ----

async function provision(filterProject?: string): Promise<void> {
  const token  = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token)  throw new Error("TELEGRAM_BOT_TOKEN が未設定です");
  if (!chatId) throw new Error("TELEGRAM_CHAT_ID が未設定です");

  const registry = loadJson<Registry>(REGISTRY_PATH);
  const state    = loadJson<TopicState>(STATE_PATH);

  const bot = new TelegramBot(token, { polling: false });

  const projectIds = filterProject
    ? [filterProject]
    : Object.keys(registry.projects);

  let created = 0;
  let skipped = 0;

  for (const projectId of projectIds) {
    const proj = registry.projects[projectId];
    if (!proj) {
      console.warn(`[SKIP] ${projectId}: registry に存在しません`);
      continue;
    }

    const group = registry.groups[proj.storage_group_id];
    if (!group) {
      console.warn(`[SKIP] ${projectId}: group ${proj.storage_group_id} が未定義です`);
      continue;
    }

    const targetChatId = group.telegram_chat_id;
    const topicState   = state[projectId] ?? {};

    // prefix から期待するトピック名一覧を導出
    // 例: prefix = "P003_"    → ["error","warn","info","debug","trace"] を付与
    //     prefix = "P002_conversation_" → 同様
    const SEVERITIES = ["error", "warn", "info", "debug", "trace"] as const;
    const expectedTopics = SEVERITIES.map((s) => `${proj.topic_prefix}${s}`);

    for (const topicName of expectedTopics) {
      const existing = topicState[topicName];

      if (existing && existing.topic_id !== 0) {
        console.log(`[OK]   ${projectId} / ${topicName} = ${existing.topic_id} (既存)`);
        skipped++;
        continue;
      }

      // topic_id === 0 または未登録 → 作成
      console.log(`[CREATE] ${projectId} / ${topicName} ...`);
      try {
        // node-telegram-bot-api の型定義に createForumTopic がない場合は any キャスト
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (bot as any).createForumTopic(targetChatId, topicName);
        const newTopicId: number = result.message_thread_id;

        if (!state[projectId]) state[projectId] = {};
        state[projectId][topicName] = {
          topic_id:         newTopicId,
          created_at:       nowIso(),
          successor_serial: 0,
        };

        console.log(`[DONE]   ${projectId} / ${topicName} = ${newTopicId}`);
        created++;

        // Telegram rate limit 対策: 作成は1秒に1件
        await sleep(1000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[ERROR]  ${projectId} / ${topicName}: ${msg}`);
      }
    }
  }

  // 更新を topics.json に書き戻す
  saveJson(STATE_PATH, state);

  console.log(`\n完了: 作成=${created} 件 / スキップ=${skipped} 件`);
  console.log(`topics.json を更新しました: ${STATE_PATH}`);
}

// ---- CLI エントリポイント ----

const args  = process.argv.slice(2);
const pIdx  = args.indexOf("--project");
const filterProject = pIdx !== -1 ? args[pIdx + 1] : undefined;

provision(filterProject).catch((e) => {
  console.error("provision 失敗:", e instanceof Error ? e.message : e);
  process.exit(1);
});

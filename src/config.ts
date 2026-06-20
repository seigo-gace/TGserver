import * as dotenv from "dotenv";
dotenv.config();

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required env: ${key}`);
  return v;
}

export const config = {
  telegram: {
    botToken: required("TELEGRAM_BOT_TOKEN"),
    chatId: required("TELEGRAM_CHAT_ID"),
  },
  redis: { url: process.env.REDIS_URL ?? "redis://redis:6379" },
  meili: {
    host: required("MEILI_HOST"),
    masterKey: required("MEILI_MASTER_KEY"),
  },
  tgs: {
    port: Number(process.env.TGS_PORT ?? 3000),
    env: process.env.TGS_ENV ?? "production",
    logLevel: process.env.TGS_LOG_LEVEL ?? "info",
    maxWaitMs: Number(process.env.TGS_MAX_WAIT_MS ?? 10000),
  },
  // 制約B: 単一グループ20通/分（KB-0005）
  rate: { maxTokens: 20, refillMs: 3000, maxRetries: 3 },
  dedup: { windowMs: 24 * 60 * 60 * 1000, maxEntries: 500_000 },
  message: { maxLength: 4096 }, // Telegram上限
} as const;

import * as dotenv from "dotenv";
dotenv.config();

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required env: ${key}`);
  return v;
}

function optionalNumber(key: string): number {
  const raw = process.env[key]?.trim();
  if (!raw) return 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid numeric env: ${key}`);
  return value;
}

export const config = {
  telegram: {
    botToken: required("TELEGRAM_BOT_TOKEN"),
    chatId: required("TELEGRAM_CHAT_ID"),
    appStorageChatId: process.env.TELEGRAM_APP_STORAGE_CHAT_ID?.trim() ?? "",
    mtproto: {
      apiId: optionalNumber("TELEGRAM_MTPROTO_API_ID"),
      apiHash: process.env.TELEGRAM_MTPROTO_API_HASH?.trim() ?? "",
      session: process.env.TELEGRAM_MTPROTO_SESSION?.trim() ?? "",
      moduleName: process.env.TELEGRAM_MTPROTO_MODULE?.trim() || "teleproto",
    },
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
    storageTempDir: process.env.TGS_STORAGE_TMP_DIR?.trim() || "/tmp/tgs-astera-storage",
    storageInternalToken: process.env.TGS_STORAGE_INTERNAL_TOKEN?.trim() ?? "",
  },
  // 個人用途: fire-and-forgetのためHTTPをブロックしない。Telegram側は控えめに維持。
  rate: { maxTokens: 20, refillMs: 3000, maxRetries: 1 },
  dedup: { windowMs: 24 * 60 * 60 * 1000, maxEntries: 500_000 },
  message: { maxLength: 4096 }, // Telegram上限
} as const;

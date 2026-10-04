import {
  normalizeTelegramLocator,
  TelegramLocator,
} from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  ProviderReceiptConflictError,
  ProviderReceiptStore,
} from "./provider-receipt-store";

type ReceiptRow = Record<string, unknown> & {
  operation_id: unknown;
  provider_id: unknown;
  bot_slot_id: unknown;
  chat_id: unknown;
  message_thread_id: unknown;
  message_id: unknown;
  telegram_file_id: unknown;
  telegram_file_unique_id: unknown;
  topic_generation: unknown;
  manifest_version: unknown;
};

const SELECT_COLUMNS = `
  operation_id,
  provider_id,
  bot_slot_id,
  chat_id,
  message_thread_id,
  message_id,
  telegram_file_id,
  telegram_file_unique_id,
  topic_generation,
  manifest_version
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function nullableText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function positiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function rowToLocator(row: ReceiptRow): TelegramLocator {
  return normalizeTelegramLocator({
    providerId: text(row.provider_id, "PROVIDER_ID_REQUIRED"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_REQUIRED"),
    chatId: text(row.chat_id, "CHAT_ID_REQUIRED"),
    messageThreadId: positiveInt(row.message_thread_id, "MESSAGE_THREAD_ID_INVALID"),
    messageId: positiveInt(row.message_id, "MESSAGE_ID_INVALID") ?? 0,
    fileId: nullableText(row.telegram_file_id),
    fileUniqueId: nullableText(row.telegram_file_unique_id),
    generation: positiveInt(row.topic_generation, "GENERATION_INVALID"),
    manifestVersion: positiveInt(row.manifest_version, "MANIFEST_VERSION_INVALID"),
  });
}

function locatorEquals(a: TelegramLocator, b: TelegramLocator): boolean {
  return a.providerId === b.providerId
    && a.botSlotId === b.botSlotId
    && a.chatId === b.chatId
    && a.messageThreadId === b.messageThreadId
    && a.messageId === b.messageId
    && a.fileId === b.fileId
    && a.fileUniqueId === b.fileUniqueId
    && a.generation === b.generation
    && a.manifestVersion === b.manifestVersion;
}

export class PostgresProviderReceiptStore implements ProviderReceiptStore {
  constructor(private readonly sql: SqlExecutor) {}

  async record(operationId: string, locatorInput: TelegramLocator): Promise<void> {
    const id = operationId.trim();
    if (!id) throw new Error("OPERATION_ID_REQUIRED");
    const locator = normalizeTelegramLocator(locatorInput);

    const inserted = await this.sql.query<ReceiptRow>(
      `
      INSERT INTO tgs_provider_receipts (
        operation_id,
        provider_id,
        bot_slot_id,
        chat_id,
        message_thread_id,
        message_id,
        telegram_file_id,
        telegram_file_unique_id,
        topic_generation,
        manifest_version
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (operation_id) DO NOTHING
      RETURNING ${SELECT_COLUMNS}
      `,
      [
        id,
        locator.providerId,
        locator.botSlotId,
        locator.chatId,
        locator.messageThreadId ?? null,
        locator.messageId,
        locator.fileId ?? null,
        locator.fileUniqueId ?? null,
        locator.generation ?? null,
        locator.manifestVersion ?? null,
      ],
    );
    if (inserted.rows[0]) return;

    const existing = await this.get(id);
    if (!existing) throw new Error("PROVIDER_RECEIPT_LOOKUP_FAILED");
    if (!locatorEquals(existing, locator)) throw new ProviderReceiptConflictError(id);
  }

  async get(operationId: string): Promise<TelegramLocator | null> {
    const id = operationId.trim();
    if (!id) throw new Error("OPERATION_ID_REQUIRED");
    const result = await this.sql.query<ReceiptRow>(
      `SELECT ${SELECT_COLUMNS} FROM tgs_provider_receipts WHERE operation_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ? rowToLocator(result.rows[0]) : null;
  }
}

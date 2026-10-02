import { TelegramLocator } from "../../control/operation-ledger";
import { LogEntry, RoutingDestination } from "../../types";
import { ProviderDeliveryError } from "../provider-errors";
import { ProviderReceiptStore } from "../provider-receipt-store";

export type TopicMessageSender = (
  chatId: string,
  topicId: number,
  text: string,
) => Promise<number>;

export type EventCommitContext = {
  operationId: string;
};

export type HostedTelegramEventCommitterOptions = {
  providerId: string;
  botSlotId: string;
  maxTextLength: number;
  sender: TopicMessageSender;
  receipts: ProviderReceiptStore;
};

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function telegramErrorCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as {
    response?: {
      statusCode?: unknown;
      body?: { error_code?: unknown };
    };
  };
  const bodyCode = Number(candidate.response?.body?.error_code);
  if (Number.isSafeInteger(bodyCode) && bodyCode > 0) return bodyCode;
  const statusCode = Number(candidate.response?.statusCode);
  if (Number.isSafeInteger(statusCode) && statusCode > 0) return statusCode;
  return undefined;
}

export function classifyHostedTelegramFailure(error: unknown): ProviderDeliveryError {
  if (error instanceof ProviderDeliveryError) return error;
  const code = telegramErrorCode(error);
  if (code !== undefined && code >= 400 && code < 500) {
    return new ProviderDeliveryError(`TELEGRAM_HTTP_${code}`, "NOT_COMMITTED");
  }
  return new ProviderDeliveryError("TELEGRAM_ACK_UNKNOWN", "AMBIGUOUS");
}

/**
 * Hosted Bot API event committer for single-message vNext events.
 *
 * Commit order:
 * 1) Telegram returns a valid message_id;
 * 2) exact locator is durably journaled by operation_id;
 * 3) locator is returned to the Operation Ledger coordinator.
 *
 * If step 2 fails after Telegram accepted the message, the result is ambiguous,
 * never safe-to-retry. A durable receipt lets reconciliation repair a crash that
 * occurs between steps 2 and 3 without re-sending the Telegram message.
 */
export class HostedTelegramEventCommitter {
  private readonly providerId: string;
  private readonly botSlotId: string;
  private readonly maxTextLength: number;
  private readonly sender: TopicMessageSender;
  private readonly receipts: ProviderReceiptStore;

  constructor(options: HostedTelegramEventCommitterOptions) {
    this.providerId = required(options.providerId, "PROVIDER_ID_REQUIRED");
    this.botSlotId = required(options.botSlotId, "BOT_SLOT_ID_REQUIRED");
    if (!Number.isSafeInteger(options.maxTextLength) || options.maxTextLength <= 0) {
      throw new Error("MAX_TEXT_LENGTH_INVALID");
    }
    this.maxTextLength = options.maxTextLength;
    this.sender = options.sender;
    this.receipts = options.receipts;
  }

  async commit(
    entry: LogEntry,
    destination: RoutingDestination,
    context: EventCommitContext,
  ): Promise<{ locator: TelegramLocator }> {
    const operationId = required(context.operationId, "OPERATION_ID_REQUIRED");
    const chatId = required(destination.chatId, "CHAT_ID_REQUIRED");
    if (!Number.isSafeInteger(destination.topicId) || destination.topicId <= 0) {
      throw new ProviderDeliveryError("MESSAGE_THREAD_ID_INVALID", "NOT_COMMITTED");
    }
    if (entry.message.length > this.maxTextLength) {
      throw new ProviderDeliveryError("EVENT_TEXT_REQUIRES_MULTIPART", "NOT_COMMITTED");
    }

    let messageId: number;
    try {
      messageId = await this.sender(chatId, destination.topicId, entry.message);
    } catch (error) {
      throw classifyHostedTelegramFailure(error);
    }

    if (!Number.isSafeInteger(messageId) || messageId <= 0) {
      throw new ProviderDeliveryError("TELEGRAM_RECEIPT_INVALID", "AMBIGUOUS");
    }

    const locator: TelegramLocator = {
      providerId: this.providerId,
      botSlotId: this.botSlotId,
      chatId,
      messageThreadId: destination.topicId,
      messageId,
    };

    try {
      await this.receipts.record(operationId, locator);
    } catch {
      throw new ProviderDeliveryError("PROVIDER_RECEIPT_PERSIST_FAILED", "AMBIGUOUS");
    }

    return { locator };
  }
}

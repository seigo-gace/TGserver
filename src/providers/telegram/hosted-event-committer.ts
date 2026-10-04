import { TelegramLocator } from "../../control/operation-ledger";
import { VNextEventEntry } from "../../ingest/vnext-event";
import { RoutingDestination } from "../../types";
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

export type SingleTelegramTextCommitInput = HostedTelegramEventCommitterOptions & {
  entry: VNextEventEntry;
  destination: RoutingDestination;
  context: EventCommitContext;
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

function telegramRetryAfterMs(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as {
    response?: { body?: { parameters?: { retry_after?: unknown } } };
  };
  const seconds = Number(candidate.response?.body?.parameters?.retry_after);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return undefined;
  return seconds * 1000;
}

export function classifyHostedTelegramFailure(error: unknown): ProviderDeliveryError {
  if (error instanceof ProviderDeliveryError) return error;
  const code = telegramErrorCode(error);
  if (code !== undefined && code >= 400 && code < 500) {
    return new ProviderDeliveryError(
      `TELEGRAM_HTTP_${code}`,
      "NOT_COMMITTED",
      `TELEGRAM_HTTP_${code}`,
      code === 429 ? telegramRetryAfterMs(error) : undefined,
    );
  }
  return new ProviderDeliveryError("TELEGRAM_ACK_UNKNOWN", "AMBIGUOUS");
}

/**
 * Shared single-message commit primitive used by Hosted/Local provider-pool
 * adapters after a concrete sender has been selected.
 *
 * Commit order:
 * 1) Telegram returns a valid message_id;
 * 2) exact locator is durably journaled by operation_id;
 * 3) locator is returned to the Operation Ledger coordinator.
 */
export async function commitSingleTelegramTextWithReceipt(
  input: SingleTelegramTextCommitInput,
): Promise<{ locator: TelegramLocator }> {
  const providerId = required(input.providerId, "PROVIDER_ID_REQUIRED");
  const botSlotId = required(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
  const operationId = required(input.context.operationId, "OPERATION_ID_REQUIRED");
  const chatId = required(input.destination.chatId, "CHAT_ID_REQUIRED");
  if (!Number.isSafeInteger(input.maxTextLength) || input.maxTextLength <= 0) {
    throw new Error("MAX_TEXT_LENGTH_INVALID");
  }
  if (!Number.isSafeInteger(input.destination.topicId) || input.destination.topicId <= 0) {
    throw new ProviderDeliveryError("MESSAGE_THREAD_ID_INVALID", "NOT_COMMITTED");
  }
  if (input.entry.message.length > input.maxTextLength) {
    throw new ProviderDeliveryError("EVENT_TEXT_REQUIRES_MULTIPART", "NOT_COMMITTED");
  }

  let messageId: number;
  try {
    messageId = await input.sender(chatId, input.destination.topicId, input.entry.message);
  } catch (error) {
    throw classifyHostedTelegramFailure(error);
  }

  if (!Number.isSafeInteger(messageId) || messageId <= 0) {
    throw new ProviderDeliveryError("TELEGRAM_RECEIPT_INVALID", "AMBIGUOUS");
  }

  const locator: TelegramLocator = {
    providerId,
    botSlotId,
    chatId,
    messageThreadId: input.destination.topicId,
    messageId,
  };

  try {
    await input.receipts.record(operationId, locator);
  } catch {
    throw new ProviderDeliveryError("PROVIDER_RECEIPT_PERSIST_FAILED", "AMBIGUOUS");
  }

  return { locator };
}

/**
 * Hosted Bot API event committer for single-message vNext events.
 *
 * If the durable receipt write fails after Telegram accepted the message, the
 * result is ambiguous and never safe-to-retry blindly.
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
    entry: VNextEventEntry,
    destination: RoutingDestination,
    context: EventCommitContext,
  ): Promise<{ locator: TelegramLocator }> {
    return commitSingleTelegramTextWithReceipt({
      providerId: this.providerId,
      botSlotId: this.botSlotId,
      maxTextLength: this.maxTextLength,
      sender: this.sender,
      receipts: this.receipts,
      entry,
      destination,
      context,
    });
  }
}

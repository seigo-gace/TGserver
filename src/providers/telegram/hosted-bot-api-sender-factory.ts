import { EligibleBotSlot } from "../provider-registry";
import { HostedSenderFactory } from "./hosted-bot-sender-resolver";
import { TopicMessageSender } from "./hosted-event-committer";

export type HostedBotApiFetch = typeof fetch;

export type HostedBotApiSenderFactoryOptions = {
  timeoutMs: number;
  apiOrigin?: string;
  fetchImpl?: HostedBotApiFetch;
};

type TelegramApiBody = {
  ok?: boolean;
  result?: { message_id?: unknown };
  error_code?: unknown;
  description?: unknown;
  parameters?: { retry_after?: unknown };
};

export class TelegramBotApiHttpError extends Error {
  readonly response: {
    statusCode: number;
    body: {
      error_code?: number;
      description?: string;
      parameters?: { retry_after?: number };
    };
  };

  constructor(statusCode: number, body: TelegramBotApiHttpError["response"]["body"]) {
    super(`TELEGRAM_HTTP_${statusCode}`);
    this.name = "TelegramBotApiHttpError";
    this.response = { statusCode, body };
  }
}

export class TelegramBotApiTransportError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "TelegramBotApiTransportError";
  }
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function normalizeOrigin(value: string | undefined): string {
  const origin = (value ?? "https://api.telegram.org").trim().replace(/\/+$/, "");
  const parsed = new URL(origin);
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !loopback) {
    throw new Error("TELEGRAM_API_ORIGIN_INSECURE");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("TELEGRAM_API_ORIGIN_INVALID");
  }
  return origin;
}

function parseBody(value: unknown): TelegramApiBody {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as TelegramApiBody;
}

function httpError(status: number, body: TelegramApiBody): TelegramBotApiHttpError {
  const errorCode = Number(body.error_code);
  const retryAfter = Number(body.parameters?.retry_after);
  return new TelegramBotApiHttpError(status, {
    ...(Number.isSafeInteger(errorCode) && errorCode > 0 ? { error_code: errorCode } : {}),
    ...(typeof body.description === "string" && body.description.trim()
      ? { description: body.description.trim().slice(0, 512) }
      : {}),
    ...(Number.isSafeInteger(retryAfter) && retryAfter > 0
      ? { parameters: { retry_after: retryAfter } }
      : {}),
  });
}

/**
 * Concrete Hosted Telegram Bot API sender factory for vNext event delivery.
 *
 * Secret handling boundary:
 * - the Bot token is used only to construct the outbound request URL;
 * - the token is never copied into thrown errors or returned values;
 * - callers persist only opaque credential_ref values and Telegram locator facts.
 *
 * The timeout is caller-supplied so production values remain benchmark/policy
 * derived rather than hardcoded in the transport.
 */
export function createHostedBotApiSenderFactory(
  options: HostedBotApiSenderFactoryOptions,
): HostedSenderFactory {
  const timeoutMs = positiveInt(options.timeoutMs, "TELEGRAM_API_TIMEOUT_INVALID");
  const apiOrigin = normalizeOrigin(options.apiOrigin);
  const fetchImpl = options.fetchImpl ?? fetch;

  return async (credential: string, slot: EligibleBotSlot): Promise<TopicMessageSender> => {
    const token = required(credential, "BOT_CREDENTIAL_EMPTY");
    if (slot.providerMode !== "HOSTED_BOT_API") {
      throw new Error("HOSTED_SENDER_PROVIDER_MODE_UNSUPPORTED");
    }

    return async (chatId: string, topicId: number, text: string): Promise<number> => {
      const chat = required(chatId, "CHAT_ID_REQUIRED");
      const threadId = positiveInt(topicId, "MESSAGE_THREAD_ID_INVALID");
      const message = required(text, "TELEGRAM_TEXT_REQUIRED");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(`${apiOrigin}/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: chat,
            message_thread_id: threadId,
            text: message,
          }),
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) {
          throw new TelegramBotApiTransportError("TELEGRAM_API_TIMEOUT");
        }
        throw new TelegramBotApiTransportError("TELEGRAM_API_UNAVAILABLE");
      } finally {
        clearTimeout(timer);
      }

      let payload: TelegramApiBody;
      try {
        payload = parseBody(await response.json());
      } catch {
        throw new TelegramBotApiTransportError("TELEGRAM_API_RESPONSE_INVALID");
      }
      if (!response.ok || payload.ok !== true) {
        throw httpError(response.status || Number(payload.error_code) || 500, payload);
      }
      const messageId = Number(payload.result?.message_id);
      if (!Number.isSafeInteger(messageId) || messageId <= 0) {
        throw new TelegramBotApiTransportError("TELEGRAM_API_RECEIPT_INVALID");
      }
      return messageId;
    };
  };
}

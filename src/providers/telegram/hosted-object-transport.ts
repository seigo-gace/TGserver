import { TelegramLocator } from "../../control/operation-ledger";
import { EligibleBotSlot } from "../provider-registry";
import {
  HostedBotApiFetch,
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "./hosted-bot-api-sender-factory";

export type HostedTelegramObjectTransport = {
  upload(input: {
    chatId: string;
    topicId: number;
    bytes: Buffer;
    fileName: string;
    contentType?: string;
  }): Promise<TelegramLocator>;
  download(fileId: string): Promise<Buffer>;
  delete(chatId: string, messageId: number): Promise<void>;
};

export type HostedObjectTransportFactoryOptions = {
  timeoutMs: number;
  apiOrigin?: string;
  fetchImpl?: HostedBotApiFetch;
};

type TelegramApiBody = {
  ok?: boolean;
  result?: {
    message_id?: unknown;
    document?: { file_id?: unknown; file_unique_id?: unknown };
    file_path?: unknown;
    file_size?: unknown;
  } | boolean;
  error_code?: unknown;
  description?: unknown;
  parameters?: { retry_after?: unknown };
};

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function normalizeOrigin(value: string | undefined): string {
  const origin = (value ?? "https://api.telegram.org").trim().replace(/\/+$/, "");
  const parsed = new URL(origin);
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !loopback) throw new Error("TELEGRAM_API_ORIGIN_INSECURE");
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("TELEGRAM_API_ORIGIN_INVALID");
  }
  return origin;
}

function parseJson(value: unknown): TelegramApiBody {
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

async function timedFetch(
  fetchImpl: HostedBotApiFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch {
    if (controller.signal.aborted) throw new TelegramBotApiTransportError("TELEGRAM_API_TIMEOUT");
    throw new TelegramBotApiTransportError("TELEGRAM_API_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
  }
}

async function jsonResponse(response: Response): Promise<TelegramApiBody> {
  let body: TelegramApiBody;
  try {
    body = parseJson(await response.json());
  } catch {
    throw new TelegramBotApiTransportError("TELEGRAM_API_RESPONSE_INVALID");
  }
  if (!response.ok || body.ok !== true) {
    throw httpError(response.status || Number(body.error_code) || 500, body);
  }
  return body;
}

function resultObject(body: TelegramApiBody): Exclude<TelegramApiBody["result"], boolean | undefined> {
  if (!body.result || typeof body.result !== "object" || Array.isArray(body.result)) {
    throw new TelegramBotApiTransportError("TELEGRAM_API_RECEIPT_INVALID");
  }
  return body.result;
}

function filePath(value: unknown): string {
  const path = required(value, "TELEGRAM_FILE_PATH_INVALID");
  if (path.startsWith("/") || path.includes("..") || !/^[A-Za-z0-9_./-]+$/.test(path)) {
    throw new TelegramBotApiTransportError("TELEGRAM_FILE_PATH_INVALID");
  }
  return path;
}

/**
 * Concrete Hosted Bot API object transport.
 *
 * Provider limits are taken only from verified Provider capabilities. Tokens are
 * kept inside the transport closure and are never returned in locators/errors.
 */
export function createHostedTelegramObjectTransport(
  credentialInput: string,
  slot: EligibleBotSlot,
  options: HostedObjectTransportFactoryOptions,
): HostedTelegramObjectTransport {
  const token = required(credentialInput, "BOT_CREDENTIAL_EMPTY");
  if (slot.providerMode !== "HOSTED_BOT_API") throw new Error("HOSTED_OBJECT_PROVIDER_MODE_UNSUPPORTED");
  const timeoutMs = positiveInt(options.timeoutMs, "TELEGRAM_API_TIMEOUT_INVALID");
  const apiOrigin = normalizeOrigin(options.apiOrigin);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxUploadBytes = positiveInt(slot.capabilities.maxUploadBytes, "PROVIDER_MAX_UPLOAD_BYTES_REQUIRED");
  const maxDownloadBytes = positiveInt(slot.capabilities.maxDownloadBytes, "PROVIDER_MAX_DOWNLOAD_BYTES_REQUIRED");

  async function botJson(method: string, init: RequestInit): Promise<TelegramApiBody> {
    const response = await timedFetch(fetchImpl, `${apiOrigin}/bot${token}/${method}`, init, timeoutMs);
    return jsonResponse(response);
  }

  return {
    async upload(input): Promise<TelegramLocator> {
      const chatId = required(input.chatId, "CHAT_ID_REQUIRED");
      const topicId = positiveInt(input.topicId, "MESSAGE_THREAD_ID_INVALID");
      if (!Buffer.isBuffer(input.bytes)) throw new Error("OBJECT_UPLOAD_BYTES_REQUIRED");
      if (input.bytes.length > maxUploadBytes) throw new Error("OBJECT_UPLOAD_EXCEEDS_PROVIDER_CAPABILITY");
      const fileName = required(input.fileName, "OBJECT_FILE_NAME_REQUIRED");
      const form = new FormData();
      form.set("chat_id", chatId);
      form.set("message_thread_id", String(topicId));
      form.set(
        "document",
        new Blob([new Uint8Array(input.bytes)], {
          type: input.contentType?.trim() || "application/octet-stream",
        }),
        fileName,
      );
      const body = await botJson("sendDocument", { method: "POST", body: form });
      const result = resultObject(body);
      const messageId = positiveInt(result.message_id, "TELEGRAM_API_RECEIPT_INVALID");
      const fileId = required(result.document?.file_id, "TELEGRAM_FILE_ID_REQUIRED");
      const fileUniqueId = typeof result.document?.file_unique_id === "string"
        ? result.document.file_unique_id.trim() || undefined
        : undefined;
      return {
        providerId: slot.providerId,
        botSlotId: slot.botSlotId,
        chatId,
        messageThreadId: topicId,
        messageId,
        fileId,
        ...(fileUniqueId ? { fileUniqueId } : {}),
      };
    },

    async download(fileIdInput): Promise<Buffer> {
      const requestedFileId = required(fileIdInput, "TELEGRAM_FILE_ID_REQUIRED");
      const body = await botJson("getFile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file_id: requestedFileId }),
      });
      const result = resultObject(body);
      const declaredSize = result.file_size === undefined ? undefined : Number(result.file_size);
      if (
        declaredSize !== undefined
        && (!Number.isSafeInteger(declaredSize) || declaredSize < 0 || declaredSize > maxDownloadBytes)
      ) {
        throw new TelegramBotApiTransportError("TELEGRAM_FILE_SIZE_INVALID_OR_EXCEEDED");
      }
      const path = filePath(result.file_path);
      const response = await timedFetch(
        fetchImpl,
        `${apiOrigin}/file/bot${token}/${path}`,
        { method: "GET" },
        timeoutMs,
      );
      if (!response.ok) throw new TelegramBotApiHttpError(response.status || 500, {});
      const headerSize = Number(response.headers.get("content-length"));
      if (Number.isSafeInteger(headerSize) && headerSize > maxDownloadBytes) {
        throw new TelegramBotApiTransportError("TELEGRAM_FILE_SIZE_INVALID_OR_EXCEEDED");
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > maxDownloadBytes) {
        throw new TelegramBotApiTransportError("TELEGRAM_FILE_SIZE_INVALID_OR_EXCEEDED");
      }
      return bytes;
    },

    async delete(chatIdInput, messageIdInput): Promise<void> {
      const chatId = required(chatIdInput, "CHAT_ID_REQUIRED");
      const messageId = positiveInt(messageIdInput, "MESSAGE_ID_INVALID");
      const body = await botJson("deleteMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
      });
      if (body.result !== true) throw new TelegramBotApiTransportError("TELEGRAM_DELETE_RECEIPT_INVALID");
    },
  };
}

import { SqlExecutor } from "../../control/postgres-operation-ledger";
import { CredentialResolver } from "../credential-resolver";
import { ProviderDeliveryError } from "../provider-errors";
import { ForumTopicCreateInput, ForumTopicCreator } from "../../registry/topic-provisioner";
import { classifyHostedTelegramFailure } from "./hosted-event-committer";
import {
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "./hosted-bot-api-sender-factory";

export interface ActiveBotCredentialReferenceLookup {
  resolve(input: {
    providerId: string;
    botSlotId: string;
    chatId: string;
  }): Promise<string>;
}

export type HostedForumTopicCreatorOptions = {
  timeoutMs: number;
  apiOrigin?: string;
  fetchImpl?: typeof fetch;
};

type Row = Record<string, unknown>;
type TelegramTopicBody = {
  ok?: boolean;
  result?: { message_thread_id?: unknown };
  error_code?: unknown;
  description?: unknown;
  parameters?: { retry_after?: unknown };
};

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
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

function parseBody(value: unknown): TelegramTopicBody {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as TelegramTopicBody;
}

function httpError(status: number, body: TelegramTopicBody): TelegramBotApiHttpError {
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
 * Resolves only an ACTIVE provider/bot/group assignment. The durable journal
 * already snapshots provider/bot/chat before the external createTopic side effect;
 * this lookup prevents that snapshot from dereferencing a retired/unassigned slot.
 */
export class PostgresActiveBotCredentialReferenceLookup
implements ActiveBotCredentialReferenceLookup {
  constructor(private readonly sql: SqlExecutor) {}

  async resolve(input: {
    providerId: string;
    botSlotId: string;
    chatId: string;
  }): Promise<string> {
    const providerId = required(input.providerId, "PROVIDER_ID_REQUIRED");
    const botSlotId = required(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const chatId = required(input.chatId, "CHAT_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `
      SELECT b.credential_ref
      FROM tgs_bot_slots b
      JOIN tgs_providers p
        ON p.provider_id = b.provider_id
       AND p.state = 'ACTIVE'
       AND p.mode = 'HOSTED_BOT_API'
      JOIN tgs_group_bot_slots a
        ON a.bot_slot_id = b.bot_slot_id
       AND a.state = 'ACTIVE'
      JOIN tgs_groups g
        ON g.group_id = a.group_id
       AND g.state = 'ACTIVE'
      WHERE b.provider_id = $1
        AND b.bot_slot_id = $2
        AND b.state = 'ACTIVE'
        AND g.telegram_chat_id = $3
        AND (b.cooldown_until IS NULL OR b.cooldown_until <= now())
      LIMIT 1
      `,
      [providerId, botSlotId, chatId],
    );
    const ref = result.rows[0]?.credential_ref;
    if (typeof ref !== "string" || !ref.trim()) {
      throw new ProviderDeliveryError("TOPIC_CREATE_BOT_NOT_ELIGIBLE", "NOT_COMMITTED");
    }
    return ref.trim();
  }
}

/**
 * Concrete Hosted Bot API forum-topic creator used by crash-safe TopicProvisioner.
 * HTTP 4xx responses are classified through the existing provider certainty model;
 * network/timeout/invalid acknowledgement remains AMBIGUOUS so TopicProvisioner
 * never issues a blind duplicate create request.
 */
export class HostedBotApiForumTopicCreator implements ForumTopicCreator {
  private readonly timeoutMs: number;
  private readonly apiOrigin: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly lookup: ActiveBotCredentialReferenceLookup,
    private readonly credentials: CredentialResolver,
    options: HostedForumTopicCreatorOptions,
  ) {
    this.timeoutMs = positiveInt(options.timeoutMs, "TELEGRAM_API_TIMEOUT_INVALID");
    this.apiOrigin = normalizeOrigin(options.apiOrigin);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async createForumTopic(input: ForumTopicCreateInput): Promise<{ messageThreadId: number }> {
    const providerId = required(input.providerId, "PROVIDER_ID_REQUIRED");
    const botSlotId = required(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const chatId = required(input.chatId, "CHAT_ID_REQUIRED");
    const topicName = required(input.topicName, "TOPIC_NAME_REQUIRED");
    const credentialRef = await this.lookup.resolve({ providerId, botSlotId, chatId });
    const token = required(String(await this.credentials.resolve(credentialRef)), "BOT_CREDENTIAL_EMPTY");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiOrigin}/bot${token}/createForumTopic`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, name: topicName }),
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) {
        throw new ProviderDeliveryError("TELEGRAM_API_TIMEOUT", "AMBIGUOUS");
      }
      throw new ProviderDeliveryError("TELEGRAM_API_UNAVAILABLE", "AMBIGUOUS");
    } finally {
      clearTimeout(timer);
    }

    let body: TelegramTopicBody;
    try {
      body = parseBody(await response.json());
    } catch {
      throw new ProviderDeliveryError("TELEGRAM_API_RESPONSE_INVALID", "AMBIGUOUS");
    }
    if (!response.ok || body.ok !== true) {
      throw classifyHostedTelegramFailure(httpError(response.status || Number(body.error_code) || 500, body));
    }
    const messageThreadId = Number(body.result?.message_thread_id);
    if (!Number.isSafeInteger(messageThreadId) || messageThreadId <= 0) {
      throw new ProviderDeliveryError("TOPIC_CREATE_RECEIPT_INVALID", "AMBIGUOUS");
    }
    return { messageThreadId };
  }
}

// Re-export keeps concrete transport error vocabulary discoverable to runtime
// composition without coupling TopicProvisioner itself to HTTP details.
export { TelegramBotApiTransportError };

import { SqlExecutor } from "../control/postgres-operation-ledger";
import {
  GroupCatalogRecord,
  PostgresGroupCatalog,
} from "./postgres-group-catalog";

export type GroupBotVerificationRecord = {
  groupId: string;
  groupKey: string;
  botSlotId: string;
  telegramChatId: string;
  forumEnabled: boolean;
  canManageTopics: boolean;
  canDeleteMessages: boolean;
  verifiedAt: string;
  evidenceRevision: number;
};

export class GroupVerificationError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "GroupVerificationError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new GroupVerificationError(code);
  return value.trim();
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new GroupVerificationError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new GroupVerificationError(code);
  return parsed;
}

function bool(value: unknown, code: string): boolean {
  if (typeof value === "boolean") return value;
  if (value === "t" || value === "true") return true;
  if (value === "f" || value === "false") return false;
  throw new GroupVerificationError(code);
}

function iso(value: unknown, code: string): string {
  const parsed = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(parsed.getTime())) throw new GroupVerificationError(code);
  return parsed.toISOString();
}

function fromRow(row: Row): GroupBotVerificationRecord {
  return {
    groupId: uuid(row.group_id, "GROUP_ID_INVALID"),
    groupKey: text(row.group_key, "GROUP_KEY_INVALID"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    telegramChatId: text(row.telegram_chat_id, "TELEGRAM_CHAT_ID_INVALID"),
    forumEnabled: bool(row.forum_enabled, "GROUP_FORUM_EVIDENCE_INVALID"),
    canManageTopics: bool(row.can_manage_topics, "GROUP_TOPIC_PERMISSION_EVIDENCE_INVALID"),
    canDeleteMessages: bool(row.can_delete_messages, "GROUP_DELETE_PERMISSION_EVIDENCE_INVALID"),
    verifiedAt: iso(row.verified_at, "GROUP_VERIFIED_AT_INVALID"),
    evidenceRevision: positiveInt(row.evidence_revision, "GROUP_EVIDENCE_REVISION_INVALID"),
  };
}

/** Durable Bot×Group capability evidence; no token/credential material is stored. */
export class PostgresGroupBotVerificationStore {
  constructor(private readonly sql: SqlExecutor) {}

  async record(input: {
    groupKey: string;
    botSlotId: string;
    telegramChatId: string;
    forumEnabled: boolean;
    canManageTopics: boolean;
    canDeleteMessages: boolean;
    verifiedAt: string;
  }): Promise<GroupBotVerificationRecord> {
    const groupKey = text(input.groupKey, "GROUP_KEY_REQUIRED");
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const chatId = text(input.telegramChatId, "TELEGRAM_CHAT_ID_REQUIRED");
    const verifiedAt = iso(input.verifiedAt, "GROUP_VERIFIED_AT_INVALID");
    const result = await this.sql.query<Row>(
      `INSERT INTO tgs_group_bot_verifications (
         group_id, bot_slot_id, telegram_chat_id, forum_enabled,
         can_manage_topics, can_delete_messages, verified_at, evidence_revision
       )
       SELECT g.group_id, b.bot_slot_id, g.telegram_chat_id, $4, $5, $6, $7::timestamptz, 1
       FROM tgs_groups g
       JOIN tgs_bot_slots b ON b.bot_slot_id = $2
       JOIN tgs_providers p ON p.provider_id = b.provider_id
       WHERE g.group_key = $1
         AND g.telegram_chat_id = $3
         AND g.state IN ('VERIFYING','STANDBY','ACTIVE')
         AND b.state IN ('VERIFYING','STANDBY','ACTIVE')
         AND p.state IN ('VERIFYING','STANDBY','ACTIVE')
       ON CONFLICT (group_id, bot_slot_id) DO UPDATE SET
         telegram_chat_id = EXCLUDED.telegram_chat_id,
         forum_enabled = EXCLUDED.forum_enabled,
         can_manage_topics = EXCLUDED.can_manage_topics,
         can_delete_messages = EXCLUDED.can_delete_messages,
         verified_at = EXCLUDED.verified_at,
         evidence_revision = tgs_group_bot_verifications.evidence_revision + 1,
         updated_at = now()
       RETURNING group_id, $1::text AS group_key, bot_slot_id, telegram_chat_id,
         forum_enabled, can_manage_topics, can_delete_messages, verified_at, evidence_revision`,
      [
        groupKey,
        botSlotId,
        chatId,
        input.forumEnabled,
        input.canManageTopics,
        input.canDeleteMessages,
        verifiedAt,
      ],
    );
    if (!result.rows[0]) throw new GroupVerificationError("GROUP_VERIFICATION_TARGET_INVALID");
    return fromRow(result.rows[0]);
  }

  async assertActivationEvidence(input: {
    groupKey: string;
    requiredBotSlotIds: readonly string[];
    verifiedAfter: string;
  }): Promise<void> {
    const groupKey = text(input.groupKey, "GROUP_KEY_REQUIRED");
    const verifiedAfter = iso(input.verifiedAfter, "GROUP_VERIFIED_AFTER_INVALID");
    if (!Array.isArray(input.requiredBotSlotIds) || input.requiredBotSlotIds.length === 0) {
      throw new GroupVerificationError("GROUP_REQUIRED_BOTS_EMPTY");
    }
    const required = [...new Set(input.requiredBotSlotIds.map((id) => text(id, "BOT_SLOT_ID_REQUIRED")))];
    if (required.length !== input.requiredBotSlotIds.length) {
      throw new GroupVerificationError("GROUP_REQUIRED_BOTS_DUPLICATE");
    }

    for (const botSlotId of required) {
      const result = await this.sql.query<Row>(
        `SELECT v.group_id
         FROM tgs_group_bot_verifications v
         JOIN tgs_groups g ON g.group_id = v.group_id
         JOIN tgs_bot_slots b ON b.bot_slot_id = v.bot_slot_id
         JOIN tgs_providers p ON p.provider_id = b.provider_id
         WHERE g.group_key = $1
           AND v.bot_slot_id = $2
           AND v.telegram_chat_id = g.telegram_chat_id
           AND v.forum_enabled = TRUE
           AND v.can_manage_topics = TRUE
           AND v.can_delete_messages = TRUE
           AND v.verified_at >= $3::timestamptz
           AND b.state = 'ACTIVE'
           AND p.state = 'ACTIVE'
         LIMIT 1`,
        [groupKey, botSlotId, verifiedAfter],
      );
      if (!result.rows[0]) {
        throw new GroupVerificationError(`GROUP_BOT_VERIFICATION_REQUIRED:${botSlotId}`);
      }
    }
  }
}

/** Activates a Group only after caller-specified current Bot evidence is proven. */
export class VerifiedGroupActivator {
  constructor(
    private readonly verifications: Pick<PostgresGroupBotVerificationStore, "assertActivationEvidence">,
    private readonly groups: Pick<PostgresGroupCatalog, "activateGroup">,
  ) {}

  async activate(input: {
    groupKey: string;
    requiredBotSlotIds: readonly string[];
    verifiedAfter: string;
  }): Promise<GroupCatalogRecord> {
    await this.verifications.assertActivationEvidence(input);
    return this.groups.activateGroup(text(input.groupKey, "GROUP_KEY_REQUIRED"));
  }
}

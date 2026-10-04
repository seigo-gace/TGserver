import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type GroupCatalogState =
  | "STANDBY"
  | "VERIFYING"
  | "ACTIVE"
  | "DRAINING"
  | "READ_ONLY"
  | "RETIRED"
  | "QUARANTINED";

export type GroupPoolRecord = {
  poolId: string;
  poolKey: string;
  storageClass: string;
  state: GroupCatalogState;
  createdAt: string;
  updatedAt: string;
};

export type GroupCatalogRecord = {
  groupId: string;
  groupKey: string;
  poolId: string;
  providerId: string;
  botSlotId: string;
  telegramChatId: string;
  shardKey: string;
  state: GroupCatalogState;
  createdAt: string;
  updatedAt: string;
};

export class GroupCatalogConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "GroupCatalogConflictError";
  }
}

type Row = Record<string, unknown>;

const STATES = new Set<GroupCatalogState>([
  "STANDBY",
  "VERIFYING",
  "ACTIVE",
  "DRAINING",
  "READ_ONLY",
  "RETIRED",
  "QUARANTINED",
]);

const REGISTER_STATES = new Set<GroupCatalogState>(["STANDBY", "VERIFYING"]);

const POOL_COLUMNS = `
  pool_id,
  pool_key,
  storage_class,
  state,
  created_at,
  updated_at
`;

const GROUP_COLUMNS = `
  group_id,
  group_key,
  pool_id,
  provider_id,
  bot_slot_id,
  telegram_chat_id,
  shard_key,
  state,
  created_at,
  updated_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function isoDate(value: unknown, code: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(code);
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new Error(code);
    return parsed.toISOString();
  }
  throw new Error(code);
}

function parseState(value: unknown): GroupCatalogState {
  const state = text(value, "GROUP_STATE_INVALID") as GroupCatalogState;
  if (!STATES.has(state)) throw new Error("GROUP_STATE_INVALID");
  return state;
}

function poolFromRow(row: Row): GroupPoolRecord {
  return {
    poolId: text(row.pool_id, "POOL_ID_INVALID"),
    poolKey: text(row.pool_key, "POOL_KEY_INVALID"),
    storageClass: text(row.storage_class, "STORAGE_CLASS_INVALID"),
    state: parseState(row.state),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function groupFromRow(row: Row): GroupCatalogRecord {
  return {
    groupId: text(row.group_id, "GROUP_ID_INVALID"),
    groupKey: text(row.group_key, "GROUP_KEY_INVALID"),
    poolId: text(row.pool_id, "POOL_ID_INVALID"),
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    telegramChatId: text(row.telegram_chat_id, "TELEGRAM_CHAT_ID_INVALID"),
    shardKey: text(row.shard_key, "SHARD_KEY_INVALID"),
    state: parseState(row.state),
    createdAt: isoDate(row.created_at, "CREATED_AT_INVALID"),
    updatedAt: isoDate(row.updated_at, "UPDATED_AT_INVALID"),
  };
}

function registerState(value: GroupCatalogState | undefined): GroupCatalogState {
  const state = value ?? "VERIFYING";
  if (!REGISTER_STATES.has(state)) throw new Error("GROUP_REGISTER_STATE_INVALID");
  return state;
}

export class PostgresGroupCatalog {
  constructor(private readonly sql: SqlExecutor) {}

  async getPoolByKey(poolKey: string): Promise<GroupPoolRecord | null> {
    const key = text(poolKey, "POOL_KEY_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${POOL_COLUMNS} FROM tgs_group_pools WHERE pool_key = $1 LIMIT 1`,
      [key],
    );
    return result.rows[0] ? poolFromRow(result.rows[0]) : null;
  }

  async getGroupByKey(groupKey: string): Promise<GroupCatalogRecord | null> {
    const key = text(groupKey, "GROUP_KEY_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${GROUP_COLUMNS} FROM tgs_groups WHERE group_key = $1 LIMIT 1`,
      [key],
    );
    return result.rows[0] ? groupFromRow(result.rows[0]) : null;
  }

  private async getGroupByTelegramChatId(chatId: string): Promise<GroupCatalogRecord | null> {
    const id = text(chatId, "TELEGRAM_CHAT_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `SELECT ${GROUP_COLUMNS} FROM tgs_groups WHERE telegram_chat_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ? groupFromRow(result.rows[0]) : null;
  }

  async registerPool(input: {
    poolKey: string;
    storageClass: string;
    poolId?: string;
    initialState?: GroupCatalogState;
  }): Promise<GroupPoolRecord> {
    const poolKey = text(input.poolKey, "POOL_KEY_REQUIRED");
    const storageClass = text(input.storageClass, "STORAGE_CLASS_REQUIRED");
    const poolId = input.poolId ? text(input.poolId, "POOL_ID_REQUIRED") : randomUUID();
    const state = registerState(input.initialState);

    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_group_pools (pool_id, pool_key, storage_class, state)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (pool_key) DO NOTHING
      RETURNING ${POOL_COLUMNS}
      `,
      [poolId, poolKey, storageClass, state],
    );
    if (inserted.rows[0]) return poolFromRow(inserted.rows[0]);

    const existing = await this.getPoolByKey(poolKey);
    if (!existing) throw new GroupCatalogConflictError("POOL_REGISTER_LOOKUP_FAILED");
    if (existing.storageClass !== storageClass) {
      throw new GroupCatalogConflictError("POOL_REGISTRATION_MISMATCH");
    }
    return existing;
  }

  async activatePool(poolKey: string): Promise<GroupPoolRecord> {
    const key = text(poolKey, "POOL_KEY_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_group_pools
      SET state = 'ACTIVE', updated_at = now()
      WHERE pool_key = $1 AND state IN ('VERIFYING','STANDBY')
      RETURNING ${POOL_COLUMNS}
      `,
      [key],
    );
    if (updated.rows[0]) return poolFromRow(updated.rows[0]);

    const existing = await this.getPoolByKey(key);
    if (!existing) throw new GroupCatalogConflictError("POOL_NOT_FOUND");
    if (existing.state === "ACTIVE") return existing;
    throw new GroupCatalogConflictError("POOL_ACTIVATION_NOT_ALLOWED");
  }

  async registerGroup(input: {
    groupKey: string;
    poolKey: string;
    providerId: string;
    botSlotId: string;
    telegramChatId: string;
    shardKey: string;
    groupId?: string;
    initialState?: GroupCatalogState;
  }): Promise<GroupCatalogRecord> {
    const groupKey = text(input.groupKey, "GROUP_KEY_REQUIRED");
    const poolKey = text(input.poolKey, "POOL_KEY_REQUIRED");
    const providerId = text(input.providerId, "PROVIDER_ID_REQUIRED");
    const botSlotId = text(input.botSlotId, "BOT_SLOT_ID_REQUIRED");
    const telegramChatId = text(input.telegramChatId, "TELEGRAM_CHAT_ID_REQUIRED");
    const shardKey = text(input.shardKey, "SHARD_KEY_REQUIRED");
    const groupId = input.groupId ? text(input.groupId, "GROUP_ID_REQUIRED") : randomUUID();
    const state = registerState(input.initialState);

    const pool = await this.getPoolByKey(poolKey);
    if (!pool) throw new GroupCatalogConflictError("POOL_NOT_FOUND");
    if (!new Set<GroupCatalogState>(["VERIFYING", "STANDBY", "ACTIVE"]).has(pool.state)) {
      throw new GroupCatalogConflictError("POOL_NOT_REGISTRABLE");
    }

    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_groups (
        group_id,
        group_key,
        pool_id,
        provider_id,
        bot_slot_id,
        telegram_chat_id,
        shard_key,
        state
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT DO NOTHING
      RETURNING ${GROUP_COLUMNS}
      `,
      [
        groupId,
        groupKey,
        pool.poolId,
        providerId,
        botSlotId,
        telegramChatId,
        shardKey,
        state,
      ],
    );
    if (inserted.rows[0]) return groupFromRow(inserted.rows[0]);

    const existing = await this.getGroupByKey(groupKey);
    if (existing) {
      if (
        existing.poolId !== pool.poolId
        || existing.providerId !== providerId
        || existing.botSlotId !== botSlotId
        || existing.telegramChatId !== telegramChatId
        || existing.shardKey !== shardKey
      ) {
        throw new GroupCatalogConflictError("GROUP_REGISTRATION_MISMATCH");
      }
      return existing;
    }

    const chatConflict = await this.getGroupByTelegramChatId(telegramChatId);
    if (chatConflict) {
      throw new GroupCatalogConflictError("TELEGRAM_CHAT_ID_ALREADY_REGISTERED");
    }
    throw new GroupCatalogConflictError("GROUP_REGISTER_CONFLICT");
  }

  async activateGroup(groupKey: string): Promise<GroupCatalogRecord> {
    const key = text(groupKey, "GROUP_KEY_REQUIRED");
    const updated = await this.sql.query<Row>(
      `
      UPDATE tgs_groups g
      SET state = 'ACTIVE', updated_at = now()
      FROM tgs_group_pools p
      WHERE g.group_key = $1
        AND g.pool_id = p.pool_id
        AND g.state IN ('VERIFYING','STANDBY')
        AND p.state = 'ACTIVE'
      RETURNING
        g.group_id,
        g.group_key,
        g.pool_id,
        g.provider_id,
        g.bot_slot_id,
        g.telegram_chat_id,
        g.shard_key,
        g.state,
        g.created_at,
        g.updated_at
      `,
      [key],
    );
    if (updated.rows[0]) return groupFromRow(updated.rows[0]);

    const existing = await this.getGroupByKey(key);
    if (!existing) throw new GroupCatalogConflictError("GROUP_NOT_FOUND");
    if (existing.state === "ACTIVE") return existing;
    throw new GroupCatalogConflictError("GROUP_ACTIVATION_NOT_ALLOWED");
  }
}

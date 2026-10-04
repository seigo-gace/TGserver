import { randomUUID } from "crypto";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ActiveRouteBinding = {
  routeId: string;
  poolId: string;
  poolKey: string;
  storageClass: string;
  groupId: string;
  shardKey: string;
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId: number;
  generation: number;
};

export type TopicGenerationReservation = {
  topicGenerationId: string;
  routeId: string;
  groupId: string;
  generation: number;
  reservationKey: string;
  state: "PROVISIONING" | "ACTIVE";
  messageThreadId?: number;
};

export type ActiveGroup = {
  groupId: string;
  poolId: string;
  shardKey: string;
  providerId: string;
  botSlotId: string;
  chatId: string;
};

export class RoutingRegistryConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "RoutingRegistryConflictError";
  }
}

type Row = Record<string, unknown>;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  return positiveInt(value, code);
}

function bindingFromRow(row: Row): ActiveRouteBinding {
  return {
    routeId: text(row.route_id, "ROUTE_ID_INVALID"),
    poolId: text(row.pool_id, "POOL_ID_INVALID"),
    poolKey: text(row.pool_key, "POOL_KEY_INVALID"),
    storageClass: text(row.storage_class, "STORAGE_CLASS_INVALID"),
    groupId: text(row.group_id, "GROUP_ID_INVALID"),
    shardKey: text(row.shard_key, "SHARD_KEY_INVALID"),
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    chatId: text(row.telegram_chat_id, "TELEGRAM_CHAT_ID_INVALID"),
    messageThreadId: positiveInt(row.telegram_thread_id, "MESSAGE_THREAD_ID_INVALID"),
    generation: positiveInt(row.generation, "TOPIC_GENERATION_INVALID"),
  };
}

function reservationFromRow(row: Row): TopicGenerationReservation {
  const state = text(row.state, "TOPIC_STATE_INVALID");
  if (state !== "PROVISIONING" && state !== "ACTIVE") {
    throw new Error("TOPIC_RESERVATION_STATE_INVALID");
  }
  return {
    topicGenerationId: text(row.topic_generation_id, "TOPIC_GENERATION_ID_INVALID"),
    routeId: text(row.route_id, "ROUTE_ID_INVALID"),
    groupId: text(row.group_id, "GROUP_ID_INVALID"),
    generation: positiveInt(row.generation, "TOPIC_GENERATION_INVALID"),
    reservationKey: text(row.reservation_key, "RESERVATION_KEY_INVALID"),
    state,
    messageThreadId: optionalPositiveInt(row.telegram_thread_id, "MESSAGE_THREAD_ID_INVALID"),
  };
}

function groupFromRow(row: Row): ActiveGroup {
  return {
    groupId: text(row.group_id, "GROUP_ID_INVALID"),
    poolId: text(row.pool_id, "POOL_ID_INVALID"),
    shardKey: text(row.shard_key, "SHARD_KEY_INVALID"),
    providerId: text(row.provider_id, "PROVIDER_ID_INVALID"),
    botSlotId: text(row.bot_slot_id, "BOT_SLOT_ID_INVALID"),
    chatId: text(row.telegram_chat_id, "TELEGRAM_CHAT_ID_INVALID"),
  };
}

const ACTIVE_BINDING_SELECT = `
  r.route_id,
  p.pool_id,
  p.pool_key,
  p.storage_class,
  g.group_id,
  g.shard_key,
  g.provider_id,
  g.bot_slot_id,
  g.telegram_chat_id,
  t.telegram_thread_id,
  t.generation
`;

export class PostgresRoutingRegistry {
  constructor(private readonly sql: SqlExecutor) {}

  async resolveActive(
    tenantId: string,
    namespaceId: string,
    routeKey: string,
  ): Promise<ActiveRouteBinding | null> {
    const result = await this.sql.query<Row>(
      `
      SELECT ${ACTIVE_BINDING_SELECT}
      FROM tgs_routes r
      JOIN tgs_group_pools p ON p.pool_id = r.pool_id
      JOIN tgs_topic_generations t
        ON t.route_id = r.route_id
       AND t.generation = r.active_generation
      JOIN tgs_groups g ON g.group_id = t.group_id
      WHERE r.tenant_id = $1
        AND r.namespace_id = $2
        AND r.route_key = $3
        AND r.state = 'ACTIVE'
        AND p.state = 'ACTIVE'
        AND g.state = 'ACTIVE'
        AND t.state IN ('ACTIVE','REOPENED')
        AND t.telegram_thread_id IS NOT NULL
      LIMIT 1
      `,
      [tenantId.trim(), namespaceId.trim(), routeKey.trim()],
    );
    return result.rows[0] ? bindingFromRow(result.rows[0]) : null;
  }

  async listActiveGroups(poolId: string): Promise<ActiveGroup[]> {
    const result = await this.sql.query<Row>(
      `
      SELECT group_id, pool_id, shard_key, provider_id, bot_slot_id, telegram_chat_id
      FROM tgs_groups
      WHERE pool_id = $1 AND state = 'ACTIVE'
      ORDER BY shard_key ASC, group_id ASC
      `,
      [poolId.trim()],
    );
    return result.rows.map(groupFromRow);
  }

  async reserveNextGeneration(input: {
    routeId: string;
    groupId: string;
    reservationKey: string;
    topicGenerationId?: string;
  }): Promise<TopicGenerationReservation> {
    const routeId = text(input.routeId, "ROUTE_ID_REQUIRED");
    const groupId = text(input.groupId, "GROUP_ID_REQUIRED");
    const reservationKey = text(input.reservationKey, "RESERVATION_KEY_REQUIRED");
    const topicGenerationId = input.topicGenerationId ?? randomUUID();

    const inserted = await this.sql.query<Row>(
      `
      WITH route_lock AS (
        SELECT route_id, pool_id, active_generation
        FROM tgs_routes
        WHERE route_id = $1 AND state = 'ACTIVE'
        FOR UPDATE
      ), eligible AS (
        SELECT rl.route_id, rl.active_generation
        FROM route_lock rl
        JOIN tgs_groups g
          ON g.group_id = $2
         AND g.pool_id = rl.pool_id
         AND g.state = 'ACTIVE'
      )
      INSERT INTO tgs_topic_generations (
        topic_generation_id,
        route_id,
        group_id,
        generation,
        reservation_key,
        state
      )
      SELECT $4, route_id, $2, active_generation + 1, $3, 'PROVISIONING'
      FROM eligible
      ON CONFLICT DO NOTHING
      RETURNING
        topic_generation_id,
        route_id,
        group_id,
        generation,
        reservation_key,
        state,
        telegram_thread_id
      `,
      [routeId, groupId, reservationKey, topicGenerationId],
    );
    if (inserted.rows[0]) return reservationFromRow(inserted.rows[0]);

    const existing = await this.sql.query<Row>(
      `
      SELECT
        topic_generation_id,
        route_id,
        group_id,
        generation,
        reservation_key,
        state,
        telegram_thread_id
      FROM tgs_topic_generations
      WHERE route_id = $1 AND reservation_key = $2
      LIMIT 1
      `,
      [routeId, reservationKey],
    );
    if (!existing.rows[0]) throw new RoutingRegistryConflictError("TOPIC_PROVISIONING_BUSY");
    const reservation = reservationFromRow(existing.rows[0]);
    if (reservation.groupId !== groupId) {
      throw new RoutingRegistryConflictError("TOPIC_RESERVATION_GROUP_MISMATCH");
    }
    return reservation;
  }

  async activateReservedGeneration(input: {
    routeId: string;
    reservationKey: string;
    messageThreadId: number;
  }): Promise<ActiveRouteBinding> {
    const routeId = text(input.routeId, "ROUTE_ID_REQUIRED");
    const reservationKey = text(input.reservationKey, "RESERVATION_KEY_REQUIRED");
    const threadId = positiveInt(input.messageThreadId, "MESSAGE_THREAD_ID_INVALID");

    const activated = await this.sql.query<Row>(
      `
      WITH candidate AS (
        SELECT
          r.route_id,
          r.active_generation AS previous_generation,
          t.topic_generation_id,
          t.generation
        FROM tgs_routes r
        JOIN tgs_topic_generations t ON t.route_id = r.route_id
        WHERE r.route_id = $1
          AND r.state = 'ACTIVE'
          AND t.reservation_key = $2
          AND t.state = 'PROVISIONING'
          AND r.active_generation = t.generation - 1
        FOR UPDATE OF r, t
      ), updated_topics AS (
        UPDATE tgs_topic_generations t
        SET
          telegram_thread_id = CASE
            WHEN t.topic_generation_id = c.topic_generation_id THEN $3
            ELSE t.telegram_thread_id
          END,
          state = CASE
            WHEN t.topic_generation_id = c.topic_generation_id THEN 'ACTIVE'
            ELSE 'SEALED'
          END,
          activated_at = CASE
            WHEN t.topic_generation_id = c.topic_generation_id THEN now()
            ELSE t.activated_at
          END,
          sealed_at = CASE
            WHEN t.topic_generation_id = c.topic_generation_id THEN t.sealed_at
            ELSE now()
          END,
          updated_at = now()
        FROM candidate c
        WHERE t.route_id = c.route_id
          AND (
            t.topic_generation_id = c.topic_generation_id
            OR (
              c.previous_generation > 0
              AND t.generation = c.previous_generation
              AND t.state IN ('ACTIVE','REOPENED')
            )
          )
        RETURNING t.topic_generation_id, t.route_id, t.group_id,
                  t.generation, t.state, t.telegram_thread_id
      ), route_update AS (
        UPDATE tgs_routes r
        SET active_generation = c.generation, updated_at = now()
        FROM candidate c
        WHERE r.route_id = c.route_id
        RETURNING r.route_id, r.pool_id, r.active_generation
      )
      SELECT ${ACTIVE_BINDING_SELECT}
      FROM route_update ru
      JOIN tgs_routes r ON r.route_id = ru.route_id
      JOIN tgs_group_pools p ON p.pool_id = r.pool_id
      JOIN tgs_topic_generations t
        ON t.route_id = r.route_id
       AND t.generation = r.active_generation
       AND t.state = 'ACTIVE'
      JOIN tgs_groups g ON g.group_id = t.group_id
      WHERE t.telegram_thread_id = $3
      LIMIT 1
      `,
      [routeId, reservationKey, threadId],
    );
    if (activated.rows[0]) return bindingFromRow(activated.rows[0]);

    const existing = await this.sql.query<Row>(
      `
      SELECT ${ACTIVE_BINDING_SELECT}
      FROM tgs_routes r
      JOIN tgs_group_pools p ON p.pool_id = r.pool_id
      JOIN tgs_topic_generations t
        ON t.route_id = r.route_id
       AND t.generation = r.active_generation
      JOIN tgs_groups g ON g.group_id = t.group_id
      WHERE r.route_id = $1
        AND t.reservation_key = $2
        AND t.state = 'ACTIVE'
        AND t.telegram_thread_id IS NOT NULL
      LIMIT 1
      `,
      [routeId, reservationKey],
    );
    if (!existing.rows[0]) {
      throw new RoutingRegistryConflictError("TOPIC_ACTIVATION_CONFLICT");
    }
    const binding = bindingFromRow(existing.rows[0]);
    if (binding.messageThreadId !== threadId) {
      throw new RoutingRegistryConflictError("TOPIC_THREAD_ID_MISMATCH");
    }
    return binding;
  }
}

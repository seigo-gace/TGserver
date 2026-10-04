import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresProviderBotRegistry } from "../providers/postgres-provider-registry";
import {
  PostgresRoutingRegistry,
  RoutingRegistryConflictError,
} from "./postgres-routing-registry";
import { PostgresTopicProvisioningJournal } from "./postgres-topic-provisioning-journal";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";

if (REQUIRE_INTEGRATION && !DATABASE_URL) {
  throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("TEST_SQL_NUMBER_INVALID");
    return String(value);
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`TEST_SQL_PARAM_UNSUPPORTED:${typeof value}`);
}

function bindSql(text: string, params: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (_match, rawIndex: string) => {
    const index = Number(rawIndex) - 1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= params.length) {
      throw new Error(`TEST_SQL_PARAM_MISSING:${rawIndex}`);
    }
    return sqlLiteral(params[index]);
  });
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      values.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quoted) throw new Error("TEST_PSQL_CSV_UNTERMINATED_QUOTE");
  values.push(current);
  return values;
}

function parseCsv(text: string): Array<Record<string, unknown>> {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines = normalized.split("\n").filter((line) => line.length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = parseCsvLine(line);
    if (fields.length !== headers.length) {
      throw new Error(`TEST_PSQL_CSV_COLUMN_MISMATCH:${line}`);
    }
    return Object.fromEntries(headers.map((header, index) => [
      header,
      fields[index] === "" ? null : fields[index],
    ]));
  });
}

async function psql(command: string): Promise<string> {
  if (!DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
  const result = await execFileAsync(
    "psql",
    ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-d", DATABASE_URL, "-c", command],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return String(result.stdout ?? "");
}

class PsqlExecutor implements SqlExecutor {
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const stdout = await psql(bindSql(text, params));
    const rows = parseCsv(stdout) as T[];
    return { rows, rowCount: rows.length };
  }
}

const IDS = {
  pool: "11111111-1111-4111-8111-111111111111",
  group: "22222222-2222-4222-8222-222222222222",
  route: "33333333-3333-4333-8333-333333333333",
  topic1: "44444444-4444-4444-8444-444444444444",
  topic2: "55555555-5555-4555-8555-555555555555",
  topic3: "66666666-6666-4666-8666-666666666666",
  attempt: "77777777-7777-4777-8777-777777777777",
};

async function resetDatabase(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_group_bot_slots CASCADE;
    DROP TABLE IF EXISTS tgs_bot_slots CASCADE;
    DROP TABLE IF EXISTS tgs_providers CASCADE;
    DROP TABLE IF EXISTS tgs_topic_provision_attempts CASCADE;
    DROP TABLE IF EXISTS tgs_topic_generations CASCADE;
    DROP TABLE IF EXISTS tgs_routes CASCADE;
    DROP TABLE IF EXISTS tgs_groups CASCADE;
    DROP TABLE IF EXISTS tgs_group_pools CASCADE;
  `);
  const migration3 = await readFile(resolve(process.cwd(), "migrations/0003_vnext_routing_registry.sql"), "utf8");
  const migration4 = await readFile(resolve(process.cwd(), "migrations/0004_vnext_topic_provision_attempts.sql"), "utf8");
  const migration5 = await readFile(resolve(process.cwd(), "migrations/0005_vnext_provider_bot_registry.sql"), "utf8");
  await psql(`${migration3}\n${migration4}\n${migration5}`);
}

async function seed(sql: SqlExecutor): Promise<void> {
  await sql.query(
    `INSERT INTO tgs_group_pools (pool_id, pool_key, storage_class, state) VALUES ($1,$2,$3,'ACTIVE')`,
    [IDS.pool, "event-hot", "EVENT"],
  );
  await sql.query(
    `
    INSERT INTO tgs_groups (
      group_id,pool_id,provider_id,bot_slot_id,telegram_chat_id,shard_key,state
    ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE')
    `,
    [IDS.group, IDS.pool, "hosted", "bot-a", "-100900", "shard-01"],
  );
  await sql.query(
    `
    INSERT INTO tgs_routes (
      route_id,tenant_id,namespace_id,route_key,pool_id,state,active_generation
    ) VALUES ($1,$2,$3,$4,$5,'ACTIVE',1)
    `,
    [IDS.route, "tenant-a", "logs", "route-x", IDS.pool],
  );
  await sql.query(
    `
    INSERT INTO tgs_topic_generations (
      topic_generation_id,route_id,group_id,generation,reservation_key,telegram_thread_id,state,activated_at
    ) VALUES ($1,$2,$3,1,$4,10,'ACTIVE',now())
    `,
    [IDS.topic1, IDS.route, IDS.group, "seed-g1"],
  );
}

const skip = !DATABASE_URL;

test("real PostgreSQL validates routing reservation, activation and idempotent retry", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seed(sql);
  const registry = new PostgresRoutingRegistry(sql);

  const initial = await registry.resolveActive("tenant-a", "logs", "route-x");
  assert.equal(initial?.generation, 1);
  assert.equal(initial?.messageThreadId, 10);

  const reserved = await registry.reserveNextGeneration({
    routeId: IDS.route,
    groupId: IDS.group,
    reservationKey: "rotate-2",
    topicGenerationId: IDS.topic2,
  });
  assert.equal(reserved.state, "PROVISIONING");
  assert.equal(reserved.generation, 2);

  const replay = await registry.reserveNextGeneration({
    routeId: IDS.route,
    groupId: IDS.group,
    reservationKey: "rotate-2",
  });
  assert.equal(replay.topicGenerationId, IDS.topic2);

  await assert.rejects(
    () => registry.reserveNextGeneration({
      routeId: IDS.route,
      groupId: IDS.group,
      reservationKey: "competing-2",
      topicGenerationId: IDS.topic3,
    }),
    (error: unknown) => error instanceof RoutingRegistryConflictError
      && error.code === "TOPIC_PROVISIONING_BUSY",
  );

  const activated = await registry.activateReservedGeneration({
    routeId: IDS.route,
    reservationKey: "rotate-2",
    messageThreadId: 77,
  });
  assert.equal(activated.generation, 2);
  assert.equal(activated.messageThreadId, 77);

  const states = await sql.query<Record<string, unknown>>(
    `
    SELECT
      r.active_generation,
      old_topic.state AS old_state,
      new_topic.state AS new_state,
      new_topic.telegram_thread_id
    FROM tgs_routes r
    JOIN tgs_topic_generations old_topic
      ON old_topic.route_id = r.route_id AND old_topic.generation = 1
    JOIN tgs_topic_generations new_topic
      ON new_topic.route_id = r.route_id AND new_topic.generation = 2
    WHERE r.route_id = $1
    `,
    [IDS.route],
  );
  assert.equal(Number(states.rows[0].active_generation), 2);
  assert.equal(states.rows[0].old_state, "SEALED");
  assert.equal(states.rows[0].new_state, "ACTIVE");
  assert.equal(Number(states.rows[0].telegram_thread_id), 77);

  const activationReplay = await registry.activateReservedGeneration({
    routeId: IDS.route,
    reservationKey: "rotate-2",
    messageThreadId: 77,
  });
  assert.equal(activationReplay.messageThreadId, 77);

  await assert.rejects(
    () => registry.activateReservedGeneration({
      routeId: IDS.route,
      reservationKey: "rotate-2",
      messageThreadId: 88,
    }),
    (error: unknown) => error instanceof RoutingRegistryConflictError
      && error.code === "TOPIC_THREAD_ID_MISMATCH",
  );
});

test("real PostgreSQL permits only one competing successor reservation", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seed(sql);
  const registryA = new PostgresRoutingRegistry(sql);
  const registryB = new PostgresRoutingRegistry(sql);

  const results = await Promise.allSettled([
    registryA.reserveNextGeneration({
      routeId: IDS.route,
      groupId: IDS.group,
      reservationKey: "race-a",
      topicGenerationId: IDS.topic2,
    }),
    registryB.reserveNextGeneration({
      routeId: IDS.route,
      groupId: IDS.group,
      reservationKey: "race-b",
      topicGenerationId: IDS.topic3,
    }),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.ok(rejected.reason instanceof RoutingRegistryConflictError);
  assert.equal(rejected.reason.code, "TOPIC_PROVISIONING_BUSY");

  const count = await sql.query<Record<string, unknown>>(
    `SELECT count(*) AS count FROM tgs_topic_generations WHERE route_id = $1 AND state = 'PROVISIONING'`,
    [IDS.route],
  );
  assert.equal(Number(count.rows[0].count), 1);
});

test("real PostgreSQL topic journal preserves safe retry and reconciliation evidence", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seed(sql);
  const registry = new PostgresRoutingRegistry(sql);
  const journal = new PostgresTopicProvisioningJournal(sql);

  const reservation = await registry.reserveNextGeneration({
    routeId: IDS.route,
    groupId: IDS.group,
    reservationKey: "rotate-2",
    topicGenerationId: IDS.topic2,
  });

  const start = await journal.begin({
    attemptId: IDS.attempt,
    topicGenerationId: reservation.topicGenerationId,
    routeId: reservation.routeId,
    groupId: reservation.groupId,
    reservationKey: reservation.reservationKey,
    topicName: "route-x-g2",
  });
  assert.equal(start.createAllowed, true);
  assert.equal(start.attempt.chatId, "-100900");

  const duplicateStart = await journal.begin({
    topicGenerationId: reservation.topicGenerationId,
    routeId: reservation.routeId,
    groupId: reservation.groupId,
    reservationKey: reservation.reservationKey,
    topicName: "route-x-g2",
  });
  assert.equal(duplicateStart.createAllowed, false);

  await journal.markNotCommitted(IDS.attempt, "TELEGRAM_HTTP_400");
  const retry = await journal.retryNotCommitted(IDS.attempt);
  assert.equal(retry.createAllowed, true);
  assert.equal(retry.attempt.attemptCount, 2);

  const created = await journal.recordCreated(IDS.attempt, 77);
  assert.equal(created.state, "CREATED");
  assert.equal(created.messageThreadId, 77);
  const candidates = await journal.listReconciliationCandidates(10);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].state, "CREATED");

  await registry.activateReservedGeneration({
    routeId: IDS.route,
    reservationKey: "rotate-2",
    messageThreadId: 77,
  });
  const done = await journal.markActivated(IDS.attempt);
  assert.equal(done.state, "ACTIVATED");
  assert.equal((await journal.listReconciliationCandidates(10)).length, 0);
});

test("real PostgreSQL provider/bot pool stores capability facts, secret refs, assignments and cooldown", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seed(sql);
  const registry = new PostgresProviderBotRegistry(sql);

  const provider = await registry.registerProvider({
    providerId: "hosted-a",
    mode: "HOSTED_BOT_API",
  });
  assert.equal(provider.state, "VERIFYING");

  const verified = await registry.recordProviderVerification({
    providerId: "hosted-a",
    expectedRevision: 0,
    capabilities: {
      schemaVersion: 1,
      supportsTopicManagement: true,
      supportsBatchDelete: true,
      supportsKnownLocatorLookup: false,
      maxUploadBytes: 10_000_000,
    },
    verifiedAt: "2026-10-02T10:00:00.000Z",
  });
  assert.equal(verified.capabilityRevision, 1);
  assert.equal((await registry.activateProvider("hosted-a")).state, "ACTIVE");

  for (const botSlotId of ["bot-a-vnext", "bot-b-vnext"]) {
    const slot = await registry.registerBotSlot({
      botSlotId,
      providerId: "hosted-a",
      credentialRef: `vault:tgs/vnext/${botSlotId}`,
    });
    assert.equal(slot.state, "VERIFYING");
    assert.equal((await registry.activateBotSlot(botSlotId)).state, "ACTIVE");
    await registry.assignBotSlotToGroup({ groupId: IDS.group, botSlotId });
  }

  let eligible = await registry.listEligibleBotSlotsForGroup(
    IDS.group,
    "2026-10-02T10:10:00.000Z",
  );
  assert.deepEqual(eligible.map((slot) => slot.botSlotId), ["bot-a-vnext", "bot-b-vnext"]);
  assert.equal(eligible[0].capabilities.supportsTopicManagement, true);
  assert.match(eligible[0].credentialRef, /^vault:/);

  await registry.recordBotCooldown({
    botSlotId: "bot-a-vnext",
    cooldownUntil: "2026-10-02T10:30:00.000Z",
    errorCode: "TELEGRAM_429",
  });
  eligible = await registry.listEligibleBotSlotsForGroup(
    IDS.group,
    "2026-10-02T10:20:00.000Z",
  );
  assert.deepEqual(eligible.map((slot) => slot.botSlotId), ["bot-b-vnext"]);

  await registry.clearBotCooldown({
    botSlotId: "bot-a-vnext",
    healthyAt: "2026-10-02T10:21:00.000Z",
  });
  eligible = await registry.listEligibleBotSlotsForGroup(
    IDS.group,
    "2026-10-02T10:22:00.000Z",
  );
  assert.deepEqual(eligible.map((slot) => slot.botSlotId), ["bot-a-vnext", "bot-b-vnext"]);
});

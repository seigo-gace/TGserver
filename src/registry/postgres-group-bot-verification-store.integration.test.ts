import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresGroupCatalog } from "./postgres-group-catalog";
import {
  GroupVerificationError,
  PostgresGroupBotVerificationStore,
  VerifiedGroupActivator,
} from "./postgres-group-bot-verification-store";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";
if (REQUIRE_INTEGRATION && !DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`TEST_SQL_PARAM_UNSUPPORTED:${typeof value}`);
}
function bind(text: string, params: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (_m, raw: string) => literal(params[Number(raw) - 1]));
}
function csvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { values.push(current); current = ""; }
    else current += char;
  }
  values.push(current);
  return values;
}
function parseCsv(text: string): Array<Record<string, unknown>> {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines = normalized.split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = csvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = csvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, fields[i] === "" ? null : fields[i]]));
  });
}
async function psql(command: string): Promise<string> {
  if (!DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
  const result = await execFileAsync("psql", [
    "-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-d", DATABASE_URL, "-c", command,
  ], { maxBuffer: 4 * 1024 * 1024 });
  return String(result.stdout ?? "");
}
class PsqlExecutor implements SqlExecutor {
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const rows = parseCsv(await psql(bind(text, params))) as T[];
    return { rows, rowCount: rows.length };
  }
}

async function reset(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_group_bot_verifications CASCADE;
    DROP TABLE IF EXISTS tgs_group_bot_slots CASCADE;
    DROP TABLE IF EXISTS tgs_bot_slots CASCADE;
    DROP TABLE IF EXISTS tgs_providers CASCADE;
    DROP TABLE IF EXISTS tgs_topic_generations CASCADE;
    DROP TABLE IF EXISTS tgs_routes CASCADE;
    DROP TABLE IF EXISTS tgs_groups CASCADE;
    DROP TABLE IF EXISTS tgs_group_pools CASCADE;
  `);
  const m3 = await readFile(resolve(process.cwd(), "migrations/0003_vnext_routing_registry.sql"), "utf8");
  const m5 = await readFile(resolve(process.cwd(), "migrations/0005_vnext_provider_bot_registry.sql"), "utf8");
  const m6 = await readFile(resolve(process.cwd(), "migrations/0006_vnext_group_catalog.sql"), "utf8");
  const m14 = await readFile(resolve(process.cwd(), "migrations/0014_vnext_group_bot_verifications.sql"), "utf8");
  await psql(`${m3}\n${m5}\n${m6}\n${m14}`);
  await psql(`
    INSERT INTO tgs_group_pools (pool_id, pool_key, storage_class, state)
    VALUES ('11111111-1111-4111-8111-111111111111', 'object-primary', 'OBJECT', 'ACTIVE');
    INSERT INTO tgs_providers (provider_id, mode, state, capability_revision, last_verified_at)
    VALUES ('hosted-vnext', 'HOSTED_BOT_API', 'ACTIVE', 1, now());
    INSERT INTO tgs_bot_slots (bot_slot_id, provider_id, credential_ref, state)
    VALUES
      ('TGS-VN-BOT-A', 'hosted-vnext', 'tg-vnext-bot-a', 'ACTIVE'),
      ('TGS-VN-BOT-B', 'hosted-vnext', 'tg-vnext-bot-b', 'ACTIVE');
    INSERT INTO tgs_groups (
      group_id, group_key, pool_id, provider_id, bot_slot_id, telegram_chat_id, shard_key, state
    ) VALUES (
      '22222222-2222-4222-8222-222222222222', 'TGS-VN-OBJECT-01',
      '11111111-1111-4111-8111-111111111111', 'hosted-vnext', 'TGS-VN-BOT-A',
      '-1003909135302', 'object-01', 'VERIFYING'
    );
  `);
}

test("real PostgreSQL requires both current Bot evidences before Group activation", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const sql = new PsqlExecutor();
  const evidence = new PostgresGroupBotVerificationStore(sql);
  const activator = new VerifiedGroupActivator(evidence, new PostgresGroupCatalog(sql));
  const now = new Date().toISOString();
  await evidence.record({
    groupKey: "TGS-VN-OBJECT-01",
    botSlotId: "TGS-VN-BOT-A",
    telegramChatId: "-1003909135302",
    forumEnabled: true,
    canManageTopics: true,
    canDeleteMessages: true,
    verifiedAt: now,
  });
  await assert.rejects(
    () => activator.activate({
      groupKey: "TGS-VN-OBJECT-01",
      requiredBotSlotIds: ["TGS-VN-BOT-A", "TGS-VN-BOT-B"],
      verifiedAfter: new Date(Date.now() - 60_000).toISOString(),
    }),
    (error: unknown) => error instanceof GroupVerificationError
      && error.code === "GROUP_BOT_VERIFICATION_REQUIRED:TGS-VN-BOT-B",
  );
  await evidence.record({
    groupKey: "TGS-VN-OBJECT-01",
    botSlotId: "TGS-VN-BOT-B",
    telegramChatId: "-1003909135302",
    forumEnabled: true,
    canManageTopics: true,
    canDeleteMessages: true,
    verifiedAt: now,
  });
  const activated = await activator.activate({
    groupKey: "TGS-VN-OBJECT-01",
    requiredBotSlotIds: ["TGS-VN-BOT-A", "TGS-VN-BOT-B"],
    verifiedAfter: new Date(Date.now() - 60_000).toISOString(),
  });
  assert.equal(activated.state, "ACTIVE");

  const rows = parseCsv(await psql(`
    SELECT state FROM tgs_groups WHERE group_key = 'TGS-VN-OBJECT-01'
  `));
  assert.deepEqual(rows, [{ state: "ACTIVE" }]);
});

test("real PostgreSQL rejects mismatched Telegram chat identity as verification evidence", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const store = new PostgresGroupBotVerificationStore(new PsqlExecutor());
  await assert.rejects(
    () => store.record({
      groupKey: "TGS-VN-OBJECT-01",
      botSlotId: "TGS-VN-BOT-A",
      telegramChatId: "-1000000000000",
      forumEnabled: true,
      canManageTopics: true,
      canDeleteMessages: true,
      verifiedAt: new Date().toISOString(),
    }),
    (error: unknown) => error instanceof GroupVerificationError
      && error.code === "GROUP_VERIFICATION_TARGET_INVALID",
  );
});

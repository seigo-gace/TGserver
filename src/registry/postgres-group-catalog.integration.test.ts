import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  GroupCatalogConflictError,
  PostgresGroupCatalog,
} from "./postgres-group-catalog";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";

if (REQUIRE_INTEGRATION && !DATABASE_URL) {
  throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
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
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        current += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      values.push(current);
      current = "";
    } else current += char;
  }
  values.push(current);
  return values;
}

function parseCsv(text: string): Array<Record<string, unknown>> {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines = normalized.split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = parseCsvLine(line);
    if (fields.length !== headers.length) throw new Error("TEST_PSQL_CSV_COLUMN_MISMATCH");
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
    const rows = parseCsv(await psql(bindSql(text, params))) as T[];
    return { rows, rowCount: rows.length };
  }
}

async function resetDatabase(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_topic_provision_attempts CASCADE;
    DROP TABLE IF EXISTS tgs_topic_generations CASCADE;
    DROP TABLE IF EXISTS tgs_routes CASCADE;
    DROP TABLE IF EXISTS tgs_groups CASCADE;
    DROP TABLE IF EXISTS tgs_group_pools CASCADE;
  `);
  const migration3 = await readFile(resolve(process.cwd(), "migrations/0003_vnext_routing_registry.sql"), "utf8");
  const migration6 = await readFile(resolve(process.cwd(), "migrations/0006_vnext_group_catalog.sql"), "utf8");
  await psql(`${migration3}\n${migration6}`);
}

const skip = !DATABASE_URL;

test("real PostgreSQL registers stable logical group keys and enforces unique Telegram chat identity", { skip }, async () => {
  await resetDatabase();
  const catalog = new PostgresGroupCatalog(new PsqlExecutor());

  await catalog.registerPool({
    poolId: "11111111-1111-4111-8111-111111111111",
    poolKey: "event-default",
    storageClass: "EVENT",
  });
  await catalog.activatePool("event-default");

  const group = await catalog.registerGroup({
    groupId: "22222222-2222-4222-8222-222222222222",
    groupKey: "TGS-VN-EVENT-01",
    poolKey: "event-default",
    providerId: "hosted-vnext",
    botSlotId: "TGS-VN-BOT-A",
    telegramChatId: "-1003921210114",
    shardKey: "event-01",
  });
  assert.equal(group.groupKey, "TGS-VN-EVENT-01");
  assert.equal(group.state, "VERIFYING");

  const active = await catalog.activateGroup("TGS-VN-EVENT-01");
  assert.equal(active.state, "ACTIVE");

  const replay = await catalog.registerGroup({
    groupKey: "TGS-VN-EVENT-01",
    poolKey: "event-default",
    providerId: "hosted-vnext",
    botSlotId: "TGS-VN-BOT-A",
    telegramChatId: "-1003921210114",
    shardKey: "event-01",
  });
  assert.equal(replay.groupId, group.groupId);

  await assert.rejects(
    () => catalog.registerGroup({
      groupKey: "TGS-VN-EVENT-02",
      poolKey: "event-default",
      providerId: "hosted-vnext",
      botSlotId: "TGS-VN-BOT-A",
      telegramChatId: "-1003921210114",
      shardKey: "event-02",
    }),
    (error: unknown) => error instanceof GroupCatalogConflictError
      && error.code === "TELEGRAM_CHAT_ID_ALREADY_REGISTERED",
  );
});

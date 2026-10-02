import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresLocatorBotSlotResolver } from "./postgres-locator-bot-slot-resolver";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const rows = this.responses.shift();
    if (!rows) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: rows as T[], rowCount: rows.length };
  }
}

const row = {
  bot_slot_id: "bot-a",
  provider_id: "hosted",
  credential_ref: "tg-vnext-bot-a",
  provider_mode: "HOSTED_BOT_API",
  capabilities: JSON.stringify({ schemaVersion: 1, maxUploadBytes: 100, maxDownloadBytes: 100 }),
  capability_revision: 2,
};

test("locator resolver accepts ACTIVE/DRAINING original Bot without requiring current Group assignment", async () => {
  const sql = new ScriptedSql([[row]]);
  const result = await new PostgresLocatorBotSlotResolver(sql).resolve({
    providerId: "hosted",
    botSlotId: "bot-a",
    now: "2026-10-03T00:00:00.000Z",
  });
  assert.equal(result?.botSlotId, "bot-a");
  assert.equal(result?.providerId, "hosted");
  assert.equal(result?.capabilityRevision, 2);
  assert.match(sql.calls[0].text, /b\.state IN \('ACTIVE','DRAINING'\)/);
  assert.match(sql.calls[0].text, /p\.state IN \('ACTIVE','DRAINING'\)/);
  assert.match(sql.calls[0].text, /cooldown_until/);
  assert.equal(sql.calls[0].text.includes("tgs_group_bot_slots"), false);
});

test("locator resolver returns null when exact historical Bot is unavailable", async () => {
  const sql = new ScriptedSql([[]]);
  const result = await new PostgresLocatorBotSlotResolver(sql).resolve({
    providerId: "hosted",
    botSlotId: "bot-retired",
    now: "2026-10-03T00:00:00.000Z",
  });
  assert.equal(result, null);
});

test("locator resolver validates lookup clock before SQL", async () => {
  const sql = new ScriptedSql([]);
  await assert.rejects(
    new PostgresLocatorBotSlotResolver(sql).resolve({
      providerId: "hosted",
      botSlotId: "bot-a",
      now: "invalid",
    }),
    /LOCATOR_BOT_LOOKUP_NOW_INVALID/,
  );
  assert.equal(sql.calls.length, 0);
});

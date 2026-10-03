import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  GroupVerificationError,
  PostgresGroupBotVerificationStore,
  VerifiedGroupActivator,
} from "./postgres-group-bot-verification-store";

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

const groupId = "11111111-1111-4111-8111-111111111111";
const verifiedAt = "2026-10-03T06:00:00.000Z";

function verificationRow(revision = 1): Record<string, unknown> {
  return {
    group_id: groupId,
    group_key: "TGS-VN-OBJECT-01",
    bot_slot_id: "TGS-VN-BOT-A",
    telegram_chat_id: "-1003909135302",
    forum_enabled: true,
    can_manage_topics: true,
    can_delete_messages: true,
    verified_at: verifiedAt,
    evidence_revision: revision,
  };
}

test("record persists current Bot×Group capability evidence without secret material", async () => {
  const sql = new ScriptedSql([[verificationRow()]]);
  const store = new PostgresGroupBotVerificationStore(sql);
  const record = await store.record({
    groupKey: "TGS-VN-OBJECT-01",
    botSlotId: "TGS-VN-BOT-A",
    telegramChatId: "-1003909135302",
    forumEnabled: true,
    canManageTopics: true,
    canDeleteMessages: true,
    verifiedAt,
  });
  assert.equal(record.groupId, groupId);
  assert.equal(record.evidenceRevision, 1);
  assert.equal(JSON.stringify(sql.calls[0].params).includes("TOKEN"), false);
});

test("activation evidence requires every caller-specified Bot to be current and fully capable", async () => {
  const sql = new ScriptedSql([[["ok"]] as unknown as Array<Record<string, unknown>>, []]);
  const store = new PostgresGroupBotVerificationStore(sql);
  await assert.rejects(
    () => store.assertActivationEvidence({
      groupKey: "TGS-VN-OBJECT-01",
      requiredBotSlotIds: ["TGS-VN-BOT-A", "TGS-VN-BOT-B"],
      verifiedAfter: "2026-10-03T05:00:00.000Z",
    }),
    (error: unknown) => error instanceof GroupVerificationError
      && error.code === "GROUP_BOT_VERIFICATION_REQUIRED:TGS-VN-BOT-B",
  );
  assert.equal(sql.calls.length, 2);
});

test("verified activator checks evidence before group activation", async () => {
  const calls: string[] = [];
  const activator = new VerifiedGroupActivator(
    {
      async assertActivationEvidence(input) {
        calls.push(`verify:${input.groupKey}:${input.requiredBotSlotIds.join(",")}`);
      },
    },
    {
      async activateGroup(groupKey) {
        calls.push(`activate:${groupKey}`);
        return {
          groupId,
          groupKey,
          poolId: "22222222-2222-4222-8222-222222222222",
          providerId: "hosted-vnext",
          botSlotId: "TGS-VN-BOT-A",
          telegramChatId: "-1003909135302",
          shardKey: "object-01",
          state: "ACTIVE" as const,
          createdAt: verifiedAt,
          updatedAt: verifiedAt,
        };
      },
    },
  );
  const group = await activator.activate({
    groupKey: "TGS-VN-OBJECT-01",
    requiredBotSlotIds: ["TGS-VN-BOT-A", "TGS-VN-BOT-B"],
    verifiedAfter: "2026-10-03T05:00:00.000Z",
  });
  assert.equal(group.state, "ACTIVE");
  assert.deepEqual(calls, [
    "verify:TGS-VN-OBJECT-01:TGS-VN-BOT-A,TGS-VN-BOT-B",
    "activate:TGS-VN-OBJECT-01",
  ]);
});

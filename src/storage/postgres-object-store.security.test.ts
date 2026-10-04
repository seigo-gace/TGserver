import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresVNextObjectStore, VNextObjectStoreConflictError } from "./postgres-object-store";
import { VNextObjectManifest } from "./vnext-object-manifest";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const rows = this.responses.shift();
    if (!rows) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: rows as T[], rowCount: rows.length };
  }
}

const objectId = "11111111-1111-4111-8111-111111111111";
const manifest: VNextObjectManifest = {
  schema: "tgs.object.manifest.v2",
  objectId,
  version: 1,
  logicalBytes: 1,
  sha256: "a".repeat(64),
  encryption: { profile: "none" },
  layout: "direct",
  chunks: [{
    index: 1,
    bytes: 1,
    sha256: "b".repeat(64),
    locator: { providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageId: 1 },
  }],
};

test("version replay lookup remains tenant and namespace scoped after staging conflict", async () => {
  const sql = new ScriptedSql([[], []]);
  const store = new PostgresVNextObjectStore(sql);
  await assert.rejects(
    () => store.stageVersion({ tenantId: "tenant-b", namespaceId: "objects", manifest }),
    (error: unknown) => error instanceof VNextObjectStoreConflictError
      && error.code === "OBJECT_VERSION_STAGE_TARGET_INVALID",
  );
  assert.match(sql.calls[1].text, /JOIN tgs_objects o ON o\.object_id = v\.object_id/);
  assert.match(sql.calls[1].text, /o\.tenant_id = \$3 AND o\.namespace_id = \$4/);
  assert.deepEqual(sql.calls[1].params, [objectId, 1, "tenant-b", "objects"]);
});

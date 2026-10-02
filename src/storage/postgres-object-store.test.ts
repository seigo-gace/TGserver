import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresVNextObjectStore } from "./postgres-object-store";
import { VNextObjectManifest } from "./vnext-object-manifest";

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

const objectId = "11111111-1111-4111-8111-111111111111";
const sha = "a".repeat(64);
const chunkSha = "b".repeat(64);

function manifest(): VNextObjectManifest {
  return {
    schema: "tgs.object.manifest.v2",
    objectId,
    version: 1,
    logicalBytes: 7,
    sha256: sha,
    encryption: { profile: "none" },
    layout: "direct",
    chunks: [{
      index: 1,
      bytes: 7,
      sha256: chunkSha,
      locator: {
        providerId: "hosted",
        botSlotId: "bot-a",
        chatId: "-1001",
        messageThreadId: 77,
        messageId: 901,
        fileId: "file-a",
      },
    }],
  };
}

test("object registration is scoped to active tenant and namespace", async () => {
  const sql = new ScriptedSql([[]]);
  const store = new PostgresVNextObjectStore(sql);
  await assert.rejects(
    () => store.registerObject({
      tenantId: "tenant-a",
      namespaceId: "objects",
      objectKey: "key-a",
      objectId,
    }),
    /OBJECT_REGISTER_TARGET_INVALID/,
  );
  assert.match(sql.calls[0].text, /n\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
});

test("stage version writes version and all physical chunk locators in one locked SQL statement", async () => {
  const sql = new ScriptedSql([[[
    { object_id: objectId, version: "1", inserted_chunk_count: "1" },
  ]].flat()]);
  const store = new PostgresVNextObjectStore(sql);
  const staged = await store.stageVersion({
    tenantId: "tenant-a",
    namespaceId: "objects",
    manifest: manifest(),
  });
  assert.equal(staged.objectId, objectId);
  assert.equal(staged.chunks.length, 1);
  assert.match(sql.calls[0].text, /FOR UPDATE OF o/);
  assert.match(sql.calls[0].text, /jsonb_to_recordset/);
  assert.match(sql.calls[0].text, /tgs_object_chunks/);
  const chunkPayload = String(sql.calls[0].params[10]);
  assert.match(chunkPayload, /"message_id":901/);
  assert.match(chunkPayload, /"chat_id":"-1001"/);
});

test("commit version verifies durable chunk count and byte sum before atomic visibility", async () => {
  const sql = new ScriptedSql([[[
    {
      object_id: objectId,
      tenant_id: "tenant-a",
      namespace_id: "objects",
      object_key: "key-a",
      state: "ACTIVE",
      current_version: "1",
    },
  ]].flat()]);
  const store = new PostgresVNextObjectStore(sql);
  const committed = await store.commitVersion({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
  });
  assert.equal(committed.state, "ACTIVE");
  assert.equal(committed.currentVersion, 1);
  assert.match(sql.calls[0].text, /FOR UPDATE OF o/);
  assert.match(sql.calls[0].text, /count\(c\.chunk_index\) = v\.chunk_count/);
  assert.match(sql.calls[0].text, /COALESCE\(sum\(c\.bytes\), 0\) = v\.logical_bytes/);
  assert.match(sql.calls[0].text, /SET state = 'ACTIVE', current_version = c\.version/);
});

test("current manifest is reconstructed from durable metadata and exact locator fields", async () => {
  const sql = new ScriptedSql([
    [{ current_version: "1" }],
    [{
      object_id: objectId,
      version: "1",
      logical_bytes: "7",
      sha256: sha,
      encryption_profile: "none",
      encryption_key_id: null,
      layout: "direct",
      chunk_count: "1",
      version_state: "COMMITTED",
      chunk_index: "1",
      chunk_bytes: "7",
      chunk_sha256: chunkSha,
      provider_id: "hosted",
      bot_slot_id: "bot-a",
      chat_id: "-1001",
      message_thread_id: "77",
      message_id: "901",
      telegram_file_id: "file-a",
      telegram_file_unique_id: null,
    }],
  ]);
  const store = new PostgresVNextObjectStore(sql);
  const current = await store.getCurrentManifest({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
  });
  assert.equal(current?.objectId, objectId);
  assert.equal(current?.chunks[0].locator.messageId, 901);
  assert.equal(current?.chunks[0].locator.fileId, "file-a");
});

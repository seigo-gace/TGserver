import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { buildStorageManifest, parseStorageManifest, STORAGE_CHUNK_BYTES } from "./chunk-manifest";
import { MAX_STORAGE_FILE_BYTES, RedisLike, UserStorageService, UserStorageTransport } from "./user-storage";
import { BotChunkFileTransport, type BotFileTransportDeps } from "../telegram/bot-file-transport";
import type { TelegramRateLimiter } from "../telegram/ratelimiter";

class FakeRedis implements RedisLike {
  values = new Map<string, string>();
  async get(key: string): Promise<string | null> { return this.values.get(key) ?? null; }
  async set(key: string, value: string, ...args: Array<string | number>): Promise<unknown> {
    const nx = args.includes("NX");
    if (nx && this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }
  async eval(_script: string, _numKeys: number, key: string, token: string): Promise<unknown> {
    if (this.values.get(key) === token) this.values.delete(key);
    return 1;
  }
}

class FakeTransport implements UserStorageTransport {
  sends = 0;
  active = 0;
  maxActive = 0;
  sendTopicIds: number[] = [];
  downloads: Array<[string, number, string, string]> = [];
  deletes: Array<[string, number, number, string]> = [];
  async sendFile(_chatId: string, topicId: number, _filePath: string, _fileName: string, _fileSize: number) {
    this.sends += 1;
    this.sendTopicIds.push(topicId);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    this.active -= 1;
    return { messageId: 1000 + this.sends, fileId: `telegram-file-${this.sends}` };
  }
  async downloadFile(chatId: string, topicId: number, fileId: string, outputPath: string): Promise<void> {
    this.downloads.push([chatId, topicId, fileId, outputPath]);
  }
  async deleteFile(chatId: string, topicId: number, messageId: number, fileId: string): Promise<void> {
    this.deletes.push([chatId, topicId, messageId, fileId]);
  }
}

function passthroughRateLimiter(): TelegramRateLimiter {
  return { wrap: async <T>(fn: () => Promise<T>) => fn() } as unknown as TelegramRateLimiter;
}

async function documentBuffer(document: string | Buffer | Readable): Promise<Buffer> {
  if (Buffer.isBuffer(document)) return Buffer.from(document);
  if (typeof document === "string") return Buffer.from(document);
  const chunks: Buffer[] = [];
  for await (const value of document as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

test("one user receives one stable topic even under concurrent allocation", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  let created = 0;
  const service = new UserStorageService(redis, "-1001", async () => {
    created += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return 700;
  }, transport, 500);
  const [a, b] = await Promise.all([service.ensureUserTopic("user-1"), service.ensureUserTopic("user-1")]);
  assert.equal(a, 700);
  assert.equal(b, 700);
  assert.equal(created, 1);
});

test("different users are assigned separate topics", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  let next = 800;
  const service = new UserStorageService(redis, "-1001", async () => next++, transport);
  assert.notEqual(await service.ensureUserTopic("user-a"), await service.ensureUserTopic("user-b"));
});

test("multiple storeFile calls for the same user use the same topicId", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 950, transport);
  const first = await service.storeFile({ userId: "same-user", filePath: "/tmp/a", fileName: "a", fileSize: 1 });
  await service.storeFile({ userId: "same-user", filePath: "/tmp/b", fileName: "b", fileSize: 1 });
  assert.equal(transport.sendTopicIds.length, 2);
  assert.equal(transport.sendTopicIds[0], transport.sendTopicIds[1]);
  assert.equal(transport.sendTopicIds[0], 950);
  assert.equal(first.fileId, "telegram-file-1");
});

test("storeFile for different users sends to different topicIds", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const topics = new Map<string, number>();
  let seq = 960;
  const service = new UserStorageService(redis, "-1001", async (_chatId, topicName) => {
    if (!topics.has(topicName)) topics.set(topicName, seq++);
    return topics.get(topicName)!;
  }, transport);
  await service.storeFile({ userId: "user-x", filePath: "/tmp/x", fileName: "x", fileSize: 1 });
  await service.storeFile({ userId: "user-y", filePath: "/tmp/y", fileName: "y", fileSize: 1 });
  assert.equal(transport.sendTopicIds.length, 2);
  assert.notEqual(transport.sendTopicIds[0], transport.sendTopicIds[1]);
});

test("private mode and files over 1 GiB are rejected before Telegram", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 900, transport);
  assert.equal(MAX_STORAGE_FILE_BYTES, 1024 * 1024 * 1024);
  await assert.rejects(() => service.storeFile({
    userId: "u", filePath: "/tmp/x", fileName: "x", fileSize: 1, privateMode: true,
  }), /PRIVATE_MODE_STORAGE_FORBIDDEN/);
  await assert.rejects(() => service.storeFile({
    userId: "u", filePath: "/tmp/x", fileName: "x", fileSize: MAX_STORAGE_FILE_BYTES + 1,
  }), /FILE_TOO_LARGE/);
  assert.equal(transport.sends, 0);
});

test("same-user transfers are serialized by the queue", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 901, transport);
  await Promise.all([
    service.storeFile({ userId: "u", filePath: "/tmp/a", fileName: "a", fileSize: 1 }),
    service.storeFile({ userId: "u", filePath: "/tmp/b", fileName: "b", fileSize: 1 }),
  ]);
  assert.equal(transport.maxActive, 1);
});

test("download and delete require the user topic mapping and Telegram manifest file id", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 902, transport);
  const topic = await service.ensureUserTopic("owner");
  await service.downloadFile({ userId: "owner", topicId: topic, fileId: "manifest-file", outputPath: "/tmp/out" });
  await service.deleteFile({ userId: "owner", topicId: topic, messageId: 33, fileId: "manifest-file" });
  assert.deepEqual(transport.downloads[0], ["-1001", topic, "manifest-file", "/tmp/out"]);
  assert.deepEqual(transport.deletes[0], ["-1001", topic, 33, "manifest-file"]);
  await assert.rejects(() => service.downloadFile({
    userId: "other", topicId: topic, fileId: "manifest-file", outputPath: "/tmp/out",
  }), /USER_TOPIC_OWNERSHIP_MISMATCH/);
  await assert.rejects(() => service.deleteFile({
    userId: "other", topicId: topic, messageId: 33, fileId: "manifest-file",
  }), /USER_TOPIC_OWNERSHIP_MISMATCH/);
  await assert.rejects(() => service.downloadFile({
    userId: "owner", topicId: topic, fileId: "", outputPath: "/tmp/out",
  }), /TELEGRAM_FILE_ID_REQUIRED/);
  assert.equal(transport.deletes.length, 1);
});

test("chunk manifest preserves topic, order and exact file size", () => {
  const chunks = [
    { index: 1, message_id: 10, file_id: "f1", bytes: STORAGE_CHUNK_BYTES },
    { index: 2, message_id: 11, file_id: "f2", bytes: 7 },
  ];
  const manifest = buildStorageManifest(55, STORAGE_CHUNK_BYTES + 7, chunks);
  assert.equal(manifest.topic_id, 55);
  assert.deepEqual(parseStorageManifest(JSON.stringify(manifest)), manifest);
  assert.throws(() => parseStorageManifest(JSON.stringify({ ...manifest, file_size: manifest.file_size + 1 })), /STORAGE_MANIFEST_INVALID/);
  assert.throws(() => parseStorageManifest(JSON.stringify({ ...manifest, topic_id: 0 })), /STORAGE_MANIFEST_INVALID/);
});

test("Bot chunk transport splits, binds topic, reassembles, rejects cross-topic refs and deletes exact messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tgs-bot-chunk-test-"));
  try {
    const inputPath = join(dir, "input.bin");
    const outputPath = join(dir, "output.bin");
    const wrongOutputPath = join(dir, "wrong-output.bin");
    const payload = Buffer.concat([Buffer.alloc(STORAGE_CHUNK_BYTES, 0x41), Buffer.alloc(7, 0x42)]);
    await writeFile(inputPath, payload);

    let nextMessageId = 100;
    const files = new Map<string, Buffer>();
    const sent: Array<{ messageId: number; fileId: string; fileName: string; bytes: number }> = [];
    const deleted: number[] = [];
    const deps: BotFileTransportDeps = {
      async sendDocument(_chatId, _topicId, document, fileName) {
        const body = await documentBuffer(document);
        const messageId = nextMessageId++;
        const fileId = `file-${messageId}`;
        files.set(fileId, body);
        sent.push({ messageId, fileId, fileName, bytes: body.length });
        return { messageId, fileId };
      },
      getFileStream(fileId) {
        const body = files.get(fileId);
        if (!body) throw new Error("FAKE_FILE_NOT_FOUND");
        return Readable.from([body]);
      },
      async deleteMessage(_chatId, messageId) {
        if (!deleted.includes(messageId)) deleted.push(messageId);
      },
    };

    const transport = new BotChunkFileTransport(passthroughRateLimiter(), deps);
    const stored = await transport.sendFile("-1001", 55, inputPath, "payload.bin", payload.length);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent.slice(0, 2).map((x) => x.bytes), [STORAGE_CHUNK_BYTES, 7]);
    assert.equal(sent[2]!.fileName, "astera-storage-manifest.json");

    const manifest = parseStorageManifest(files.get(stored.fileId)!.toString("utf8"));
    assert.equal(manifest.topic_id, 55);
    assert.deepEqual(manifest.chunks.map((x) => x.bytes), [STORAGE_CHUNK_BYTES, 7]);

    await assert.rejects(
      () => transport.downloadFile("-1001", 56, stored.fileId, wrongOutputPath),
      /STORAGE_MANIFEST_TOPIC_MISMATCH/,
    );
    await assert.rejects(
      () => transport.deleteFile("-1001", 56, stored.messageId, stored.fileId),
      /STORAGE_MANIFEST_TOPIC_MISMATCH/,
    );
    assert.deepEqual(deleted, []);

    await transport.downloadFile("-1001", 55, stored.fileId, outputPath);
    assert.deepEqual(await readFile(outputPath), payload);

    await transport.deleteFile("-1001", 55, stored.messageId, stored.fileId);
    assert.deepEqual(deleted, [100, 101, 102]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Bot chunk transport rolls back uploaded chunks when manifest send fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tgs-bot-chunk-rollback-"));
  try {
    const inputPath = join(dir, "input.bin");
    const payload = Buffer.alloc(STORAGE_CHUNK_BYTES + 3, 0x33);
    await writeFile(inputPath, payload);
    let nextMessageId = 200;
    let sends = 0;
    const deleted: number[] = [];
    const deps: BotFileTransportDeps = {
      async sendDocument(_chatId, _topicId, document, fileName) {
        sends += 1;
        if (fileName === "astera-storage-manifest.json") throw new Error("FAKE_MANIFEST_SEND_FAILED");
        await documentBuffer(document);
        const messageId = nextMessageId++;
        return { messageId, fileId: `file-${messageId}` };
      },
      getFileStream() { throw new Error("UNUSED"); },
      async deleteMessage(_chatId, messageId) { deleted.push(messageId); },
    };
    const transport = new BotChunkFileTransport(passthroughRateLimiter(), deps);
    await assert.rejects(
      () => transport.sendFile("-1001", 55, inputPath, "payload.bin", payload.length),
      /FAKE_MANIFEST_SEND_FAILED/,
    );
    assert.equal(sends, 3);
    assert.deepEqual(deleted, [201, 200]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

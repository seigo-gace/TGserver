import test from "node:test";
import assert from "node:assert/strict";
import { MAX_STORAGE_FILE_BYTES, RedisLike, UserStorageService, UserStorageTransport } from "./user-storage";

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
  downloads: Array<[string, number, string]> = [];
  deletes: Array<[string, number]> = [];
  async sendFile(_chatId: string, _topicId: number, _filePath: string, _fileName: string, _fileSize: number): Promise<number> {
    this.sends += 1;
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    this.active -= 1;
    return 1000 + this.sends;
  }
  async downloadFile(chatId: string, messageId: number, outputPath: string): Promise<void> {
    this.downloads.push([chatId, messageId, outputPath]);
  }
  async deleteFile(chatId: string, messageId: number): Promise<void> {
    this.deletes.push([chatId, messageId]);
  }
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

test("private mode and files over 4 GiB are rejected before Telegram", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 900, transport);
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

test("download and delete require the user topic mapping", async () => {
  const redis = new FakeRedis();
  const transport = new FakeTransport();
  const service = new UserStorageService(redis, "-1001", async () => 902, transport);
  const topic = await service.ensureUserTopic("owner");
  await service.downloadFile({ userId: "owner", topicId: topic, messageId: 33, outputPath: "/tmp/out" });
  await service.deleteFile({ userId: "owner", topicId: topic, messageId: 33 });
  assert.equal(transport.downloads.length, 1);
  assert.equal(transport.deletes.length, 1);
  await assert.rejects(() => service.downloadFile({
    userId: "other", topicId: topic, messageId: 33, outputPath: "/tmp/out",
  }), /USER_TOPIC_OWNERSHIP_MISMATCH/);
});

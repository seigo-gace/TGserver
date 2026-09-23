import { createHash, randomUUID } from "crypto";

export const MAX_STORAGE_FILE_BYTES = 1 * 1024 * 1024 * 1024;

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
}

export type StoredFileReference = {
  messageId: number;
  fileId: string;
};

export interface UserStorageTransport {
  sendFile(chatId: string, topicId: number, filePath: string, fileName: string, fileSize: number): Promise<StoredFileReference>;
  downloadFile(chatId: string, topicId: number, fileId: string, outputPath: string): Promise<void>;
  deleteFile(chatId: string, topicId: number, messageId: number, fileId: string): Promise<void>;
}

export type TopicCreator = (chatId: string, topicName: string) => Promise<number>;

function userKey(userId: string): string {
  return createHash("sha256").update(userId).digest("hex");
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

function requiredFileId(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error("TELEGRAM_FILE_ID_REQUIRED");
  return normalized;
}

/** User storage: exactly one Telegram forum topic per user; shared topics are forbidden. */
export class UserStorageService {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly redis: RedisLike,
    private readonly storageChatId: string,
    private readonly createTopic: TopicCreator,
    private readonly transport: UserStorageTransport,
    private readonly topicWaitMs = 10_000,
  ) {
    if (!storageChatId) throw new Error("USER_STORAGE_CHAT_NOT_CONFIGURED");
  }

  private mappingKey(userId: string): string {
    return `tgs:astera-storage:user-topic:${userKey(userId)}`;
  }

  private lockKey(userId: string): string {
    return `${this.mappingKey(userId)}:lock`;
  }

  async ensureUserTopic(userId: string): Promise<number> {
    if (!userId.trim()) throw new Error("USER_ID_REQUIRED");
    const key = this.mappingKey(userId);
    const current = await this.redis.get(key);
    if (current) return positiveInt(current, "USER_TOPIC_MAPPING_INVALID");

    const lockKey = this.lockKey(userId);
    const token = randomUUID();
    const acquired = await this.redis.set(lockKey, token, "PX", 15_000, "NX");
    if (acquired) {
      try {
        const afterLock = await this.redis.get(key);
        if (afterLock) return positiveInt(afterLock, "USER_TOPIC_MAPPING_INVALID");
        const topicName = `U-${userKey(userId).slice(0, 16)}`;
        const topicId = await this.createTopic(this.storageChatId, topicName);
        positiveInt(topicId, "USER_TOPIC_CREATE_INVALID");
        await this.redis.set(key, String(topicId));
        return topicId;
      } finally {
        await this.redis.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
          1,
          lockKey,
          token,
        ).catch(() => undefined);
      }
    }

    const deadline = Date.now() + this.topicWaitMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const value = await this.redis.get(key);
      if (value) return positiveInt(value, "USER_TOPIC_MAPPING_INVALID");
    }
    throw new Error("USER_TOPIC_ASSIGNMENT_TIMEOUT");
  }

  async assertUserTopic(userId: string, topicId: number): Promise<void> {
    const expected = await this.redis.get(this.mappingKey(userId));
    if (!expected || positiveInt(expected, "USER_TOPIC_MAPPING_INVALID") !== topicId) {
      throw new Error("USER_TOPIC_OWNERSHIP_MISMATCH");
    }
  }

  private async runQueued<T>(userId: string, task: () => Promise<T>): Promise<{ waited: boolean; value: T }> {
    const previous = this.queues.get(userId);
    const waited = Boolean(previous);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const chain = (previous ?? Promise.resolve()).catch(() => undefined).then(() => gate);
    this.queues.set(userId, chain);
    if (previous) await previous.catch(() => undefined);
    try {
      return { waited, value: await task() };
    } finally {
      release();
      if (this.queues.get(userId) === chain) this.queues.delete(userId);
    }
  }

  async storeFile(input: {
    userId: string;
    filePath: string;
    fileName: string;
    fileSize: number;
    privateMode?: boolean;
  }): Promise<{ topicId: number; messageId: number; fileId: string; waited: boolean }> {
    if (input.privateMode) throw new Error("PRIVATE_MODE_STORAGE_FORBIDDEN");
    if (!input.fileName.trim()) throw new Error("FILE_NAME_REQUIRED");
    if (!Number.isSafeInteger(input.fileSize) || input.fileSize < 0) throw new Error("FILE_SIZE_INVALID");
    if (input.fileSize > MAX_STORAGE_FILE_BYTES) throw new Error("FILE_TOO_LARGE");
    const queued = await this.runQueued(input.userId, async () => {
      const topicId = await this.ensureUserTopic(input.userId);
      const stored = await this.transport.sendFile(
        this.storageChatId,
        topicId,
        input.filePath,
        input.fileName,
        input.fileSize,
      );
      return { topicId, messageId: positiveInt(stored.messageId, "MESSAGE_ID_INVALID"), fileId: requiredFileId(stored.fileId) };
    });
    return { ...queued.value, waited: queued.waited };
  }

  async downloadFile(input: {
    userId: string;
    topicId: number;
    fileId: string;
    outputPath: string;
  }): Promise<void> {
    await this.assertUserTopic(input.userId, input.topicId);
    await this.transport.downloadFile(
      this.storageChatId,
      positiveInt(input.topicId, "USER_TOPIC_MAPPING_INVALID"),
      requiredFileId(input.fileId),
      input.outputPath,
    );
  }

  async deleteFile(input: { userId: string; topicId: number; messageId: number; fileId: string }): Promise<void> {
    await this.assertUserTopic(input.userId, input.topicId);
    await this.transport.deleteFile(
      this.storageChatId,
      positiveInt(input.topicId, "USER_TOPIC_MAPPING_INVALID"),
      positiveInt(input.messageId, "MESSAGE_ID_INVALID"),
      requiredFileId(input.fileId),
    );
  }
}

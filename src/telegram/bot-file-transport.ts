import { createHash } from "crypto";
import { createReadStream, createWriteStream } from "fs";
import { once } from "events";
import type { Readable } from "stream";
import type { TelegramRateLimiter } from "./ratelimiter";
import {
  buildStorageManifest,
  parseStorageManifest,
  STORAGE_CHUNK_BYTES,
  type StorageChunkRef,
} from "../storage/chunk-manifest";
import type { StoredFileReference, UserStorageTransport } from "../storage/user-storage";

export type BotStorageDocument = {
  messageId: number;
  fileId: string;
};

export type BotFileTransportDeps = {
  sendDocument(
    chatId: string,
    topicId: number,
    document: string | Buffer | Readable,
    fileName: string,
  ): Promise<BotStorageDocument>;
  getFileStream(fileId: string): NodeJS.ReadableStream | Promise<NodeJS.ReadableStream>;
  /** Must be idempotent for an already-deleted Telegram message. */
  deleteMessage(chatId: string, messageId: number): Promise<void>;
};

export interface DeletionStateStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
}

class InMemoryDeletionStateStore implements DeletionStateStore {
  private readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> { return this.values.get(key) ?? null; }
  async set(key: string, value: string): Promise<unknown> {
    this.values.set(key, value);
    return "OK";
  }
}

type CachedDeletionState = {
  version: 1;
  topic_id: number;
  manifest_message_id: number;
  chunks: StorageChunkRef[];
  completed: boolean;
};

const COMPLETED_DELETE_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;

async function streamToUtf8(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const value of stream as AsyncIterable<Buffer | string>) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error("STORAGE_MANIFEST_TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function writeChunk(output: ReturnType<typeof createWriteStream>, stream: NodeJS.ReadableStream): Promise<number> {
  let bytes = 0;
  for await (const value of stream as AsyncIterable<Buffer | string>) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    bytes += chunk.length;
    if (!output.write(chunk)) await once(output, "drain");
  }
  return bytes;
}

function deletionStateKey(fileId: string): string {
  return `tgs:astera-storage:delete:${createHash("sha256").update(fileId).digest("hex")}`;
}

function parseCachedDeletionState(raw: string): CachedDeletionState {
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    throw new Error("STORAGE_DELETE_STATE_INVALID");
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("STORAGE_DELETE_STATE_INVALID");
  }
  const state = candidate as Partial<CachedDeletionState>;
  if (
    state.version !== 1 ||
    !Number.isSafeInteger(state.topic_id) || Number(state.topic_id) <= 0 ||
    !Number.isSafeInteger(state.manifest_message_id) || Number(state.manifest_message_id) <= 0 ||
    !Array.isArray(state.chunks) ||
    typeof state.completed !== "boolean"
  ) {
    throw new Error("STORAGE_DELETE_STATE_INVALID");
  }
  for (const chunk of state.chunks) {
    if (
      !chunk ||
      !Number.isSafeInteger(chunk.index) || chunk.index <= 0 ||
      !Number.isSafeInteger(chunk.message_id) || chunk.message_id <= 0 ||
      typeof chunk.file_id !== "string" || !chunk.file_id.trim() ||
      !Number.isSafeInteger(chunk.bytes) || chunk.bytes < 0
    ) {
      throw new Error("STORAGE_DELETE_STATE_INVALID");
    }
  }
  return state as CachedDeletionState;
}

export class BotChunkFileTransport implements UserStorageTransport {
  constructor(
    private readonly rl: TelegramRateLimiter,
    private readonly telegram: BotFileTransportDeps,
    private readonly deletionStateStore: DeletionStateStore = new InMemoryDeletionStateStore(),
  ) {}

  private async readManifest(fileId: string, expectedTopicId: number) {
    const stream = await this.rl.wrap(async () => this.telegram.getFileStream(fileId));
    const manifest = parseStorageManifest(await streamToUtf8(stream));
    if (manifest.topic_id !== expectedTopicId) throw new Error("STORAGE_MANIFEST_TOPIC_MISMATCH");
    return manifest;
  }

  private async deletionState(
    fileId: string,
    expectedTopicId: number,
    manifestMessageId: number,
  ): Promise<{ key: string; state: CachedDeletionState }> {
    const key = deletionStateKey(fileId);
    const cached = await this.deletionStateStore.get(key);
    if (cached) {
      const state = parseCachedDeletionState(cached);
      if (state.topic_id !== expectedTopicId || state.manifest_message_id !== manifestMessageId) {
        throw new Error("STORAGE_DELETE_STATE_MISMATCH");
      }
      return { key, state };
    }

    const manifest = await this.readManifest(fileId, expectedTopicId);
    const state: CachedDeletionState = {
      version: 1,
      topic_id: expectedTopicId,
      manifest_message_id: manifestMessageId,
      chunks: manifest.chunks,
      completed: false,
    };
    // Persist the exact Telegram refs before the first destructive operation. Pending
    // state intentionally has no TTL so a restart or long outage can always resume.
    await this.deletionStateStore.set(key, JSON.stringify(state));
    return { key, state };
  }

  async sendFile(
    chatId: string,
    topicId: number,
    filePath: string,
    fileName: string,
    fileSize: number,
  ): Promise<StoredFileReference> {
    const chunks: StorageChunkRef[] = [];
    const uploadedMessageIds: number[] = [];
    try {
      for (let start = 0, index = 1; start < fileSize; start += STORAGE_CHUNK_BYTES, index += 1) {
        const bytes = Math.min(STORAGE_CHUNK_BYTES, fileSize - start);
        const end = start + bytes - 1;
        const source = createReadStream(filePath, { start, end });
        const partName = `${fileName.slice(0, 180)}.part-${String(index).padStart(3, "0")}`;
        const sent = await this.rl.wrap(() => this.telegram.sendDocument(chatId, topicId, source, partName));
        uploadedMessageIds.push(sent.messageId);
        chunks.push({ index, message_id: sent.messageId, file_id: sent.fileId, bytes });
      }

      const manifest = buildStorageManifest(topicId, fileSize, chunks);
      const manifestBody = Buffer.from(JSON.stringify(manifest), "utf8");
      const sentManifest = await this.rl.wrap(() =>
        this.telegram.sendDocument(chatId, topicId, manifestBody, "astera-storage-manifest.json"));
      return { messageId: sentManifest.messageId, fileId: sentManifest.fileId };
    } catch (error) {
      for (const messageId of uploadedMessageIds.reverse()) {
        await this.rl.wrap(() => this.telegram.deleteMessage(chatId, messageId)).catch(() => undefined);
      }
      throw error;
    }
  }

  async downloadFile(chatId: string, topicId: number, fileId: string, outputPath: string): Promise<void> {
    void chatId;
    const manifest = await this.readManifest(fileId, topicId);
    const output = createWriteStream(outputPath, { flags: "wx" });
    let total = 0;
    try {
      for (const chunk of manifest.chunks) {
        const stream = await this.rl.wrap(async () => this.telegram.getFileStream(chunk.file_id));
        const received = await writeChunk(output, stream);
        if (received !== chunk.bytes) throw new Error("STORAGE_CHUNK_SIZE_MISMATCH");
        total += received;
      }
      if (total !== manifest.file_size) throw new Error("STORAGE_FILE_SIZE_MISMATCH");
      output.end();
      await once(output, "close");
    } catch (error) {
      output.destroy();
      throw error;
    }
  }

  async deleteFile(chatId: string, topicId: number, messageId: number, fileId: string): Promise<void> {
    const { key, state } = await this.deletionState(fileId, topicId, messageId);
    if (state.completed) return;

    // Message deletion is idempotent. The cached refs make the whole operation
    // restart-safe even after the manifest message itself has already disappeared.
    for (const chunk of state.chunks) {
      await this.rl.wrap(() => this.telegram.deleteMessage(chatId, chunk.message_id));
    }
    await this.rl.wrap(() => this.telegram.deleteMessage(chatId, messageId));

    await this.deletionStateStore.set(
      key,
      JSON.stringify({ ...state, completed: true } satisfies CachedDeletionState),
      "EX",
      COMPLETED_DELETE_CACHE_TTL_SECONDS,
    );
  }
}

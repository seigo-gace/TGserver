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

export class BotChunkFileTransport implements UserStorageTransport {
  constructor(
    private readonly rl: TelegramRateLimiter,
    private readonly telegram: BotFileTransportDeps,
  ) {}

  private async readManifest(fileId: string, expectedTopicId: number) {
    const stream = await this.rl.wrap(async () => this.telegram.getFileStream(fileId));
    const manifest = parseStorageManifest(await streamToUtf8(stream));
    if (manifest.topic_id !== expectedTopicId) throw new Error("STORAGE_MANIFEST_TOPIC_MISMATCH");
    return manifest;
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
    const manifest = await this.readManifest(fileId, topicId);
    for (const chunk of manifest.chunks) {
      await this.rl.wrap(() => this.telegram.deleteMessage(chatId, chunk.message_id));
    }
    await this.rl.wrap(() => this.telegram.deleteMessage(chatId, messageId));
  }
}

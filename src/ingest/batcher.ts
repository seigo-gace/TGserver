import { LogEntry, RoutingDestination } from "../types";
import { TelegramRateLimiter } from "../telegram/ratelimiter";
import { sendToTopic } from "../telegram/client";
import { config } from "../config";

interface PendingEntry {
  entry: LogEntry;
  resolve: (messageIds: number[]) => void;
  reject: (error: unknown) => void;
}

interface Buffer {
  entries: PendingEntry[];
  chars: number;
  oldestTs: number;
  dest: RoutingDestination;
}

export function extractTelegramText(message: string): string {
  let payload = message;
  const firstNewline = payload.indexOf("\n");
  const firstLine = firstNewline >= 0 ? payload.slice(0, firstNewline) : payload;
  if (/^\x1e?TGS\|/.test(firstLine)) {
    payload = firstNewline >= 0 ? payload.slice(firstNewline + 1) : "";
  }

  const trimmed = payload.trim();
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as unknown;
      if (
        typeof parsed === "object"
        && parsed !== null
        && typeof (parsed as Record<string, unknown>).text === "string"
      ) {
        return (parsed as Record<string, string>).text;
      }
    } catch {
      // Non-JSON log messages are sent as their original body.
    }
  }
  return payload;
}

function telegramLine(entry: LogEntry): string {
  return extractTelegramText(entry.message);
}

export class LogBatcher {
  private buffers = new Map<string, Buffer>();
  private flushChains = new Map<string, Promise<void>>();
  // Telegram flush成功時に呼ばれる。messageIdsはこのbatchを保存したraw Telegram message群。
  onFlushed: (entries: LogEntry[], messageIds: number[]) => void | Promise<void> = () => {};

  constructor(
    private rl: TelegramRateLimiter,
    private maxWaitMs = config.tgs.maxWaitMs,
    private sender = sendToTopic,
  ) {
    const timer = setInterval(() => this.tick(), 1000);
    timer.unref();
  }

  add(entry: LogEntry, dest: RoutingDestination): Promise<void> {
    return this.addWithReceipt(entry, dest).then(() => undefined);
  }

  addWithReceipt(entry: LogEntry, dest: RoutingDestination): Promise<number[]> {
    return new Promise<number[]>((resolve, reject) => {
      const key = `${dest.chatId}:${dest.topicId}`;
      let buf = this.buffers.get(key);
      if (!buf) {
        buf = { entries: [], chars: 0, oldestTs: Date.now(), dest };
        this.buffers.set(key, buf);
      }

      const rendered = telegramLine(entry);
      const separatorChars = buf.entries.length > 0 ? 1 : 0;
      if (
        buf.chars + separatorChars + rendered.length > config.message.maxLength
        && buf.entries.length > 0
      ) {
        this.scheduleFlush(key);
        buf = { entries: [], chars: 0, oldestTs: Date.now(), dest };
        this.buffers.set(key, buf);
      }

      const nextSeparatorChars = buf.entries.length > 0 ? 1 : 0;
      buf.entries.push({ entry, resolve, reject });
      buf.chars += nextSeparatorChars + rendered.length;
      if (buf.chars >= config.message.maxLength) this.scheduleFlush(key);
    });
  }

  private tick(): void {
    const now = Date.now();
    for (const [key, buf] of this.buffers) {
      if (buf.entries.length === 0) continue;
      if (buf.chars >= config.message.maxLength || now - buf.oldestTs >= this.maxWaitMs) {
        this.scheduleFlush(key);
      }
    }
  }

  private splitChunks(blob: string): string[] {
    const max = config.message.maxLength;
    if (blob.length <= max) return [blob];

    const chunks: string[] = [];
    let rest = blob;
    while (rest.length > max) {
      let cut = rest.lastIndexOf("\n", max);
      if (cut > 0) cut += 1;
      if (cut <= 0) cut = max;
      if (/^[\uD800-\uDBFF]$/.test(rest.charAt(cut - 1))) cut -= 1;
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) chunks.push(rest);
    return chunks;
  }

  private scheduleFlush(key: string): void {
    const buf = this.buffers.get(key);
    if (!buf || buf.entries.length === 0) return;
    this.buffers.delete(key);

    const previous = this.flushChains.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => this.flushBuffer(buf));
    this.flushChains.set(key, task);
    const cleanup = () => {
      if (this.flushChains.get(key) === task) this.flushChains.delete(key);
    };
    void task.then(cleanup, cleanup);
  }

  private async flushBuffer(buf: Buffer): Promise<void> {
    const entries = buf.entries.map(({ entry }) => entry);
    const blob = entries.map(telegramLine).join("\n");
    const messageIds: number[] = [];

    try {
      for (const chunk of this.splitChunks(blob)) {
        const messageId = await this.rl.wrap(() => this.sender(buf.dest.chatId, buf.dest.topicId, chunk));
        if (Number.isSafeInteger(messageId) && messageId > 0) messageIds.push(messageId);
      }
      await this.onFlushed(entries, messageIds);
      buf.entries.forEach(({ resolve }) => resolve(messageIds));
    } catch (error) {
      buf.entries.forEach(({ reject }) => reject(error));
      throw error;
    }
  }
}

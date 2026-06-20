import { LogEntry, RoutingDestination } from "../types";
import { TelegramRateLimiter } from "../telegram/ratelimiter";
import { sendToTopic } from "../telegram/client";
import { computeHash } from "./receipts";
import { config } from "../config";

interface Buffer {
  entries: LogEntry[];
  bytes: number;
  oldestTs: number;
  dest: RoutingDestination;
}

const MARKER = "\x1E"; // RS制御文字

function line(e: LogEntry): string {
  const h = computeHash(e).slice(0, 8);
  return `${MARKER}TGS|${h}|${e.project_id}|${e.severity}|${e.timestamp}\n${e.message}\n`;
}

export class LogBatcher {
  private buffers = new Map<string, Buffer>();
  // flush成功時に呼ばれる（pipelineがmarkSeenするため・KB-0013）
  onFlushed: (entries: LogEntry[]) => void = () => {};

  constructor(private rl: TelegramRateLimiter, private maxWaitMs = config.tgs.maxWaitMs) {
    setInterval(() => void this.tick(), 1000);
  }

  add(entry: LogEntry, dest: RoutingDestination): void {
    const key = `${dest.chatId}:${dest.topicId}`;
    let buf = this.buffers.get(key);
    if (!buf) { buf = { entries: [], bytes: 0, oldestTs: Date.now(), dest }; this.buffers.set(key, buf); }
    const l = line(entry);
    if (buf.bytes + l.length > config.message.maxLength && buf.entries.length > 0) {
      void this.flush(key); // 4096超過 → 先に出す
      buf = { entries: [], bytes: 0, oldestTs: Date.now(), dest };
      this.buffers.set(key, buf);
    }
    buf.entries.push(entry);
    buf.bytes += l.length;
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    for (const [key, buf] of this.buffers) {
      if (buf.entries.length === 0) continue;
      if (buf.bytes >= config.message.maxLength || now - buf.oldestTs >= this.maxWaitMs) {
        await this.flush(key);
      }
    }
  }

  private splitChunks(blob: string): string[] {
    const max = config.message.maxLength;
    if (blob.length <= max) return [blob];
    const chunks: string[] = [];
    let rest = blob;
    while (rest.length > max) {
      let cut = rest.lastIndexOf("\n", max);     // 改行境界優先
      if (cut <= 0) cut = max;                    // 無ければ強制切断
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) chunks.push(rest);
    return chunks;
  }

  private async flush(key: string): Promise<void> {
    const buf = this.buffers.get(key);
    if (!buf || buf.entries.length === 0) return;
    const entries = buf.entries;
    const blob = entries.map(line).join("");
    this.buffers.set(key, { entries: [], bytes: 0, oldestTs: Date.now(), dest: buf.dest });

    for (const chunk of this.splitChunks(blob)) {
      await this.rl.wrap(() => sendToTopic(buf.dest.chatId, buf.dest.topicId, chunk));
    }
    this.onFlushed(entries); // ★送信成功後にmarkSeen
  }
}

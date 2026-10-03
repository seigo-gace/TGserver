import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { LogEntry } from "../types";
import { BloomFilter, LRU } from "../perf/perf";
import { config } from "../config";

export function computeHash(entry: LogEntry): string {
  const bucket = Math.floor(new Date(entry.timestamp).getTime() / 60000); // 1分バケット
  const metadata = [entry.source, entry.repo, entry.branch, entry.workflow, entry.run_id, entry.module];
  const hasMetadata = metadata.some((value) => value !== undefined);
  const material = hasMetadata
    ? `${entry.project_id}|${entry.severity}|${entry.message}|${metadata.map((v) => v ?? "").join("|")}|${bucket}`
    : `${entry.project_id}|${entry.message}|${bucket}`; // legacy compatibility
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

export class ReceiptStore {
  private hashIndex = new LRU<string, number>(config.dedup.maxEntries);
  private bloom = new BloomFilter(8_000_000, 5);
  private stream!: fs.WriteStream;
  private currentDate = "";
  private dir: string;

  constructor(dir = ".tgs-state") {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.rotateIfNeeded();
    setInterval(() => this.sweepStale(), 10 * 60 * 1000);
  }

  private today(): string { return new Date().toISOString().slice(0, 10); }

  private rotateIfNeeded(): void {
    const d = this.today();
    if (d === this.currentDate) return;
    if (this.stream) this.stream.end();
    this.currentDate = d;
    this.stream = fs.createWriteStream(path.join(this.dir, `receipts-${d}.log`), { flags: "a" });
  }

  isDuplicate(hash: string): boolean {
    if (!this.bloom.mightContain(hash)) return false; // 高速パス
    return this.hashIndex.has(hash);
  }

  // ★ Telegram送信成功後にのみ呼ぶ（確認後マーク）
  markSeen(hash: string): void {
    this.rotateIfNeeded();
    this.bloom.add(hash);
    this.hashIndex.set(hash, Date.now());
    this.stream.write(`${Date.now()} ${hash}\n`);
  }

  private sweepStale(): void {
    const cutoff = Date.now() - config.dedup.windowMs;
    for (const key of [...this.hashIndex.keys()]) {
      const t = this.hashIndex.get(key);
      if (t !== undefined && t < cutoff) this.hashIndex.delete(key);
    }
    this.rotateIfNeeded();
  }

  async loadFromDisk(): Promise<void> {
    const cutoff = Date.now() - config.dedup.windowMs;
    const cutoffDate = new Date(cutoff).toISOString().slice(0, 10);
    const files = fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : [];
    for (const f of files) {
      const m = f.match(/^receipts-(\d{4}-\d{2}-\d{2})\.log$/);
      if (!m || m[1] < cutoffDate) continue;
      const lines = fs.readFileSync(path.join(this.dir, f), "utf-8").split("\n");
      for (const line of lines) {
        const value = line.trim();
        if (!value) continue;
        const parsed = value.match(/^(\d+)\s+([a-f0-9]{16})$/);
        const hash = parsed?.[2] ?? value;
        const writtenAt = parsed
          ? Number(parsed[1])
          : Date.parse(`${m[1]}T23:59:59.999Z`);
        if (!/^[a-f0-9]{16}$/.test(hash) || writtenAt < cutoff) continue;
        this.bloom.add(hash);
        this.hashIndex.set(hash, writtenAt);
      }
    }
    this.archiveExpiredLogs(cutoffDate);
  }

  private archiveExpiredLogs(cutoffDate: string): void {
    const archiveDir = path.join("archive", "receipts");
    for (const file of fs.readdirSync(this.dir)) {
      const match = file.match(/^receipts-(\d{4}-\d{2}-\d{2})\.log$/);
      if (!match || match[1] >= cutoffDate || match[1] === this.currentDate) continue;
      const src = path.join(this.dir, file);
      const dest = path.join(archiveDir, file);
      try {
        fs.mkdirSync(archiveDir, { recursive: true });
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
      } catch (err) {
        console.warn(`[receipts] archive skipped (${file}): ${err}`);
      }
    }
  }
}

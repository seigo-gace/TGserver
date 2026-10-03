import { IngestResult, LogDocument, LogEntry } from "../types";
import { sanitize } from "./sanitizer";
import { ReceiptStore, computeHash } from "./receipts";
import { classify } from "./classifier";
import { Router, RouterError } from "./router";
import { LogBatcher } from "./batcher";
import { LogIndexer } from "./indexer";

export function buildLogDocument(entry: LogEntry, hash: string): LogDocument {
  return {
    id: hash,
    project_id: entry.project_id,
    severity: entry.severity,
    message: entry.message,
    timestamp: entry.timestamp,
    hash,
    ...(entry.metadata ?? {}),
  };
}

export class IngestPipeline {
  constructor(
    private receipts: ReceiptStore,
    private router: Router,
    private batcher: LogBatcher,
    private indexer: LogIndexer,
  ) {
    // flush成功後にmarkSeen（確認後マーク・KB-0013）
    this.batcher.onFlushed = (entries) => {
      for (const e of entries) this.receipts.markSeen(computeHash(e));
    };
  }

  async ingest(raw: unknown): Promise<IngestResult> {
    const s = sanitize(raw);
    if (!s.ok) return { status: "rejected", reason: s.error };
    const entry = classify(s.entry);
    const hash = computeHash(entry);

    if (this.receipts.isDuplicate(hash)) return { status: "duplicate", hash };

    // Meili（個別doc・失敗は許容＝再構築可・KB-0004）
    const doc = buildLogDocument(entry, hash);
    await this.indexer.add(doc).catch((err) =>
      console.warn(`[indexer] failed (recoverable): ${err}`));

    // Telegram配信（fire-and-forget・個人用途）
    // 未登録プロジェクトやTelegram障害はHTTPレスポンスをブロックしない
    let dest;
    try { dest = this.router.resolve(entry.project_id, entry.severity); }
    catch (e) {
      if (e instanceof RouterError) {
        console.warn(`[pipeline] routing skipped (${e.code}): ${e.message}`);
        return { status: "accepted", hash };
      }
      throw e;
    }
    void this.batcher.add(entry, dest).catch((err) =>
      console.warn(`[pipeline] telegram delivery failed (non-blocking): ${err}`));

    return { status: "accepted", hash };
  }
}

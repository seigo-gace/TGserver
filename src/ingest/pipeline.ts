import { IngestResult, LogDocument } from "../types";
import { sanitize } from "./sanitizer";
import { ReceiptStore, computeHash } from "./receipts";
import { classify } from "./classifier";
import { Router, RouterError } from "./router";
import { LogBatcher } from "./batcher";
import { LogIndexer } from "./indexer";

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

    let dest;
    try { dest = this.router.resolve(entry.project_id, entry.severity); }
    catch (e) {
      if (e instanceof RouterError) return { status: "rejected", reason: e.message };
      throw e;
    }

    // ① Telegram（batcher経由・束ね）。送信成功とmarkSeen完了まで待つ。
    await this.batcher.add(entry, dest);

    // ② Meili（個別doc・失敗は許容＝再構築可・KB-0004）
    const doc: LogDocument = {
      id: hash, project_id: entry.project_id, severity: entry.severity,
      message: entry.message, timestamp: entry.timestamp, hash,
    };
    await this.indexer.add(doc).catch((err) =>
      console.warn(`[indexer] failed (recoverable): ${err}`));

    return { status: "accepted", hash };
  }
}

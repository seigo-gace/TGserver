import { IngestResult, LogDocument, LogEntry } from "../types";
import { sanitize } from "./sanitizer";
import { ReceiptStore, computeHash } from "./receipts";
import { classify } from "./classifier";
import { Router, RouterError } from "./router";
import { LogBatcher } from "./batcher";
import { LogIndexer } from "./indexer";

interface ReceiptMarker {
  markSeen(hash: string): void;
}

interface IndexWriter {
  add(doc: LogDocument): Promise<void>;
}

export function toLogDocument(entry: LogEntry): LogDocument {
  const hash = computeHash(entry);
  return {
    id: hash,
    project_id: entry.project_id,
    severity: entry.severity,
    message: entry.message,
    timestamp: entry.timestamp,
    hash,
    source: entry.source,
    repo: entry.repo,
    branch: entry.branch,
    workflow: entry.workflow,
    run_id: entry.run_id,
    module: entry.module,
  };
}

export async function persistAfterTelegram(
  entries: LogEntry[],
  receipts: ReceiptMarker,
  indexer: IndexWriter,
): Promise<void> {
  // Telegram送信成功後だけdedup確定・検索Index作成する。
  // Meiliは再構築可能なので、Index失敗でTelegramへの再送は行わない。
  for (const entry of entries) receipts.markSeen(computeHash(entry));
  try {
    await Promise.all(entries.map((entry) => indexer.add(toLogDocument(entry))));
  } catch (error) {
    console.warn(`[indexer] post-telegram indexing failed (recoverable): ${error}`);
  }
}

export class IngestPipeline {
  constructor(
    private receipts: ReceiptStore,
    private router: Router,
    private batcher: LogBatcher,
    private indexer: LogIndexer,
  ) {
    this.batcher.onFlushed = (entries) => persistAfterTelegram(entries, this.receipts, this.indexer);
  }

  async ingest(raw: unknown): Promise<IngestResult> {
    const s = sanitize(raw);
    if (!s.ok) return { status: "rejected", reason: s.error };
    const entry = classify(s.entry);
    const hash = computeHash(entry);

    if (this.receipts.isDuplicate(hash)) return { status: "duplicate", hash };

    // Telegram First: routing/provisioningが成立したLogだけ永続保存へ進む。
    let dest;
    try { dest = this.router.resolve(entry.project_id, entry.severity); }
    catch (e) {
      if (e instanceof RouterError) {
        console.warn(`[pipeline] routing skipped (${e.code}): ${e.message}`);
        return { status: "accepted", hash };
      }
      throw e;
    }

    // 個人用途の既存fire-and-forget API semanticsは維持する。
    // 実際のTelegram送信成功後にonFlushedがMeiliへ索引する。
    void this.batcher.add(entry, dest).catch((err) =>
      console.warn(`[pipeline] telegram delivery failed (non-blocking): ${err}`));

    return { status: "accepted", hash };
  }
}

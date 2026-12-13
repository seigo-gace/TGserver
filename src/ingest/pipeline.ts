import type { IngestResult, LogDocument } from "../types";
import { sanitize } from "./sanitizer";
import { computeHash } from "./hash";
import { searchIdentity } from "./search-identity";
import type { ReceiptStore } from "./receipts";
import { classify, containsAuditFailure } from "./classifier";
import { RouterError } from "./router";
import type { Router } from "./router";
import type { LogBatcher } from "./batcher";
import type { LogIndexer } from "./indexer";
import { isTgserverSelfLog, TgserverSelfLogger } from "../runtime/self-log";

export interface IngestOptions {
  requireRawDelivery?: boolean;
}

export class IngestPipeline {
  private readonly selfLog: TgserverSelfLogger;

  constructor(
    private receipts: ReceiptStore,
    private router: Router,
    private batcher: LogBatcher,
    private indexer: LogIndexer,
    selfLog?: TgserverSelfLogger,
  ) {
    this.selfLog = selfLog ?? new TgserverSelfLogger((record) => this.ingest(record));
    if (!selfLog) queueMicrotask(() => this.selfLog.info("runtime_started"));

    // Telegram flush succeeds before raw-authority receipt is marked.
    this.batcher.onFlushed = async (entries, telegramMessageIds, entryMessageIds) => {
      await this.indexer.attachTelegramCorrelation(entries, telegramMessageIds, entryMessageIds).catch(() =>
        console.warn("[indexer] raw saved but index persistence failed; recovery not confirmed"));
      for (const e of entries) this.receipts.markSeen(computeHash(e));
    };
  }

  async ingest(raw: unknown, options: IngestOptions = {}): Promise<IngestResult> {
    const s = sanitize(raw);
    if (!s.ok) return { status: "rejected", reason: s.error };
    const entry = classify(s.entry);
    const selfEntry = isTgserverSelfLog(entry);
    const hash = computeHash(entry);

    if (this.receipts.isDuplicate(hash)) {
      if (!selfEntry) this.selfLog.info("ingest_duplicate", { sourceProjectId: entry.project_id });
      return { status: "duplicate", hash };
    }

    // Meili is rebuildable and remains recoverable. accepted != index/raw completion proof.
    const doc: LogDocument = {
      id: hash,
      project_id: entry.project_id,
      severity: entry.severity,
      message: entry.message,
      timestamp: entry.timestamp,
      event_timestamp: entry.event_timestamp,
      ingested_at: entry.ingested_at,
      audit_failure: containsAuditFailure(entry.message),
      hash,
      ...searchIdentity(entry),
    };
    // Canonical events require Telegram-first evidence. The confirmed flush queues their index write.
    // Legacy callers retain the existing non-blocking delivery and early index behavior.
    if (!options.requireRawDelivery) await this.indexer.add(doc).catch((err) => {
      console.warn(`[indexer] failed (recoverable): ${err}`);
      if (!selfEntry) this.selfLog.warn("indexer_failed", { sourceProjectId: entry.project_id });
    });

    let dest;
    try {
      dest = this.router.resolve(entry.project_id, entry.severity);
    } catch (e) {
      if (e instanceof RouterError) {
        console.warn(`[pipeline] routing skipped (${e.code}): ${e.message}`);
        if (!selfEntry) {
          this.selfLog.warn("routing_skipped", {
            sourceProjectId: entry.project_id,
            code: e.code,
          });
        }
        if (options.requireRawDelivery) {
          return { status: "rejected", reason: `${e.code}: ${e.message}` };
        }
        return { status: "accepted", hash };
      }
      throw e;
    }

    const delivery = this.batcher.add(entry, dest);
    if (options.requireRawDelivery) {
      try {
        await delivery;
      } catch (err) {
        console.warn(`[pipeline] telegram delivery failed (required): ${err}`);
        if (!selfEntry) this.selfLog.error("telegram_delivery_failed", { sourceProjectId: entry.project_id });
        throw err;
      }
    } else {
      // Telegram delivery remains non-blocking for legacy compatibility.
      void delivery.catch((err) => {
        console.warn(`[pipeline] telegram delivery failed (non-blocking): ${err}`);
        if (!selfEntry) this.selfLog.error("telegram_delivery_failed", { sourceProjectId: entry.project_id });
      });
    }

    if (!selfEntry) this.selfLog.info("ingest_accepted", { sourceProjectId: entry.project_id });
    return { status: "accepted", hash };
  }
}

import { MeiliSearch } from "meilisearch";
import { LogDocument, LogEntry } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";
import { computeHash } from "./receipts";
import { containsAuditFailure } from "./classifier";

export const SEARCH_PAGE_LIMIT_MAX = 100;
export const SEARCH_OFFSET_MAX = 100_000;

export interface LogSearchOptions {
  project_id?: string;
  severity?: string;
  from?: string;
  to?: string;
  failure_only?: boolean;
  offset?: number;
  limit?: number;
}

export function normalizeSearchWindow(opts: LogSearchOptions): { offset: number; limit: number } {
  const offset = opts.offset ?? 0;
  const limit = opts.limit ?? 20;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > SEARCH_OFFSET_MAX) {
    throw new Error("SEARCH_OFFSET_OUT_OF_RANGE");
  }
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > SEARCH_PAGE_LIMIT_MAX) {
    throw new Error("SEARCH_LIMIT_OUT_OF_RANGE");
  }
  return { offset, limit };
}

export class LogIndexer {
  private client = new MeiliSearch({ host: config.meili.host, apiKey: config.meili.masterKey });
  private batcher = new AsyncBatcher<LogDocument>(50, 50, async (batch) => {
    await this.client.index("logs").addDocuments(batch, { primaryKey: "id" });
  });

  async init(): Promise<void> {
    await this.client.createIndex("logs", { primaryKey: "id" }).catch(() => {});
    const idx = this.client.index("logs");
    await idx.updateFilterableAttributes([
      "project_id",
      "severity",
      "timestamp",
      "event_timestamp",
      "ingested_at",
      "audit_failure",
    ]);
    await idx.updateSortableAttributes(["timestamp", "event_timestamp", "ingested_at"]);
  }

  async add(doc: LogDocument): Promise<void> { await this.batcher.add(doc); }

  async attachTelegramCorrelation(entries: LogEntry[], messageIds: number[]): Promise<void> {
    if (entries.length === 0 || messageIds.length === 0) return;
    const uniqueMessageIds = [...new Set(messageIds)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (uniqueMessageIds.length === 0) return;

    // Use complete documents, not id-only partial patches. If the initial recoverable Meili
    // write failed but Telegram raw storage succeeded, this becomes a safe second indexing
    // opportunity instead of creating an incomplete correlation-only document.
    const documents: LogDocument[] = entries.map((entry) => {
      const hash = computeHash(entry);
      return {
        id: hash,
        project_id: entry.project_id,
        severity: entry.severity,
        message: entry.message,
        timestamp: entry.timestamp,
        event_timestamp: entry.event_timestamp,
        ingested_at: entry.ingested_at,
        audit_failure: containsAuditFailure(entry.message),
        hash,
        telegram_message_id: uniqueMessageIds[0],
        telegram_message_ids: uniqueMessageIds,
        telegram_correlation_scope: "batch",
      };
    });
    await this.client.index("logs").updateDocuments(documents);
  }

  async healthStatus(): Promise<"HEALTHY" | "UNHEALTHY"> {
    try {
      const health = await this.client.health();
      return health?.status === "available" ? "HEALTHY" : "UNHEALTHY";
    } catch {
      return "UNHEALTHY";
    }
  }

  async search(query: string, opts: LogSearchOptions = {}) {
    const { offset, limit } = normalizeSearchWindow(opts);
    const filters = this.filters(opts);
    const result = await this.client.index("logs").search(query, {
      filter: filters.length ? filters.join(" AND ") : undefined,
      // Legacy timestamp remains the event-time compatibility alias for new documents,
      // so old and new records keep one chronological ordering contract.
      sort: ["timestamp:desc"],
      offset,
      limit,
    });

    const [latestIngestedAt, indexHealth] = await Promise.all([
      opts.project_id ? this.latestIngestedAt(opts.project_id) : Promise.resolve(null),
      this.healthStatus(),
    ]);

    return {
      ...result,
      tgserver_zero: {
        index_search_verified: true,
        index_health: indexHealth,
        latest_ingested_at: latestIngestedAt,
        producer_verified: latestIngestedAt !== null,
        producer_verification_basis: latestIngestedAt !== null
          ? "INDEXED_NEW_SCHEMA_INGEST_EVIDENCE"
          : "NO_NEW_SCHEMA_INGEST_EVIDENCE",
        // Successful pagination proves only the current index query was exhausted. It does
        // not prove every accepted/raw Telegram event was indexed because legacy indexing
        // remains recoverable and asynchronous by design.
        index_coverage_state: "FULL_INDEX_COVERAGE_NOT_PROVEN",
      },
    };
  }

  private filters(opts: LogSearchOptions): string[] {
    const filters: string[] = [];
    if (opts.project_id) filters.push(`project_id = "${this.escapeFilter(opts.project_id)}"`);
    if (opts.severity) filters.push(`severity = "${this.escapeFilter(opts.severity)}"`);
    // timestamp is the compatibility alias for event_timestamp on all new documents.
    if (opts.from) filters.push(`timestamp >= "${this.escapeFilter(opts.from)}"`);
    if (opts.to) filters.push(`timestamp <= "${this.escapeFilter(opts.to)}"`);
    if (opts.failure_only) filters.push("audit_failure = true");
    return filters;
  }

  private async latestIngestedAt(projectId: string): Promise<string | null> {
    try {
      const result = await this.client.index("logs").search("", {
        filter: `project_id = "${this.escapeFilter(projectId)}"`,
        sort: ["ingested_at:desc"],
        limit: 1,
        attributesToRetrieve: ["ingested_at"],
      });
      const value = (result.hits[0] as { ingested_at?: unknown } | undefined)?.ingested_at;
      return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
    } catch {
      return null;
    }
  }

  private escapeFilter(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }
}

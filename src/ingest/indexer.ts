import { MeiliSearch } from "meilisearch";
import { LogDocument, LogEntry } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";
import { computeHash } from "./receipts";
import { containsAuditFailure } from "./classifier";
import { LogSearchOptions, normalizeSearchWindow } from "./search-window";
import { assertIndexTaskSucceeded, searchIdentity, meiliErrorCode } from "./search-identity";
import { PendingIndexQueue } from "./pending-index";

export class LogIndexer {
  private indexMaxTotalHits: number | null = null;
  private client = new MeiliSearch({ host: config.meili.host, apiKey: config.meili.masterKey });
  private pending = new PendingIndexQueue(".tgs-state/index-pending", {
    submit: async documents => (await this.client.index("logs").updateDocuments(documents)).taskUid,
    wait: async uid => this.client.waitForTask(uid),
  });
  private batcher = new AsyncBatcher<LogDocument>(50, 50, async (batch) => {
    const task = await this.client.index("logs").addDocuments(batch, { primaryKey: "id" });
    assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid));
  });

  async init(): Promise<void> {
    try {
      await this.client.getIndex("logs");
    } catch (error) {
      if (meiliErrorCode(error) !== "index_not_found") throw error;
      const task = await this.client.createIndex("logs", { primaryKey: "id" });
      assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid, { timeOutMs: 120_000 }));
    }
    const idx = this.client.index("logs");
    const requiredFilters = [
      "project_id",
      "severity",
      "timestamp",
      "event_timestamp",
      "ingested_at",
      "audit_failure",
      "hash",
      "event_id",
      "request_ids",
    ];
    const pagination = await idx.getPagination();
    if (typeof pagination.maxTotalHits === 'number' && Number.isSafeInteger(pagination.maxTotalHits) && pagination.maxTotalHits > 0) this.indexMaxTotalHits = pagination.maxTotalHits;
    const currentFilters = await idx.getFilterableAttributes();
    const missingFilters = requiredFilters.filter(field => !currentFilters.includes(field));
    if (missingFilters.length) {
      const task = await idx.updateFilterableAttributes([...currentFilters, ...missingFilters]);
      assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid, { timeOutMs: 120_000 }));
    }
    const currentSort = await idx.getSortableAttributes();
    const missingSort = ["timestamp", "event_timestamp", "ingested_at"].filter(field => !currentSort.includes(field));
    if (missingSort.length) {
      const task = await idx.updateSortableAttributes([...currentSort, ...missingSort]);
      assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid, { timeOutMs: 120_000 }));
    }
    await this.pending.initialize();
    void this.pending.drain();
    const retry = setInterval(() => void this.pending.drain(), 15_000);
    retry.unref();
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
        ...searchIdentity(entry),
        telegram_message_id: uniqueMessageIds[0],
        telegram_message_ids: uniqueMessageIds,
        telegram_correlation_scope: "batch",
      };
    });
    // Preserve correlation before attempting Meili; index outage must not
    // require a Telegram resend or lose the original document metadata.
    try {
      await this.pending.enqueue(documents);
      void this.pending.drain();
    } catch {
      // Disk admission failed; attempt confirmed index delivery directly.
      // If both fail the pipeline must expose failure, not promise recovery.
      const task = await this.client.index("logs").updateDocuments(documents);
      assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid));
    }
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
    const eligiblePendingLookup = offset === 0 && !query && Boolean(opts.project_id) &&
      Boolean(opts.event_id || opts.hash || opts.request_id);
    const indexRequest = this.client.index("logs").search(query, {
      filter: filters.length ? filters.join(" AND ") : undefined,
      // Legacy timestamp remains the event-time compatibility alias for new documents,
      // so old and new records keep one chronological ordering contract.
      sort: ["timestamp:desc"],
      matchingStrategy: "all",
      offset,
      limit,
    });

    let result;
    let indexVerified = true;
    let pendingFallback = false;
    let pendingComplete = true;
    try { result = await indexRequest; }
    catch (error) {
      if (!eligiblePendingLookup) throw error;
      indexVerified = false;
      const pending = await this.pending.lookup(doc => this.matchesPending(doc, opts), limit);
      if (!pending.hits.length) throw error;
      pendingFallback = true;
      pendingComplete = pending.complete;
      result = { hits: pending.hits, estimatedTotalHits: pending.hits.length, offset, limit };
    }
    if (eligiblePendingLookup && !pendingFallback && result.hits.length === 0) {
      const pending = await this.pending.lookup(doc => this.matchesPending(doc, opts), limit);
      pendingComplete = pending.complete;
      if (pending.hits.length) {
        pendingFallback = true;
        result = { ...result, hits: pending.hits, estimatedTotalHits: pending.hits.length };
      }
    }

    const [latestIngestedAt, indexHealth] = await Promise.all([
      opts.project_id ? this.latestIngestedAt(opts.project_id) : Promise.resolve(null),
      this.healthStatus(),
    ]);

    return {
      ...result,
      tgserver_zero: {
        index_search_verified: indexVerified,
        result_source: pendingFallback ? "RAW_CONFIRMED_PENDING_INDEX" : "MEILISEARCH",
        pending_lookup_complete: pendingComplete,
        identity_filters_supported: true,
        index_max_total_hits: this.indexMaxTotalHits,
        pending_index_batches: await this.pending.pendingCount(),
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

  private matchesPending(doc: LogDocument, opts: LogSearchOptions): boolean {
    return doc.project_id === opts.project_id &&
      (!opts.severity || doc.severity === opts.severity) &&
      (!opts.failure_only || doc.audit_failure === true) &&
      (!opts.event_id || doc.event_id === opts.event_id) &&
      (!opts.hash || doc.hash === opts.hash) &&
      (!opts.request_id || doc.request_ids?.includes(opts.request_id) === true) &&
      (!opts.from || Date.parse(doc.timestamp) >= Date.parse(opts.from)) &&
      (!opts.to || Date.parse(doc.timestamp) <= Date.parse(opts.to));
  }

  private filters(opts: LogSearchOptions): string[] {
    const filters: string[] = [];
    if (opts.project_id) filters.push(`project_id = "${this.escapeFilter(opts.project_id)}"`);
    if (opts.severity) filters.push(`severity = "${this.escapeFilter(opts.severity)}"`);
    // timestamp is the compatibility alias for event_timestamp on all new documents.
    if (opts.from) filters.push(`timestamp >= "${this.escapeFilter(opts.from)}"`);
    if (opts.to) filters.push(`timestamp <= "${this.escapeFilter(opts.to)}"`);
    if (opts.failure_only) filters.push("audit_failure = true");
    for (const [key, field, pattern] of [
      ["event_id", "event_id", /^[a-f0-9]{64}$/],
      ["hash", "hash", /^[a-f0-9]{16}$/],
      ["request_id", "request_ids", /^req_[a-f0-9]{24}$/],
    ] as const) {
      const value = opts[key];
      if (value !== undefined) {
        if (typeof value !== "string" || !pattern.test(value)) throw new Error("INVALID_SEARCH_IDENTITY");
        filters.push(`${field} = "${value}"`);
      }
    }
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

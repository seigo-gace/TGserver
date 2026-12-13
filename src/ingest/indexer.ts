import { MeiliSearch } from "meilisearch";
import { LogDocument, LogEntry } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";
import { computeHash } from "./receipts";
import { containsAuditFailure } from "./classifier";
import { LogSearchOptions, normalizeSearchWindow } from "./search-window";
import { assertIndexTaskSucceeded, indexSearchMetadata, meiliErrorCode } from "./search-identity";
import { PendingIndexQueue } from "./pending-index";

export class LogIndexer {
  constructor(private readonly automaticMetadataMaintenance = true) {}
  private indexMaxTotalHits: number | null = null;
  private metadataReady = false;
  private migrationWork?: Promise<number>;
  get searchMetadataReady(): boolean { return this.metadataReady; }
  private client = new MeiliSearch({ host: config.meili.host, apiKey: config.meili.masterKey });
  private pending = new PendingIndexQueue(".tgs-state/index-pending", {
    submit: async documents => (await this.client.index("logs").updateDocuments(documents.map(doc=>({...doc,...indexSearchMetadata(doc)})))).taskUid,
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
      "sha256s",
      "identity_index_version",
      "event_time_ms",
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
    const maintain = () => {
      void this.pending.drain();
      if (this.automaticMetadataMaintenance && !this.metadataReady) void this.migrateLegacyMetadataBatch().catch(() =>
        console.warn("[indexer] legacy metadata recovery pending; no full coverage claimed"));
    };
    maintain();
    const retry = setInterval(maintain, 15_000);
    retry.unref();
  }

  async add(doc: LogDocument): Promise<void> {
    await this.batcher.add({...doc,...indexSearchMetadata(doc)});
  }

  // Reuse the same existing index and maintenance interval; no raw repost or
  // replacement of historical documents. Every committed batch removes itself
  // from the missing-version query, so restart resumes without a fragile offset.
  migrateLegacyMetadataBatch(): Promise<number> {
    if (!this.migrationWork) {
      const work = this.migrateLegacyMetadataOnce();
      this.migrationWork = work;
      void work.then(
        () => { if (this.migrationWork === work) this.migrationWork = undefined; },
        () => { if (this.migrationWork === work) this.migrationWork = undefined; this.metadataReady = false; },
      );
    }
    return this.migrationWork;
  }

  private async migrateLegacyMetadataOnce(): Promise<number> {
    const idx = this.client.index("logs");
    const result = await idx.search("", {
      filter: "identity_index_version NOT EXISTS",
      limit: 200,
      attributesToRetrieve: ["id","hash","project_id","timestamp","message"],
    });
    if (!result.hits.length) { this.metadataReady = true; return 0; }
    this.metadataReady = false;
    const patches = result.hits.map(hit => {
      const doc = hit as Pick<LogDocument,"id"|"hash"|"project_id"|"timestamp"|"message">;
      if (!/^[a-f0-9]{16}$/.test(doc.id) || typeof doc.message !== "string" ||
          typeof doc.timestamp !== "string" || typeof doc.project_id !== "string") {
        throw new Error("INVALID_LEGACY_INDEX_RECORD");
      }
      return {id:doc.id, hash:doc.hash || doc.id, ...indexSearchMetadata(doc)};
    });
    const task=await idx.updateDocuments(patches);
    assertIndexTaskSucceeded(await this.client.waitForTask(task.taskUid,{timeOutMs:120_000}));
    return patches.length;
  }

  async attachTelegramCorrelation(entries: LogEntry[], messageIds: number[], entryMessageIds?: ReadonlyMap<LogEntry, number[]>): Promise<void> {
    if (entries.length === 0) return;
    if (messageIds.length === 0) throw new Error("TELEGRAM_MESSAGE_ID_MISSING");
    const uniqueMessageIds = [...new Set(messageIds)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (uniqueMessageIds.length === 0) throw new Error("TELEGRAM_MESSAGE_ID_INVALID");

    // Use complete documents, not id-only partial patches. If the initial recoverable Meili
    // write failed but Telegram raw storage succeeded, this becomes a safe second indexing
    // opportunity instead of creating an incomplete correlation-only document.
    const documents: LogDocument[] = entries.map((entry) => {
      const hash = computeHash(entry);
      const ids = entryMessageIds ? [...new Set(entryMessageIds.get(entry) ?? [])] : uniqueMessageIds;
      if (!ids.length || ids.some(id => !uniqueMessageIds.includes(id))) throw new Error("TELEGRAM_ENTRY_CORRELATION_INVALID");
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
        ...indexSearchMetadata(entry),
        telegram_message_id: ids[0],
        telegram_message_ids: ids,
        telegram_correlation_scope: entryMessageIds ? "entry" : "batch",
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
      Boolean(opts.event_id || opts.hash || opts.request_id || opts.sha256);
    // Snapshot pending before issuing the index query. A queued document
    // can otherwise disappear between an index miss and the pending lookup
    // when its background task succeeds and unlinks the queue file.
    const before = eligiblePendingLookup
      ? await this.pending.lookup(doc => this.matchesPending(doc, opts), limit)
      : {hits: [], complete: true};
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
    let pendingComplete = before.complete;
    try { result = await indexRequest; }
    catch (error) {
      if (!eligiblePendingLookup) throw error;
      indexVerified = false;
      const pending = await this.pending.lookup(doc => this.matchesPending(doc, opts), limit);
      if (!pending.hits.length && !before.hits.length) throw error;
      pendingFallback = true;
      pendingComplete = before.complete && pending.complete;
      const all = [...new Map([...before.hits,...pending.hits].map(hit=>[hit.id,hit])).values()].sort((a,b)=>b.timestamp.localeCompare(a.timestamp));
      pendingComplete = pendingComplete && all.length <= limit;
      result = { hits: all.slice(0,limit), estimatedTotalHits: all.length, offset, limit };
    }
    if (eligiblePendingLookup && !pendingFallback) {
      const pending = await this.pending.lookup(doc => this.matchesPending(doc, opts), limit);
      pendingComplete = before.complete && pending.complete;
      if (pending.hits.length || before.hits.length) {
        // Same request may have several distinct log records, including records
        // awaiting indexing. Prefer raw-confirmed copies over optimistic hits.
        const merged = new Map(result.hits.map(hit => [String(hit.id), hit]));
        for (const hit of [...before.hits,...pending.hits]) {
          const indexed=merged.get(hit.id);
          if (!indexed?.telegram_message_ids?.length) { merged.set(hit.id,hit); }
        }
        const all = [...merged.values()].sort((a,b) => String(b.timestamp).localeCompare(String(a.timestamp)));
        const alreadyCorrelated = new Set(result.hits.filter(hit => Array.isArray(hit.telegram_message_ids) && hit.telegram_message_ids.length > 0).map(hit => String(hit.id)));
        pendingFallback = [...before.hits,...pending.hits].some(hit => !alreadyCorrelated.has(hit.id));
        pendingComplete = pendingComplete && all.length <= limit && result.hits.length >= (result.estimatedTotalHits ?? result.hits.length);
        result = { ...result, hits: all.slice(0, limit), estimatedTotalHits: Math.max(result.estimatedTotalHits ?? 0, all.length) };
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
        identity_metadata_ready: this.metadataReady,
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
      (!opts.sha256 || doc.sha256s?.includes(opts.sha256) === true) &&
      (!opts.request_id || doc.request_ids?.includes(opts.request_id) === true) &&
      (!opts.from || Date.parse(doc.timestamp) >= Date.parse(opts.from)) &&
      (!opts.to || Date.parse(doc.timestamp) <= Date.parse(opts.to));
  }

  private filters(opts: LogSearchOptions): string[] {
    const filters: string[] = [];
    if (opts.project_id) filters.push(`project_id = "${this.escapeFilter(opts.project_id)}"`);
    if (opts.severity) filters.push(`severity = "${this.escapeFilter(opts.severity)}"`);
    if (opts.from || opts.to) {
      if (!this.metadataReady) throw new Error("SEARCH_TIME_METADATA_RECOVERY_PENDING");
      for (const [operator,value] of [[">=",opts.from],["<=",opts.to]] as const) {
        if (!value) continue;
        const time=Date.parse(value);
        if (!Number.isFinite(time)) throw new Error("INVALID_SEARCH_TIME");
        filters.push(`event_time_ms ${operator} ${time}`);
      }
    }
    if (opts.failure_only) filters.push("audit_failure = true");
    for (const [key, field, pattern] of [
      ["event_id", "event_id", /^[a-f0-9]{64}$/],
      ["hash", "hash", /^[a-f0-9]{16}$/],
      ["sha256", "sha256s", /^[a-f0-9]{64}$/],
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

import { MeiliSearch } from "meilisearch";
import { LOG_METADATA_FIELDS, LogDocument, Severity } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";

export type LogSearchOptions = {
  project_id?: string;
  severity?: Severity;
  from?: string;
  to?: string;
  source?: string;
  repo?: string;
  branch?: string;
  workflow?: string;
  run_id?: string;
  module?: string;
  limit?: number;
};

function filterValue(value: string): string {
  return JSON.stringify(value);
}

export function buildMeiliSearchOptions(opts: LogSearchOptions = {}) {
  const filters: string[] = [];
  if (opts.project_id) filters.push(`project_id = ${filterValue(opts.project_id)}`);
  if (opts.severity) filters.push(`severity = ${filterValue(opts.severity)}`);
  if (opts.from) filters.push(`timestamp >= ${filterValue(opts.from)}`);
  if (opts.to) filters.push(`timestamp <= ${filterValue(opts.to)}`);
  for (const field of LOG_METADATA_FIELDS) {
    const value = opts[field];
    if (value) filters.push(`${field} = ${filterValue(value)}`);
  }

  const limit = Number(opts.limit);
  return {
    filter: filters.length ? filters.join(" AND ") : undefined,
    sort: ["timestamp:desc"],
    ...(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? { limit } : {}),
  };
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
      ...LOG_METADATA_FIELDS,
    ]);
    await idx.updateSortableAttributes(["timestamp"]);
  }
  async add(doc: LogDocument): Promise<void> { await this.batcher.add(doc); }

  async search(query: string, opts: LogSearchOptions = {}) {
    return this.client.index("logs").search(query, buildMeiliSearchOptions(opts));
  }
}

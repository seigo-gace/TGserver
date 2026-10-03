import { MeiliSearch } from "meilisearch";
import { LogDocument, LogSearchOptions } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";
import { parseSearchRequest } from "./search-query";

function filterValue(value: string): string {
  return JSON.stringify(value);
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
      "project_id", "severity", "timestamp",
      "source", "repo", "branch", "workflow", "run_id", "module",
    ]);
    await idx.updateSortableAttributes(["timestamp"]);
  }
  async add(doc: LogDocument): Promise<void> { await this.batcher.add(doc); }

  async search(query: string, rawOpts: LogSearchOptions = {}) {
    const parsed = parseSearchRequest({ query, ...rawOpts });
    const opts = parsed.options;
    const filters: string[] = [];
    if (opts.project_id) filters.push(`project_id = ${filterValue(opts.project_id)}`);
    if (opts.severity) filters.push(`severity = ${filterValue(opts.severity)}`);
    if (opts.from) filters.push(`timestamp >= ${filterValue(opts.from)}`);
    if (opts.to) filters.push(`timestamp <= ${filterValue(opts.to)}`);
    if (opts.source) filters.push(`source = ${filterValue(opts.source)}`);
    if (opts.repo) filters.push(`repo = ${filterValue(opts.repo)}`);
    if (opts.branch) filters.push(`branch = ${filterValue(opts.branch)}`);
    if (opts.workflow) filters.push(`workflow = ${filterValue(opts.workflow)}`);
    if (opts.run_id) filters.push(`run_id = ${filterValue(opts.run_id)}`);
    if (opts.module) filters.push(`module = ${filterValue(opts.module)}`);
    return this.client.index("logs").search(parsed.query, {
      filter: filters.length ? filters.join(" AND ") : undefined,
      sort: ["timestamp:desc"],
    });
  }
}

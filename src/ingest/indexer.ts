import { MeiliSearch } from "meilisearch";
import { LogDocument } from "../types";
import { AsyncBatcher } from "../perf/perf";
import { config } from "../config";

export class LogIndexer {
  private client = new MeiliSearch({ host: config.meili.host, apiKey: config.meili.masterKey });
  private batcher = new AsyncBatcher<LogDocument>(50, 50, async (batch) => {
    await this.client.index("logs").addDocuments(batch, { primaryKey: "id" });
  });

  async init(): Promise<void> {
    await this.client.createIndex("logs", { primaryKey: "id" }).catch(() => {});
    const idx = this.client.index("logs");
    await idx.updateFilterableAttributes(["project_id", "severity", "timestamp"]);
    await idx.updateSortableAttributes(["timestamp"]);
  }
  async add(doc: LogDocument): Promise<void> { await this.batcher.add(doc); }

  async search(query: string, opts: { project_id?: string; severity?: string;
    from?: string; to?: string } = {}) {
    const filters: string[] = [];
    if (opts.project_id) filters.push(`project_id = "${opts.project_id}"`);
    if (opts.severity) filters.push(`severity = "${opts.severity}"`);
    if (opts.from) filters.push(`timestamp >= "${opts.from}"`);
    if (opts.to) filters.push(`timestamp <= "${opts.to}"`);
    return this.client.index("logs").search(query, {
      filter: filters.length ? filters.join(" AND ") : undefined,
      sort: ["timestamp:desc"],
    });
  }
}

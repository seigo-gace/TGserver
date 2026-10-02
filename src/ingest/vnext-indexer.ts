import { VNextEventDocument } from "./vnext-event";
import { EventIndexWriter } from "./vnext-pipeline";

export interface VNextMeiliTask {
  taskUid?: number;
}

export interface VNextMeiliIndex {
  addDocuments(
    documents: readonly VNextEventDocument[],
    options: { primaryKey: "id" },
  ): Promise<VNextMeiliTask>;
  updateFilterableAttributes(attributes: readonly string[]): Promise<VNextMeiliTask>;
  updateSortableAttributes(attributes: readonly string[]): Promise<VNextMeiliTask>;
}

export interface VNextMeiliClient {
  createIndex(uid: string, options: { primaryKey: "id" }): Promise<VNextMeiliTask>;
  index(uid: string): VNextMeiliIndex;
}

export class VNextMeiliIndexerError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextMeiliIndexerError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextMeiliIndexerError(code);
  return normalized;
}

function alreadyExists(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errorCode?: unknown };
  return candidate.code === "index_already_exists" || candidate.errorCode === "index_already_exists";
}

/**
 * vNext-derived event index adapter.
 *
 * Meili remains rebuildable derived state. This adapter intentionally has no
 * consumer `project_id`, guessed batching thresholds, or Telegram locator fields.
 * Tenant/namespace/route are the generic filter dimensions.
 */
export class VNextMeiliEventIndexWriter implements EventIndexWriter {
  private readonly indexName: string;

  constructor(
    private readonly client: VNextMeiliClient,
    indexName: string,
  ) {
    this.indexName = required(indexName, "VNEXT_MEILI_INDEX_REQUIRED");
  }

  async init(): Promise<void> {
    try {
      await this.client.createIndex(this.indexName, { primaryKey: "id" });
    } catch (error) {
      if (!alreadyExists(error)) throw error;
    }
    const index = this.client.index(this.indexName);
    await index.updateFilterableAttributes([
      "tenant_id",
      "namespace_id",
      "route_key",
      "severity",
      "timestamp",
    ]);
    await index.updateSortableAttributes(["timestamp"]);
  }

  async add(document: VNextEventDocument): Promise<void> {
    await this.client.index(this.indexName).addDocuments([document], { primaryKey: "id" });
  }
}

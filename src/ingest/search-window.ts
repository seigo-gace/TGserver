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
  event_id?: string;
  event_type?: string;
  session_id?: string;
  repository?: string;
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

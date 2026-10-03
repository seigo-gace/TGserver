import { LogSearchOptions, Severity, SEVERITIES } from "../types";

export interface ParsedSearchRequest {
  query: string;
  options: LogSearchOptions;
}

const STRING_FILTERS = ["project_id", "source", "repo", "branch", "workflow", "run_id", "module"] as const;

function optionalString(body: Record<string, unknown>, key: typeof STRING_FILTERS[number]): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > 256 || /[\u0000-\u001f\u007f]/.test(normalized))
    throw new Error(`invalid ${key}`);
  return normalized;
}

function optionalIsoDate(body: Record<string, unknown>, key: "from" | "to"): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be an ISO8601 string`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`invalid ${key}`);
  return date.toISOString();
}

export function parseSearchRequest(raw: unknown): ParsedSearchRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error("search body must be an object");
  const body = raw as Record<string, unknown>;
  const queryValue = body.query ?? "";
  if (typeof queryValue !== "string") throw new Error("query must be a string");
  if (queryValue.length > 1024) throw new Error("query too long");

  const options: LogSearchOptions = {};
  for (const key of STRING_FILTERS) {
    const value = optionalString(body, key);
    if (value !== undefined) options[key] = value;
  }

  if (options.project_id !== undefined && !/^P\d+$/.test(options.project_id))
    throw new Error("invalid project_id (expect P<number>)");

  if (body.severity !== undefined) {
    if (typeof body.severity !== "string" || !SEVERITIES.includes(body.severity as Severity))
      throw new Error(`invalid severity (one of ${SEVERITIES.join(",")})`);
    options.severity = body.severity as Severity;
  }

  options.from = optionalIsoDate(body, "from");
  options.to = optionalIsoDate(body, "to");
  if (options.from && options.to && options.from > options.to)
    throw new Error("from must be before or equal to to");

  return { query: queryValue, options };
}

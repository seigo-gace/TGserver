import {
  LOG_METADATA_FIELDS,
  LogEntry,
  LogMetadata,
  Severity,
  SEVERITIES,
} from "../types";

type Result = { ok: true; entry: LogEntry } | { ok: false; error: string };

type MetadataResult =
  | { ok: true; metadata?: LogMetadata }
  | { ok: false; error: string };

function sanitizeMetadata(value: unknown): MetadataResult {
  if (value === undefined) return { ok: true };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "metadata must be an object" };
  }

  const raw = value as Record<string, unknown>;
  const allowed = new Set<string>(LOG_METADATA_FIELDS);
  if (Object.keys(raw).some((key) => !allowed.has(key))) {
    return { ok: false, error: "metadata has unsupported field" };
  }

  const metadata: LogMetadata = {};
  for (const field of LOG_METADATA_FIELDS) {
    const candidate = raw[field];
    if (candidate === undefined) continue;
    if (typeof candidate !== "string") {
      return { ok: false, error: `metadata.${field} must be string` };
    }
    const normalized = candidate.trim();
    if (!normalized) return { ok: false, error: `metadata.${field} must not be empty` };
    if (normalized.length > 256) {
      return { ok: false, error: `metadata.${field} exceeds 256 chars` };
    }
    metadata[field] = normalized;
  }

  return Object.keys(metadata).length > 0
    ? { ok: true, metadata }
    : { ok: true };
}

export function sanitize(raw: unknown): Result {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "not an object" };
  const r = raw as Record<string, unknown>;

  if (typeof r.project_id !== "string" || !/^P\d+$/.test(r.project_id))
    return { ok: false, error: "invalid project_id (expect P<number>)" };

  // hint早期reject（高速パス）
  if (r.hint !== undefined && typeof r.hint !== "string")
    return { ok: false, error: "hint must be string" };

  if (typeof r.severity !== "string" || !SEVERITIES.includes(r.severity as Severity))
    return { ok: false, error: `invalid severity (one of ${SEVERITIES.join(",")})` };

  if (typeof r.message !== "string" || r.message.length === 0)
    return { ok: false, error: "message required" };

  const metadata = sanitizeMetadata(r.metadata);
  if (!metadata.ok) return metadata;

  let ts: string;
  if (r.timestamp !== undefined) {
    const d = new Date(r.timestamp as string);
    if (isNaN(d.getTime())) return { ok: false, error: "invalid timestamp" };
    ts = d.toISOString();
  } else ts = new Date().toISOString();

  return {
    ok: true,
    entry: {
      project_id: r.project_id,
      severity: r.severity as Severity,
      message: r.message,
      hint: r.hint as string | undefined,
      timestamp: ts,
      metadata: metadata.metadata,
    },
  };
}

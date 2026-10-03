import { LogEntry, LogMetadata, Severity, SEVERITIES } from "../types";

type Result = { ok: true; entry: LogEntry } | { ok: false; error: string };

const METADATA_FIELDS = ["source", "repo", "branch", "workflow", "run_id", "module"] as const;

function sanitizeMetadata(r: Record<string, unknown>): { ok: true; metadata: LogMetadata } | { ok: false; error: string } {
  const metadata: LogMetadata = {};
  for (const field of METADATA_FIELDS) {
    const value = r[field];
    if (value === undefined) continue;
    if (typeof value !== "string") return { ok: false, error: `${field} must be string` };
    const normalized = value.trim();
    if (normalized.length === 0 || normalized.length > 256 || /[\u0000-\u001f\u007f]/.test(normalized))
      return { ok: false, error: `invalid ${field}` };
    metadata[field] = normalized;
  }
  return { ok: true, metadata };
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

  const meta = sanitizeMetadata(r);
  if (!meta.ok) return meta;

  let ts: string;
  if (r.timestamp !== undefined) {
    if (typeof r.timestamp !== "string") return { ok: false, error: "invalid timestamp" };
    const d = new Date(r.timestamp);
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
      ...meta.metadata,
    },
  };
}

import { LogEntry, Severity, SEVERITIES } from "../types";

type Result = { ok: true; entry: LogEntry } | { ok: false; error: string };

function parseTimestamp(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new Error(`${label} must be string`);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid ${label}`);
  return d.toISOString();
}

export function sanitize(raw: unknown): Result {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "not an object" };
  const r = raw as Record<string, unknown>;

  if (typeof r.project_id !== "string" || !/^P\d+$/.test(r.project_id))
    return { ok: false, error: "invalid project_id (expect P<number>)" };

  if (r.hint !== undefined && typeof r.hint !== "string")
    return { ok: false, error: "hint must be string" };

  if (typeof r.severity !== "string" || !SEVERITIES.includes(r.severity as Severity))
    return { ok: false, error: `invalid severity (one of ${SEVERITIES.join(",")})` };

  if (typeof r.message !== "string" || r.message.length === 0)
    return { ok: false, error: "message required" };

  let eventTimestamp: string;
  try {
    eventTimestamp =
      parseTimestamp(r.event_timestamp, "event_timestamp")
      ?? parseTimestamp(r.timestamp, "timestamp")
      ?? new Date().toISOString();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid timestamp" };
  }

  // ingested_at is owned by TGserver. Producer-provided values are never trusted.
  const ingestedAt = new Date().toISOString();

  return {
    ok: true,
    entry: {
      project_id: r.project_id,
      severity: r.severity as Severity,
      message: r.message,
      hint: r.hint as string | undefined,
      timestamp: eventTimestamp,
      event_timestamp: eventTimestamp,
      ingested_at: ingestedAt,
    },
  };
}

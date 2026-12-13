import type { LogEntry } from "../types";
import { computeHash } from "./hash";
import { validateDevelopmentEvent } from "./development-event";

// Extract only bounded, validated identifiers; never manufacture a missing request ID.
export function searchIdentity(entry: Pick<LogEntry, "message" | "project_id" | "timestamp">): { event_id?: string; request_ids: string[]; sha256s: string[] } {
  const request_ids = [...new Set(entry.message.match(/\breq_[a-f0-9]{24}\b/g) ?? [])].slice(0, 100);
  const sha256s = [...new Set(entry.message.match(/\b[a-fA-F0-9]{64}\b/g)?.map(x=>x.toLowerCase()) ?? [])].slice(0, 100);
  try {
    const parsed = JSON.parse(entry.message) as Record<string, unknown>;
    const event = validateDevelopmentEvent(parsed.gace_development_event);
    return { event_id: event.event_id, request_ids, sha256s };
  } catch {
    return { request_ids, sha256s };
  }
}

export function canonicalTelegramMarker(entry: LogEntry): string | null {
  if (entry.hint !== "gace-development-event") return null;
  const ids = searchIdentity(entry);
  if (!ids.event_id) return null;
  return [
    "TGS-EVENT", "project=" + entry.project_id, "event_id=" + ids.event_id,
    "log_hash=" + computeHash(entry), "occurred_at=" + entry.event_timestamp,
    "ingested_at=" + entry.ingested_at, "severity=" + entry.severity,
    ...(ids.request_ids.length ? ["request_ids=" + ids.request_ids.join(",")] : []),
  ].join(" ");
}

export function assertIndexTaskSucceeded(task: { status: string }): void {
  if (task.status !== "succeeded") throw new Error("MEILI_INDEX_TASK_" + task.status.toUpperCase());
}

/** Legacy operational records also retain observed Host IDs hidden by JSON text rendering. */
export function telegramSearchMarker(entry: LogEntry): string | null {
  const canonical = canonicalTelegramMarker(entry);
  if (canonical) return canonical;
  const ids = searchIdentity(entry).request_ids;
  return [ids.length ? "TGS-REQUEST" : "TGS-LOG", "project=" + entry.project_id,
    "log_hash=" + computeHash(entry), "occurred_at=" + entry.event_timestamp,
    "ingested_at=" + entry.ingested_at, "severity=" + entry.severity,
    ...(ids.length ? ["request_ids=" + ids.join(",")] : [])].join(" ");
}

/** SDK v0.49 nests API error code in cause; older wrappers used top-level code. */
export function meiliErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value=error as {code?:unknown;cause?:{code?:unknown}};
  return typeof value.cause?.code === "string" ? value.cause.code :
    typeof value.code === "string" ? value.code : undefined;
}

/** Additive index metadata, including a numeric time field supported by Meili 1.7. */
export function indexSearchMetadata(entry: Pick<LogEntry,"message"|"project_id"|"timestamp">) {
  const eventTime = Date.parse(entry.timestamp);
  return {
    ...searchIdentity(entry),
    identity_index_version: 1,
    ...(Number.isFinite(eventTime) ? {event_time_ms: eventTime} : {}),
  };
}

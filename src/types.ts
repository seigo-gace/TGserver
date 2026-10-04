export type Severity = "error" | "warn" | "info" | "debug" | "trace";

export const SEVERITIES: Severity[] = ["error", "warn", "info", "debug", "trace"];

export const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0, warn: 1, info: 2, debug: 3, trace: 4,
};

export interface LogEntry {
  project_id: string;
  severity: Severity;
  message: string;
  hint?: string;
  /** Legacy compatibility alias. This remains the event time. */
  timestamp: string;
  /** Actual event occurrence time. */
  event_timestamp: string;
  /** TGserver acceptance time, assigned by TGserver rather than trusted from the producer. */
  ingested_at: string;
}

export interface RoutingDestination {
  chatId: string;
  topicId: number;
  topicName: string;
}

export interface LogDocument {
  event_id?: string;
  event_type?: string;
  source_surface?: string;
  source_instance?: string;
  session_id?: string;
  repository?: string;
  id: string;          // = hash（primaryKey）
  project_id: string;
  severity: Severity;
  message: string;
  /** Legacy compatibility alias; same value as event_timestamp for new documents. */
  timestamp: string;
  event_timestamp: string;
  ingested_at: string;
  /** Rule-based inner failure marker; independent from outer severity. */
  audit_failure: boolean;
  hash: string;
  /** Legacy singular correlation, retained for readers that already know it. */
  telegram_message_id?: number;
  /** A batch may span multiple Telegram messages. */
  telegram_message_ids?: number[];
  telegram_correlation_scope?: "batch";
}

export type IngestResult =
  | { status: "accepted"; hash: string }
  | { status: "duplicate"; hash: string }
  | { status: "rejected"; reason: string };

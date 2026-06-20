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
  timestamp: string; // ISO8601（sanitizerで必ず補完）
}

export interface RoutingDestination {
  chatId: string;
  topicId: number;
  topicName: string;
}

export interface LogDocument {
  id: string;          // = hash（primaryKey）
  project_id: string;
  severity: Severity;
  message: string;
  timestamp: string;
  hash: string;
  telegram_message_id?: number;
}

export type IngestResult =
  | { status: "accepted"; hash: string }
  | { status: "duplicate"; hash: string }
  | { status: "rejected"; reason: string };

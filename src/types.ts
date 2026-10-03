export type Severity = "error" | "warn" | "info" | "debug" | "trace";

export const SEVERITIES: Severity[] = ["error", "warn", "info", "debug", "trace"];

export const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0, warn: 1, info: 2, debug: 3, trace: 4,
};

export interface LogMetadata {
  source?: string;
  repo?: string;
  branch?: string;
  workflow?: string;
  run_id?: string;
  module?: string;
}

export interface LogEntry extends LogMetadata {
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

export interface LogDocument extends LogMetadata {
  id: string;          // = hash（primaryKey）
  project_id: string;
  severity: Severity;
  message: string;
  timestamp: string;
  hash: string;
  telegram_message_id?: number;
}

export interface LogSearchOptions extends LogMetadata {
  project_id?: string;
  severity?: Severity;
  from?: string;
  to?: string;
}

export type IngestResult =
  | { status: "accepted"; hash: string }
  | { status: "duplicate"; hash: string }
  | { status: "rejected"; reason: string };

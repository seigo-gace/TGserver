export type Severity = "error" | "warn" | "info" | "debug" | "trace";

export const SEVERITIES: Severity[] = ["error", "warn", "info", "debug", "trace"];

export const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0, warn: 1, info: 2, debug: 3, trace: 4,
};

export const LOG_METADATA_FIELDS = [
  "source",
  "repo",
  "branch",
  "workflow",
  "run_id",
  "module",
] as const;

export type LogMetadataField = (typeof LOG_METADATA_FIELDS)[number];
export type LogMetadata = Partial<Record<LogMetadataField, string>>;

export interface LogEntry {
  project_id: string;
  severity: Severity;
  message: string;
  hint?: string;
  timestamp: string; // ISO8601（sanitizerで必ず補完）
  metadata?: LogMetadata;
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
  source?: string;
  repo?: string;
  branch?: string;
  workflow?: string;
  run_id?: string;
  module?: string;
  telegram_message_id?: number;
}

export type IngestResult =
  | { status: "accepted"; hash: string }
  | { status: "duplicate"; hash: string }
  | { status: "rejected"; reason: string };

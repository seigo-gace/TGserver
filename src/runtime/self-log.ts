import { IngestResult, LogEntry, Severity } from "../types";

export type TgserverSelfEvent =
  | "ingest_accepted"
  | "ingest_duplicate"
  | "indexer_failed"
  | "routing_skipped"
  | "telegram_delivery_failed"
  | "runtime_started"
  | "runtime_fatal"
  | "upstream_failure"
  | "storage_operation_failed";

export interface TgserverSelfLogMetadata {
  sourceProjectId?: string;
  code?: string;
}

export interface TgserverSelfLogInput extends TgserverSelfLogMetadata {
  severity: Severity;
  event: TgserverSelfEvent;
  timestamp?: string;
}

export interface TgserverSelfLogRecord {
  project_id: "P001";
  severity: Severity;
  message: string;
  hint: "tgserver-runtime";
  timestamp: string;
}

type SelfLogTransport = (record: TgserverSelfLogRecord) => Promise<IngestResult>;
type LocalWarning = (message: string) => void;

const PROJECT_ID = "P001" as const;
const HINT = "tgserver-runtime" as const;
const DEFAULT_QUEUE_LIMIT = 256;
const INGEST_EVENTS: ReadonlySet<TgserverSelfEvent> = new Set([
  "ingest_accepted",
  "ingest_duplicate",
  "indexer_failed",
  "routing_skipped",
  "telegram_delivery_failed",
]);

function safeProjectId(value: string | undefined): string | undefined {
  return value && /^P\d+$/.test(value) ? value : undefined;
}

function safeCode(value: string | undefined): string | undefined {
  return value && /^[A-Z0-9_:-]{1,64}$/.test(value) ? value : undefined;
}

function eventTime(value: string | undefined): string {
  if (!value) return new Date().toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function componentFor(event: TgserverSelfEvent): "tgserver-ingest" | "tgserver-runtime" {
  return INGEST_EVENTS.has(event) ? "tgserver-ingest" : "tgserver-runtime";
}

export function buildTgserverSelfLog(input: TgserverSelfLogInput): TgserverSelfLogRecord {
  const message: Record<string, string> = {
    event: input.event,
    component: componentFor(input.event),
  };
  const sourceProjectId = safeProjectId(input.sourceProjectId);
  const code = safeCode(input.code);
  if (sourceProjectId) message.source_project_id = sourceProjectId;
  if (code) message.code = code;

  return {
    project_id: PROJECT_ID,
    severity: input.severity,
    message: JSON.stringify(message),
    hint: HINT,
    timestamp: eventTime(input.timestamp),
  };
}

export function isTgserverSelfLog(entry: Pick<LogEntry, "project_id" | "hint">): boolean {
  return entry.project_id === PROJECT_ID && entry.hint === HINT;
}

export class TgserverSelfLogger {
  private readonly queue: TgserverSelfLogRecord[] = [];
  private draining: Promise<void> | null = null;

  constructor(
    private readonly transport: SelfLogTransport,
    private readonly queueLimit = DEFAULT_QUEUE_LIMIT,
    private readonly localWarning: LocalWarning = (message) => console.warn(message),
  ) {
    if (!Number.isSafeInteger(queueLimit) || queueLimit < 1) {
      throw new Error("self-log queueLimit must be an integer >= 1");
    }
  }

  info(event: TgserverSelfEvent, metadata: TgserverSelfLogMetadata = {}): void {
    this.emit("info", event, metadata);
  }

  warn(event: TgserverSelfEvent, metadata: TgserverSelfLogMetadata = {}): void {
    this.emit("warn", event, metadata);
  }

  error(event: TgserverSelfEvent, metadata: TgserverSelfLogMetadata = {}): void {
    this.emit("error", event, metadata);
  }

  async flush(): Promise<void> {
    this.startDrain();
    if (this.draining) await this.draining;
  }

  private emit(severity: Severity, event: TgserverSelfEvent, metadata: TgserverSelfLogMetadata): void {
    if (this.queue.length >= this.queueLimit) {
      this.queue.shift();
      this.warnLocal("[self-log] P001 queue full; dropped oldest runtime event");
    }
    this.queue.push(buildTgserverSelfLog({ severity, event, ...metadata }));
    this.startDrain();
  }

  private startDrain(): void {
    if (this.draining || this.queue.length === 0) return;
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.queue.length > 0) this.startDrain();
    });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const record = this.queue.shift();
      if (!record) continue;
      try {
        const result = await this.transport(record);
        if (result.status === "rejected") {
          this.warnLocal("[self-log] P001 ingest rejected; kept local only");
        }
      } catch {
        this.warnLocal("[self-log] P001 ingest failed; kept local only");
      }
    }
  }

  private warnLocal(message: string): void {
    try {
      this.localWarning(message);
    } catch {
      // The fallback must never break the TGserver runtime path.
    }
  }
}

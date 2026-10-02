import { SEVERITIES, Severity } from "../types";

export type VNextEventEntry = {
  severity: Severity;
  message: string;
  timestamp: string;
  hint?: string;
};

export type VNextEventDocument = {
  id: string;
  tenant_id: string;
  namespace_id: string;
  route_key: string;
  severity: Severity;
  message: string;
  timestamp: string;
  hash: string;
  telegram_message_id?: number;
};

export class VNextEventValidationError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextEventValidationError";
  }
}

export function normalizeVNextEventEntry(value: unknown): VNextEventEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new VNextEventValidationError("EVENT_INVALID");
  }
  const input = value as Record<string, unknown>;
  const severity = typeof input.severity === "string" ? input.severity : "";
  if (!SEVERITIES.includes(severity as Severity)) {
    throw new VNextEventValidationError("EVENT_SEVERITY_INVALID");
  }
  if (typeof input.message !== "string" || input.message.length === 0) {
    throw new VNextEventValidationError("EVENT_MESSAGE_REQUIRED");
  }
  let timestamp: string;
  if (typeof input.timestamp !== "string" || !input.timestamp.trim()) {
    throw new VNextEventValidationError("EVENT_TIMESTAMP_REQUIRED");
  }
  const parsed = new Date(input.timestamp);
  if (Number.isNaN(parsed.getTime())) {
    throw new VNextEventValidationError("EVENT_TIMESTAMP_INVALID");
  }
  timestamp = parsed.toISOString();
  if (input.hint !== undefined && typeof input.hint !== "string") {
    throw new VNextEventValidationError("EVENT_HINT_INVALID");
  }
  return {
    severity: severity as Severity,
    message: input.message,
    timestamp,
    ...(input.hint === undefined ? {} : { hint: input.hint }),
  };
}

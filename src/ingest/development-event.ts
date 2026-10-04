/** Canonical Development Event v1. Vendored consumers must preserve this contract. */
export const DEVELOPMENT_SCHEMA = "gace.development.event.v1";
export const DEVELOPMENT_EVENT_TYPES = [
  "SESSION_START", "MASTER_INSTRUCTION", "ACTIVE", "FOUND", "TOOL_EXECUTION",
  "COMMAND_EXECUTION", "MUTATION", "TEST_RESULT", "FAILED", "BLOCKER", "REPLAN",
  "WAITING", "PARALLEL", "APPROVAL_BOUNDARY", "NEXT_GATE", "CHECKPOINT",
  "SESSION_END", "KNOWLEDGE_CANDIDATE",
] as const;
export interface DevelopmentEvent {
  schema: typeof DEVELOPMENT_SCHEMA;
  event_id: string;
  occurred_at: string;
  source_surface: "chat" | "work" | "kb" | "cursor" | "codex" | "runtime";
  source_instance: string;
  session_id: string;
  turn_id: string | null;
  change_unit_id: string | null;
  project: { repository: string; stream: string };
  event_type: typeof DEVELOPMENT_EVENT_TYPES[number];
  severity: "error" | "warn" | "info" | "debug" | "trace";
  summary: string;
  details: Record<string, unknown>;
  evidence: Array<{ kind: string; ref: string; state: string }>;
  privacy: { redacted: true; contains_internal_reasoning: false };
  gates?: Record<string, unknown>;
}

const secretKey = /(authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key|credential)/i;
const forbiddenKey = /^(analysis|reasoning|chain[_-]?of[_-]?thought|internal_reasoning)$/i;

/** Redact before any persistence. No truncation of event data. */
export function redactDevelopment(value: unknown): unknown {
  if (typeof value === "string") return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "<REDACTED_PRIVATE_KEY>")
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, "<REDACTED_TELEGRAM_TOKEN>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer <REDACTED>")
    .replace(/\b(?:ghp_|github_pat_|whsec_)[A-Za-z0-9_]+/g, "<REDACTED>")
    .replace(/((?:api[_-]?key|token|password|passwd|secret|private[_-]?key|credential)["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, "$1<REDACTED>");
  if (Array.isArray(value)) return value.map(redactDevelopment);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (forbiddenKey.test(key)) throw new Error("INTERNAL_REASONING_FORBIDDEN");
      return [key, secretKey.test(key) ? "<REDACTED>" : redactDevelopment(item)];
    }),
  );
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error("UNKNOWN_EVENT_FIELD");
}
function text(value: unknown, max = 256): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
}
export function validateDevelopmentEvent(value: unknown): DevelopmentEvent {
  if (!record(value)) throw new Error("INVALID_EVENT");
  keys(value, ["schema", "event_id", "occurred_at", "source_surface", "source_instance", "session_id", "turn_id", "change_unit_id", "project", "event_type", "severity", "summary", "details", "evidence", "privacy", "gates"]);
  if (value.schema !== DEVELOPMENT_SCHEMA || !text(value.event_id, 128) || !/^[A-Za-z0-9_.:-]+$/.test(value.event_id)) throw new Error("INVALID_EVENT_ID_OR_SCHEMA");
  if (!text(value.occurred_at, 40) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value.occurred_at) || !Number.isFinite(Date.parse(value.occurred_at))) throw new Error("INVALID_EVENT_TIME");
  if (!["chat", "work", "kb", "cursor", "codex", "runtime"].includes(String(value.source_surface))) throw new Error("INVALID_SURFACE");
  if (!text(value.source_instance) || !text(value.session_id)) throw new Error("INVALID_SOURCE_OR_SESSION");
  if (![value.turn_id, value.change_unit_id].every(v => v === null || text(v))) throw new Error("INVALID_EVENT_CONTEXT");
  if (!record(value.project)) throw new Error("INVALID_PROJECT");
  keys(value.project, ["repository", "stream"]);
  if (!text(value.project.repository) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.project.repository) || !text(value.project.stream)) throw new Error("INVALID_PROJECT");
  if (!DEVELOPMENT_EVENT_TYPES.includes(value.event_type as DevelopmentEvent["event_type"]) || !["error", "warn", "info", "debug", "trace"].includes(String(value.severity))) throw new Error("INVALID_EVENT_TYPE_OR_SEVERITY");
  if (!text(value.summary, 2000) || !record(value.details) || (value.gates !== undefined && !record(value.gates))) throw new Error("INVALID_EVENT_DETAILS");
  if (!Array.isArray(value.evidence) || value.evidence.length > 100) throw new Error("INVALID_EVIDENCE");
  for (const e of value.evidence) {
    if (!record(e)) throw new Error("INVALID_EVIDENCE");
    keys(e, ["kind", "ref", "state"]);
    if (!text(e.kind) || !text(e.ref, 2048) || !text(e.state)) throw new Error("INVALID_EVIDENCE");
  }
  if (!record(value.privacy)) throw new Error("INVALID_PRIVACY");
  keys(value.privacy, ["redacted", "contains_internal_reasoning"]);
  if (value.privacy.redacted !== true || value.privacy.contains_internal_reasoning !== false) throw new Error("INVALID_PRIVACY");
  const clean = redactDevelopment(value);
  if (JSON.stringify(clean) !== JSON.stringify(value)) throw new Error("EVENT_NOT_REDACTED");
  return value as unknown as DevelopmentEvent;
}

/** Stable key order so retry/content comparison does not depend on JSON insertion order. */
export function canonicalJson(value: unknown): string {
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || (typeof value === "number" && !Number.isFinite(value))) throw new Error("INVALID_JSON_VALUE");
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

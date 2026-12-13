import * as fs from "fs";
import { createHash, randomUUID } from "crypto";
import type { IngestResult, Severity } from "../types";

const SCHEMA = "gace.development.event.v1" as const;
const EVENT_ID = /^[a-f0-9]{64}$/;
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/;
const UTC_RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/;
const MAX_SUMMARY_CHARS = 4000;
const MAX_EVIDENCE_ITEMS = 20;
const CLAIM_TTL_MS = 5 * 60 * 1000;

const SOURCE_SURFACES = [
  "chat", "work", "codex", "cursor", "server_ai", "master_pc", "github_actions", "runtime",
] as const;
const EVENT_TYPES = [
  "SESSION_START", "MASTER_INSTRUCTION", "FOUND", "FAILED", "BLOCKER", "REPLAN", "MUTATION",
  "TEST_RESULT", "COMMIT", "PUSH", "PR_UPDATE", "CI_RESULT", "APPROVAL_BOUNDARY", "DEPLOY",
  "RUNTIME_VERIFY", "SESSION_END", "HANDOFF",
] as const;
const OUTCOMES = [
  "PASS", "FAIL", "BLOCKED", "NOT_RUN", "NOT_VERIFIED", "OBSERVED", "UNKNOWN", "N_A",
] as const;
const SEVERITIES = ["error", "warn", "info", "debug", "trace"] as const satisfies readonly Severity[];
const ALLOWED_TOP_LEVEL = new Set([
  "schema", "event_id", "occurred_at", "source_surface", "session_id", "sequence", "project", "log_domain",
  "event_type", "severity", "summary", "outcome", "privacy", "parent_event_id", "source_instance", "task_issue",
  "branch", "commit_sha", "pr_number", "workflow_run_id", "artifact_id", "environment", "evidence", "policy", "request_id",
]);

export interface CanonicalDevelopmentEvent {
  schema: typeof SCHEMA;
  event_id: string;
  occurred_at: string;
  source_surface: typeof SOURCE_SURFACES[number];
  session_id: string;
  sequence: number;
  project: { repository: string; stream: string };
  log_domain: "development";
  event_type: typeof EVENT_TYPES[number];
  severity: Severity;
  summary: string;
  outcome: typeof OUTCOMES[number];
  privacy: { redacted: boolean };
  parent_event_id?: string;
  request_id?: string;
  source_instance?: unknown;
  task_issue?: unknown;
  branch?: unknown;
  commit_sha?: unknown;
  pr_number?: unknown;
  workflow_run_id?: unknown;
  artifact_id?: unknown;
  environment?: unknown;
  evidence?: unknown[];
  policy?: { kernel_version?: unknown };
}

export interface DevelopmentProjectMap {
  schema_version: number;
  generation?: string;
  repos: Record<string, Record<string, string>>;
}

export interface DevelopmentEventRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  del(key: string): Promise<number>;
}

interface LegacyPipeline {
  ingest(raw: unknown, options?: { requireRawDelivery?: boolean }): Promise<IngestResult>;
}

export class DevelopmentEventError extends Error {
  constructor(public readonly status: number, public readonly code: string, message = code) {
    super(message);
    this.name = "DevelopmentEventError";
  }
}

function fail(code: string, status = 422): never {
  throw new DevelopmentEventError(status, code);
}

function record(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(code);
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0) fail(code);
  return value;
}

function enumString<T extends readonly string[]>(value: unknown, allowed: T, code: string): T[number] {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) fail(code);
  return value as T[number];
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: Set<string>, code: string): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${code}:${key}`);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object") {
    const input = value as Record<string, unknown>;
    const keys = Object.keys(input).filter((key) => input[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(input[key])}`).join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) fail("UNSERIALIZABLE_EVENT", 400);
  return encoded;
}

export function computeDevelopmentEventId(input: Pick<CanonicalDevelopmentEvent,
  "schema" | "source_surface" | "project" | "session_id" | "sequence">): string {
  const canonical = [
    input.schema,
    input.source_surface,
    input.project.repository,
    input.project.stream,
    input.session_id,
    String(input.sequence),
  ].join("\n");
  return sha256(canonical);
}

export function validateDevelopmentEvent(raw: unknown): CanonicalDevelopmentEvent {
  const root = record(raw, "INVALID_EVENT_OBJECT");
  assertOnlyKeys(root, ALLOWED_TOP_LEVEL, "UNKNOWN_EVENT_FIELD");

  if (root.schema !== SCHEMA) fail("INVALID_SCHEMA");
  const eventId = requiredString(root.event_id, "EVENT_ID_REQUIRED");
  if (!EVENT_ID.test(eventId)) fail("INVALID_EVENT_ID");

  const occurredAt = requiredString(root.occurred_at, "OCCURRED_AT_REQUIRED");
  if (!UTC_RFC3339.test(occurredAt) || Number.isNaN(Date.parse(occurredAt))) fail("INVALID_OCCURRED_AT");

  const sourceSurface = enumString(root.source_surface, SOURCE_SURFACES, "INVALID_SOURCE_SURFACE");
  const sessionId = requiredString(root.session_id, "SESSION_ID_REQUIRED");
  if (/[\r\n]/.test(sessionId)) fail("INVALID_SESSION_ID");

  if (!Number.isSafeInteger(root.sequence) || Number(root.sequence) < 1) fail("INVALID_SEQUENCE");
  const sequence = Number(root.sequence);

  const project = record(root.project, "INVALID_PROJECT");
  assertOnlyKeys(project, new Set(["repository", "stream"]), "UNKNOWN_PROJECT_FIELD");
  const repository = requiredString(project.repository, "PROJECT_REPOSITORY_REQUIRED");
  if (!REPOSITORY.test(repository)) fail("INVALID_PROJECT_REPOSITORY");
  const stream = requiredString(project.stream, "PROJECT_STREAM_REQUIRED");
  if (/[\r\n]/.test(stream)) fail("INVALID_PROJECT_STREAM");

  if (root.log_domain !== "development") fail("INVALID_LOG_DOMAIN");
  const eventType = enumString(root.event_type, EVENT_TYPES, "INVALID_EVENT_TYPE");
  const severity = enumString(root.severity, SEVERITIES, "INVALID_SEVERITY") as Severity;
  const summary = requiredString(root.summary, "SUMMARY_REQUIRED");
  if (summary.length > MAX_SUMMARY_CHARS) fail("SUMMARY_TOO_LARGE", 413);
  const outcome = enumString(root.outcome, OUTCOMES, "INVALID_OUTCOME");

  const privacy = record(root.privacy, "INVALID_PRIVACY");
  assertOnlyKeys(privacy, new Set(["redacted"]), "UNKNOWN_PRIVACY_FIELD");
  if (typeof privacy.redacted !== "boolean") fail("INVALID_PRIVACY_REDACTED");

  if (root.request_id !== undefined && (typeof root.request_id !== "string" || !/^req_[a-f0-9]{24}$/.test(root.request_id))) {
    fail("INVALID_REQUEST_ID");
  }
  if (root.parent_event_id !== undefined && (typeof root.parent_event_id !== "string" || !EVENT_ID.test(root.parent_event_id))) {
    fail("INVALID_PARENT_EVENT_ID");
  }
  if (root.evidence !== undefined && (!Array.isArray(root.evidence) || root.evidence.length > MAX_EVIDENCE_ITEMS)) {
    fail("INVALID_EVIDENCE", Array.isArray(root.evidence) ? 413 : 422);
  }
  if (root.policy !== undefined) {
    const policy = record(root.policy, "INVALID_POLICY");
    assertOnlyKeys(policy, new Set(["kernel_version"]), "UNKNOWN_POLICY_FIELD");
  }

  const event: CanonicalDevelopmentEvent = {
    ...(root as unknown as CanonicalDevelopmentEvent),
    schema: SCHEMA,
    event_id: eventId,
    occurred_at: occurredAt,
    source_surface: sourceSurface,
    session_id: sessionId,
    sequence,
    project: { repository, stream },
    log_domain: "development",
    event_type: eventType,
    severity,
    summary,
    outcome,
    privacy: { redacted: privacy.redacted as boolean },
  };

  if (computeDevelopmentEventId(event) !== event.event_id) fail("EVENT_ID_MISMATCH", 409);
  return event;
}

export function loadDevelopmentProjectMap(path = ".github/tgserver-zero-project-map.json"): DevelopmentProjectMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    fail("PROJECT_MAP_UNAVAILABLE", 503);
  }
  const root = record(parsed, "PROJECT_MAP_INVALID");
  if (root.schema_version !== 1 || typeof root.repos !== "object" || root.repos === null || Array.isArray(root.repos)) {
    fail("PROJECT_MAP_INVALID", 503);
  }
  return root as unknown as DevelopmentProjectMap;
}

export function resolveDevelopmentProjectId(
  event: CanonicalDevelopmentEvent,
  projectMap: DevelopmentProjectMap,
  projectExists: (projectId: string) => boolean,
): string {
  const repoMap = projectMap.repos[event.project.repository];
  if (!repoMap) fail("UNREGISTERED_REPOSITORY");
  const projectId = repoMap[event.project.stream];
  if (!projectId) fail("UNREGISTERED_STREAM");
  if (!/^P\d+$/.test(projectId)) fail("INVALID_PROJECT_MAP", 503);
  if (!projectExists(projectId)) fail("PROJECT_MAP_REGISTRY_MISMATCH", 503);
  return projectId;
}

export function toLegacyLog(event: CanonicalDevelopmentEvent, projectId: string): Record<string, unknown> {
  return {
    project_id: projectId,
    severity: event.severity,
    message: JSON.stringify({ text: event.summary, gace_development_event: event }),
    hint: "gace-development-event",
    event_timestamp: event.occurred_at,
  };
}

export class DevelopmentEventIngress {
  constructor(
    private readonly pipeline: LegacyPipeline,
    private readonly redis: DevelopmentEventRedis,
    private readonly projectMap: DevelopmentProjectMap,
    private readonly projectExists: (projectId: string) => boolean,
    private readonly dedupWindowMs: number,
  ) {}

  async ingest(raw: unknown): Promise<{
    status: "accepted" | "duplicate";
    event_id: string;
    project_id: string;
    legacy_status?: IngestResult["status"];
  }> {
    const event = validateDevelopmentEvent(raw);
    const projectId = resolveDevelopmentProjectId(event, this.projectMap, this.projectExists);
    const digest = sha256(stableJson(event));
    const key = `gace:development:event:v1:${event.event_id}`;

    const existing = await this.redis.get(key);
    const existingResult = this.resolveExisting(existing, digest, event.event_id, projectId);
    if (existingResult) return existingResult;

    const claimId = randomUUID();
    const pending = `pending:${digest}:${claimId}`;
    const claimed = await this.redis.set(key, pending, "PX", CLAIM_TTL_MS, "NX");
    if (claimed !== "OK") {
      const raced = await this.redis.get(key);
      const racedResult = this.resolveExisting(raced, digest, event.event_id, projectId);
      if (racedResult) return racedResult;
      fail("EVENT_DEDUP_STATE_RACE", 503);
    }

    let result: IngestResult;
    try {
      result = await this.pipeline.ingest(toLegacyLog(event, projectId), { requireRawDelivery: true });
    } catch (error) {
      await this.releaseClaim(key, pending);
      throw error;
    }

    if (result.status === "rejected") {
      await this.releaseClaim(key, pending);
      throw new DevelopmentEventError(502, "LEGACY_INGEST_REJECTED", result.reason);
    }

    // Mark event_id complete only after the new canonical lane has raw Telegram delivery proof.
    // Legacy /ingest keeps its existing non-blocking semantics; this stricter option is internal-only.
    await this.redis.set(key, `done:${digest}`, "PX", this.dedupWindowMs);
    return {
      status: result.status === "duplicate" ? "duplicate" : "accepted",
      event_id: event.event_id,
      project_id: projectId,
      legacy_status: result.status,
    };
  }

  private resolveExisting(
    value: string | null,
    digest: string,
    eventId: string,
    projectId: string,
  ): { status: "duplicate"; event_id: string; project_id: string } | null {
    if (!value) return null;
    const [state, storedDigest] = value.split(":", 3);
    if ((state !== "pending" && state !== "done") || !EVENT_ID.test(storedDigest ?? "")) {
      fail("EVENT_DEDUP_STATE_INVALID", 503);
    }
    if (storedDigest !== digest) fail("EVENT_ID_PAYLOAD_CONFLICT", 409);
    if (state === "pending") fail("EVENT_IN_PROGRESS", 409);
    return { status: "duplicate", event_id: eventId, project_id: projectId };
  }

  private async releaseClaim(key: string, pending: string): Promise<void> {
    if (await this.redis.get(key) === pending) await this.redis.del(key);
  }
}

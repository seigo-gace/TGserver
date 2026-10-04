import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { canonicalJson, DevelopmentEvent, validateDevelopmentEvent } from "./development-event";
import type { LogDocument, LogEntry, RoutingDestination } from "../types";
import { containsAuditFailure } from "./classifier";

export interface DevelopmentPorts {
  resolve(project: string, severity: LogEntry["severity"]): RoutingDestination;
  send(entry: LogEntry, destination: RoutingDestination): Promise<number[]>;
  index(document: LogDocument): Promise<void>;
}
interface Checkpoint {
  event: DevelopmentEvent;
  project_id: string;
  ingested_at: string;
  message_ids: number[];
  indexed: boolean;
}

/** Recovery checkpoints, not another raw-log authority. Telegram remains raw authority. */
export class DevelopmentIngest {
  private active = new Map<string, Promise<Record<string, unknown>>>();
  constructor(private dir: string, private projects: Record<string, Record<string, string>>, private ports: DevelopmentPorts) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  ingest(value: unknown): Promise<Record<string, unknown>> {
    const event = validateDevelopmentEvent(value);
    const project = this.projects[event.project.repository]?.[event.project.stream];
    if (!project) throw new Error("UNKNOWN_PROJECT_MAPPING");
    const key = createHash("sha256").update(`${event.project.repository}|${event.project.stream}|${event.source_instance}|${event.event_id}`).digest("hex");
    const prior = this.active.get(key);
    if (prior) return prior.then(() => this.ingest(event));
    const task = this.persist(key, project, event);
    this.active.set(key, task);
    void task.finally(() => { if (this.active.get(key) === task) this.active.delete(key); }).catch(() => {});
    return task;
  }
  private save(file: string, checkpoint: Checkpoint): void {
    const tmp = `${file}.tmp`;
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, canonicalJson(checkpoint)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    const directory = fs.openSync(this.dir, "r");
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  }
  private async persist(key: string, project: string, event: DevelopmentEvent): Promise<Record<string, unknown>> {
    const file = path.join(this.dir, `${key}.json`);
    // A second process sharing this checkpoint directory must retry rather than
    // overwrite an active writer. A crash leaves a fail-closed recovery lock.
    const lock = `${file}.lock`;
    let lockFd: number;
    try { lockFd = fs.openSync(lock, "wx", 0o600); }
    catch { throw new Error("DEVELOPMENT_CHECKPOINT_BUSY"); }
    try {
      fs.writeFileSync(lockFd, canonicalJson({ writer_pid: process.pid, created_at: new Date().toISOString() }));
      fs.fsyncSync(lockFd);
      let checkpoint: Checkpoint;
      let duplicate = false;
      if (fs.existsSync(file)) {
        try { checkpoint = JSON.parse(fs.readFileSync(file, "utf8")); }
        catch { throw new Error("DEVELOPMENT_CHECKPOINT_INVALID"); }
        if (typeof checkpoint.indexed !== "boolean" || typeof checkpoint.ingested_at !== "string" || !Number.isFinite(Date.parse(checkpoint.ingested_at))
          || !Array.isArray(checkpoint.message_ids) || !checkpoint.message_ids.every(id => Number.isSafeInteger(id) && id > 0)
          || (checkpoint.indexed && checkpoint.message_ids.length === 0)) throw new Error("DEVELOPMENT_CHECKPOINT_INVALID");
        if (canonicalJson(checkpoint.event) !== canonicalJson(event) || checkpoint.project_id !== project) throw new Error("EVENT_ID_CONFLICT");
        duplicate = checkpoint.indexed;
      } else {
        checkpoint = { event, project_id: project, ingested_at: new Date().toISOString(), message_ids: [], indexed: false };
        // Check route before creating a checkpoint. Unknown/unprovisioned topics never ACK.
        this.ports.resolve(project, event.severity);
        this.save(file, checkpoint);
      }
      const entry: LogEntry = {
        project_id: project, severity: event.severity,
        // Preserve canonical JSON in Telegram as well as Meili. No `text` shortcut here.
        message: canonicalJson({ ...event, ingested_at: checkpoint.ingested_at }),
        timestamp: event.occurred_at, event_timestamp: event.occurred_at, ingested_at: checkpoint.ingested_at,
      };
      if (!checkpoint.message_ids.length) {
        checkpoint.message_ids = await this.ports.send(entry, this.ports.resolve(project, event.severity));
        if (!checkpoint.message_ids.length || !checkpoint.message_ids.every(id => Number.isSafeInteger(id) && id > 0)) throw new Error("TELEGRAM_RECEIPT_MISSING");
        this.save(file, checkpoint);
      }
      if (!checkpoint.indexed) {
        await this.ports.index({
          id: key, hash: key, ...entry, audit_failure: containsAuditFailure(entry.message),
          event_id: event.event_id, event_type: event.event_type, source_surface: event.source_surface,
          source_instance: event.source_instance, session_id: event.session_id, repository: event.project.repository,
          telegram_message_id: checkpoint.message_ids[0], telegram_message_ids: checkpoint.message_ids,
          telegram_correlation_scope: "batch",
        });
        checkpoint.indexed = true;
        this.save(file, checkpoint);
      }
      return { status: duplicate ? "duplicate" : "accepted", event_id: event.event_id, hash: key, project_id: project,
        occurred_at: event.occurred_at, ingested_at: checkpoint.ingested_at, telegram: "CONFIRMED", index: "CONFIRMED", telegram_message_ids: checkpoint.message_ids };
    } finally {
      fs.closeSync(lockFd);
      fs.unlinkSync(lock);
    }
  }
}

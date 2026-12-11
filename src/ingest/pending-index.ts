import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { LogDocument } from "../types";
import { assertIndexTaskSucceeded } from "./search-identity";

interface PendingBatch {
  version: 1;
  documents: LogDocument[];
  task_uid?: number;
}

export interface IndexTaskAdapter {
  submit(documents: LogDocument[]): Promise<number>;
  wait(uid: number): Promise<{ status: string }>;
}

// This is temporary work in the existing private .tgs-state volume,
// not a second log authority. Never send to Telegram from this queue.
export class PendingIndexQueue {
  private draining?: Promise<void>;
  constructor(
    private readonly dir: string,
    private readonly adapter: IndexTaskAdapter,
    private readonly warn: (message: string) => void = console.warn,
  ) {}

  async initialize(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  async enqueue(documents: LogDocument[]): Promise<void> {
    if (!documents.length) return;
    await this.initialize();
    const name = Date.now().toString().padStart(16, "0") + "-" + randomUUID() + ".json";
    await this.save(name, { version: 1, documents });
  }

  private async save(name: string, job: PendingBatch): Promise<void> {
    const temp = path.join(this.dir, "." + randomUUID() + ".tmp");
    try {
      const file = await fs.open(temp, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(job));
        await file.sync();
      } finally {
        await file.close();
      }
      await fs.rename(temp, path.join(this.dir, name));
      await this.syncDirectory();
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  private async syncDirectory(): Promise<void> {
    const handle = await fs.open(this.dir, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  }

  private async names(): Promise<string[]> {
    return (await fs.readdir(this.dir)).filter(n => /^\d{16}-[a-f0-9-]{36}\.json$/.test(n)).sort();
  }

  async pendingCount(): Promise<number | null> {
    try { return (await this.names()).length; }
    catch { return null; }
  }

  drain(): Promise<void> {
    if (!this.draining) {
      const work = this.drainOnce().catch(() => this.warn("[indexer] pending recovery scan failed"));
      this.draining = work;
      void work.finally(() => { if (this.draining === work) this.draining = undefined; });
    }
    return this.draining;
  }

  private async drainOnce(): Promise<void> {
    for (const name of (await this.names()).slice(0, 20)) {
      let job: PendingBatch;
      try {
        job = JSON.parse(await fs.readFile(path.join(this.dir, name), "utf8")) as PendingBatch;
        if (job.version !== 1 || !Array.isArray(job.documents) || !job.documents.length ||
            job.documents.some(doc => !/^[a-f0-9]{16}$/.test(doc.id) || doc.id !== doc.hash) ||
            (job.task_uid !== undefined && (!Number.isSafeInteger(job.task_uid) || job.task_uid < 0))) {
          throw new Error("INVALID_PENDING_INDEX_BATCH");
        }
      } catch {
        this.warn("[indexer] invalid pending index batch retained for inspection");
        continue;
      }
      try {
        if (job.task_uid === undefined) {
          const uid = await this.adapter.submit(job.documents);
          if (!Number.isSafeInteger(uid) || uid < 0) throw new Error("INVALID_INDEX_TASK_UID");
          job.task_uid = uid;
          await this.save(name, job);
        }
        const task = await this.adapter.wait(job.task_uid);
        if (task.status === "failed" || task.status === "canceled") {
          delete job.task_uid;
          await this.save(name, job);
        }
        assertIndexTaskSucceeded(task);
        await fs.unlink(path.join(this.dir, name));
        await this.syncDirectory();
      } catch (error) {
        // A timed out task is not re-enqueued. Resume the same UID.
        // If the index instance no longer knows the task, retry the same docs.
        if ((error as { code?: string })?.code === "task_not_found") {
          delete job.task_uid;
          await this.save(name, job);
        }
        this.warn("[indexer] pending correlation retained; retry scheduled");
        break;
      }
    }
  }
}

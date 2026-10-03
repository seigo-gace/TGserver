import { VNextManifestChunk } from "../storage/vnext-object-manifest";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import {
  PostgresObjectReplicaRepairQueue,
  ReplicaRepairCandidate,
} from "../storage/postgres-object-replica-repair-queue";

export type ReplicaRepairCertainty = "NOT_COMMITTED" | "AMBIGUOUS";

export class ReplicaPhysicalRepairError extends Error {
  constructor(
    public readonly code: string,
    public readonly certainty: ReplicaRepairCertainty,
  ) {
    super(code);
    this.name = "ReplicaPhysicalRepairError";
    if (!/^[A-Z][A-Z0-9_:-]{2,127}$/.test(code)) {
      throw new Error("REPLICA_PHYSICAL_REPAIR_CODE_INVALID");
    }
  }
}

export interface ReplicaPhysicalMaterializer {
  materialize(input: {
    replica: ReplicaRepairCandidate;
  }): Promise<readonly VNextManifestChunk[]>;
}

type RepairQueue = Pick<
  PostgresObjectReplicaRepairQueue,
  "listCandidates" | "claim" | "markRetryable" | "quarantine"
>;
type ReplicaLifecycle = Pick<PostgresVNextObjectReplicaStore, "stageChunks" | "markHealthy">;

export type ReplicaRepairWorkerOptions = {
  intervalMs: number;
  minimumDegradedAgeMs: number;
  batchLimit: number;
  now?: () => number;
};

export type ReplicaRepairCycleResult =
  | {
      status: "ran";
      cutoff: string;
      candidates: number;
      repaired: number;
      retryable: number;
      quarantined: number;
      skippedClaimed: number;
    }
  | { status: "skipped_busy" };

export class VNextReplicaRepairWorkerError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextReplicaRepairWorkerError";
  }
}

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new VNextReplicaRepairWorkerError(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new VNextReplicaRepairWorkerError(code);
  return value;
}

function failure(error: unknown): { code: string; certainty: ReplicaRepairCertainty } {
  if (error instanceof ReplicaPhysicalRepairError) {
    return { code: error.code, certainty: error.certainty };
  }
  return { code: "REPLICA_REPAIR_UNRESOLVED", certainty: "AMBIGUOUS" };
}

/**
 * Bounded replica repair worker.
 *
 * Correctness rules:
 * - claim is an atomic DEGRADED -> REPAIRING transition;
 * - concurrent workers cannot both materialize the same replica;
 * - only explicit NOT_COMMITTED evidence is automatically retryable;
 * - unknown/ambiguous physical outcomes are quarantined, never blindly copied;
 * - after physical materialization returns successfully, any metadata/integrity
 *   failure is quarantined because another copy may already exist physically;
 * - all timing/batch values are injected rather than guessed in Core.
 */
export class VNextReplicaRepairWorker {
  private readonly intervalMs: number;
  private readonly minimumDegradedAgeMs: number;
  private readonly batchLimit: number;
  private readonly now: () => number;
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly queue: RepairQueue,
    private readonly lifecycle: ReplicaLifecycle,
    private readonly materializer: ReplicaPhysicalMaterializer,
    options: ReplicaRepairWorkerOptions,
  ) {
    this.intervalMs = positiveInt(options.intervalMs, "REPLICA_REPAIR_INTERVAL_INVALID");
    this.minimumDegradedAgeMs = nonNegativeInt(
      options.minimumDegradedAgeMs,
      "REPLICA_REPAIR_MINIMUM_AGE_INVALID",
    );
    this.batchLimit = positiveInt(options.batchLimit, "REPLICA_REPAIR_BATCH_LIMIT_INVALID");
    this.now = options.now ?? Date.now;
  }

  async runCycle(): Promise<ReplicaRepairCycleResult> {
    if (this.busy) return { status: "skipped_busy" };
    this.busy = true;
    try {
      const nowMs = this.now();
      if (!Number.isFinite(nowMs) || nowMs <= 0) {
        throw new VNextReplicaRepairWorkerError("REPLICA_REPAIR_CLOCK_INVALID");
      }
      const cutoff = new Date(nowMs - this.minimumDegradedAgeMs).toISOString();
      const candidates = await this.queue.listCandidates({ limit: this.batchLimit, updatedBefore: cutoff });
      let repaired = 0;
      let retryable = 0;
      let quarantined = 0;
      let skippedClaimed = 0;

      for (const candidate of candidates) {
        const claimed = await this.queue.claim(candidate.replicaId);
        if (!claimed) {
          skippedClaimed++;
          continue;
        }

        let chunks: readonly VNextManifestChunk[];
        try {
          chunks = await this.materializer.materialize({ replica: claimed });
        } catch (error) {
          const outcome = failure(error);
          if (outcome.certainty === "NOT_COMMITTED") {
            await this.queue.markRetryable(claimed.replicaId, outcome.code);
            retryable++;
          } else {
            await this.queue.quarantine(claimed.replicaId, outcome.code);
            quarantined++;
          }
          continue;
        }

        try {
          await this.lifecycle.stageChunks(claimed.replicaId, chunks);
          await this.lifecycle.markHealthy(claimed.replicaId);
          repaired++;
        } catch {
          await this.queue.quarantine(claimed.replicaId, "REPLICA_REPAIR_METADATA_UNRESOLVED");
          quarantined++;
        }
      }

      return {
        status: "ran",
        cutoff,
        candidates: candidates.length,
        repaired,
        retryable,
        quarantined,
        skippedClaimed,
      };
    } finally {
      this.busy = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runCycle().catch(() => {
        // Runtime composition owns logs/metrics. A failed cycle does not create
        // an unbounded timer retry loop and the next scheduled cycle is bounded.
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

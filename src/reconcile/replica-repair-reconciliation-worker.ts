import {
  ReplicaRepairReconciler,
  ReplicaRepairReconcileResult,
} from "./replica-repair-reconciler";

export type ReplicaRepairReconciliationWorkerOptions = {
  intervalMs: number;
  minimumRepairingAgeMs: number;
  batchLimit: number;
  now?: () => number;
};

export type ReplicaRepairReconciliationCycleResult =
  | { status: "ran"; result: ReplicaRepairReconcileResult; cutoff: string }
  | { status: "skipped_busy" };

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(code);
  return value;
}

/** Bounded timer wrapper for evidence-only stale Replica reconciliation. */
export class ReplicaRepairReconciliationWorker {
  private readonly intervalMs: number;
  private readonly minimumRepairingAgeMs: number;
  private readonly batchLimit: number;
  private readonly now: () => number;
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly reconciler: Pick<ReplicaRepairReconciler, "runOnce">,
    options: ReplicaRepairReconciliationWorkerOptions,
  ) {
    this.intervalMs = positiveInt(options.intervalMs, "REPLICA_RECONCILE_INTERVAL_INVALID");
    this.minimumRepairingAgeMs = nonNegativeInt(
      options.minimumRepairingAgeMs,
      "REPLICA_RECONCILE_MINIMUM_AGE_INVALID",
    );
    this.batchLimit = positiveInt(options.batchLimit, "REPLICA_RECONCILE_BATCH_LIMIT_INVALID");
    this.now = options.now ?? Date.now;
  }

  async runCycle(): Promise<ReplicaRepairReconciliationCycleResult> {
    if (this.busy) return { status: "skipped_busy" };
    this.busy = true;
    try {
      const nowMs = this.now();
      if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error("REPLICA_RECONCILE_CLOCK_INVALID");
      const cutoff = new Date(nowMs - this.minimumRepairingAgeMs).toISOString();
      const result = await this.reconciler.runOnce({ updatedBefore: cutoff, limit: this.batchLimit });
      return { status: "ran", result, cutoff };
    } finally {
      this.busy = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runCycle().catch(() => {
        // Runtime composition owns metrics/logging; the bounded worker remains alive.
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

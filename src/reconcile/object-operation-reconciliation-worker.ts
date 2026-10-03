import {
  ObjectOperationReconcileResult,
  ObjectOperationReconciler,
} from "./object-operation-reconciler";

export type ObjectOperationReconciliationWorkerOptions = {
  intervalMs: number;
  minimumUncertainAgeMs: number;
  batchLimit: number;
  now?: () => number;
};

export type ObjectOperationReconciliationCycleResult =
  | { status: "ran"; result: ObjectOperationReconcileResult; cutoff: string }
  | { status: "skipped_busy" };

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(code);
  return value;
}

/** Bounded timer wrapper for evidence-only Native Object operation recovery. */
export class ObjectOperationReconciliationWorker {
  private readonly intervalMs: number;
  private readonly minimumUncertainAgeMs: number;
  private readonly batchLimit: number;
  private readonly now: () => number;
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly reconciler: Pick<ObjectOperationReconciler, "runOnce">,
    options: ObjectOperationReconciliationWorkerOptions,
  ) {
    this.intervalMs = positiveInt(options.intervalMs, "OBJECT_RECONCILE_INTERVAL_INVALID");
    this.minimumUncertainAgeMs = nonNegativeInt(
      options.minimumUncertainAgeMs,
      "OBJECT_RECONCILE_MINIMUM_AGE_INVALID",
    );
    this.batchLimit = positiveInt(options.batchLimit, "OBJECT_RECONCILE_BATCH_LIMIT_INVALID");
    this.now = options.now ?? Date.now;
  }

  async runCycle(): Promise<ObjectOperationReconciliationCycleResult> {
    if (this.busy) return { status: "skipped_busy" };
    this.busy = true;
    try {
      const nowMs = this.now();
      if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error("OBJECT_RECONCILE_CLOCK_INVALID");
      const cutoff = new Date(nowMs - this.minimumUncertainAgeMs).toISOString();
      const result = await this.reconciler.runOnce({
        updatedBefore: cutoff,
        limit: this.batchLimit,
      });
      return { status: "ran", result, cutoff };
    } finally {
      this.busy = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runCycle().catch(() => {
        // Runtime composition owns logs/metrics. One failed bounded cycle must
        // not create an unbounded retry loop or kill later scheduled cycles.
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

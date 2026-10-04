import {
  OperationReconciler,
  ReconcileRunResult,
} from "./operation-reconciler";

export type ReconciliationWorkerOptions = {
  intervalMs: number;
  minimumUncertainAgeMs: number;
  batchLimit: number;
  now?: () => number;
};

export type ReconciliationCycleResult =
  | { status: "ran"; result: ReconcileRunResult; cutoff: string }
  | { status: "skipped_busy" };

export class ReconciliationWorker {
  private readonly intervalMs: number;
  private readonly minimumUncertainAgeMs: number;
  private readonly batchLimit: number;
  private readonly now: () => number;
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly reconciler: OperationReconciler,
    options: ReconciliationWorkerOptions,
  ) {
    if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs <= 0) {
      throw new Error("RECONCILE_INTERVAL_INVALID");
    }
    if (
      !Number.isSafeInteger(options.minimumUncertainAgeMs)
      || options.minimumUncertainAgeMs < 0
    ) {
      throw new Error("RECONCILE_MINIMUM_AGE_INVALID");
    }
    if (!Number.isSafeInteger(options.batchLimit) || options.batchLimit <= 0) {
      throw new Error("RECONCILE_BATCH_LIMIT_INVALID");
    }
    this.intervalMs = options.intervalMs;
    this.minimumUncertainAgeMs = options.minimumUncertainAgeMs;
    this.batchLimit = options.batchLimit;
    this.now = options.now ?? Date.now;
  }

  async runCycle(): Promise<ReconciliationCycleResult> {
    if (this.busy) return { status: "skipped_busy" };
    this.busy = true;
    try {
      const cutoff = new Date(this.now() - this.minimumUncertainAgeMs).toISOString();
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
        // Runtime integration owns metrics/logging; the worker must keep running.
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

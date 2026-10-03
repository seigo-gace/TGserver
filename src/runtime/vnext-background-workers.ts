import { VNextRuntimeWorker } from "./vnext-runtime";

/**
 * Starts/stops a fixed set of already-constructed vNext background workers as
 * one runtime-gated unit. Partial start failure is rolled back in reverse order.
 */
export class CompositeVNextRuntimeWorker implements VNextRuntimeWorker {
  private started: VNextRuntimeWorker[] = [];

  constructor(private readonly workers: readonly VNextRuntimeWorker[]) {
    if (workers.length === 0) throw new Error("VNEXT_BACKGROUND_WORKERS_REQUIRED");
  }

  start(): void {
    if (this.started.length > 0) return;
    const started: VNextRuntimeWorker[] = [];
    try {
      for (const worker of this.workers) {
        worker.start();
        started.push(worker);
      }
      this.started = started;
    } catch (error) {
      for (const worker of [...started].reverse()) {
        try { worker.stop(); } catch { /* preserve original start failure */ }
      }
      this.started = [];
      throw error;
    }
  }

  stop(): void {
    if (this.started.length === 0) return;
    const workers = [...this.started].reverse();
    this.started = [];
    let firstError: unknown;
    for (const worker of workers) {
      try { worker.stop(); } catch (error) { firstError ??= error; }
    }
    if (firstError !== undefined) throw firstError;
  }
}

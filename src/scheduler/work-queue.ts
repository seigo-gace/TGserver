import {
  HierarchicalAdmissionController,
  SchedulerAdmission,
  SchedulerRequest,
} from "./hierarchical-admission";

export type QueuedWork<T> = {
  workId: string;
  request: SchedulerRequest;
  payload: T;
  enqueuedAtMs: number;
};

export type AgeBoostPolicy<T> = (input: {
  ageMs: number;
  work: QueuedWork<T>;
}) => number;

export type QueueDequeueResult<T> =
  | { status: "empty" }
  | { status: "admitted"; work: QueuedWork<T>; admission: Extract<SchedulerAdmission, { admitted: true }> }
  | { status: "blocked"; retryAfterMs: number; blockedWorkIds: string[] };

type InternalWork<T> = QueuedWork<T> & { sequence: number };

export class SchedulerQueueError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "SchedulerQueueError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new SchedulerQueueError(code);
  return normalized;
}

function finite(value: number, code: string): number {
  if (!Number.isFinite(value)) throw new SchedulerQueueError(code);
  return value;
}

function positiveTime(value: number, code: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new SchedulerQueueError(code);
  return value;
}

/**
 * Deterministic vNext worker queue above HierarchicalAdmissionController.
 *
 * - FIFO is the tie-break after effective priority.
 * - Age boost is injected; production boost slope/ceiling is benchmark policy.
 * - A blocked tenant/class/group does not head-of-line block unrelated work:
 *   candidates are evaluated in priority order until one can atomically acquire.
 * - Admission tokens are consumed only for the work item actually dequeued.
 */
export class HierarchicalWorkQueue<T> {
  private readonly items = new Map<string, InternalWork<T>>();
  private sequence = 0;

  constructor(
    private readonly admission: HierarchicalAdmissionController,
    private readonly ageBoost: AgeBoostPolicy<T>,
  ) {}

  size(): number {
    return this.items.size;
  }

  enqueue(work: QueuedWork<T>): void {
    const workId = required(work.workId, "SCHEDULER_WORK_ID_REQUIRED");
    positiveTime(work.enqueuedAtMs, "SCHEDULER_ENQUEUED_AT_INVALID");
    if (this.items.has(workId)) throw new SchedulerQueueError("SCHEDULER_WORK_DUPLICATE");
    this.sequence += 1;
    this.items.set(workId, { ...work, workId, sequence: this.sequence });
  }

  dequeue(nowMs: number): QueueDequeueResult<T> {
    positiveTime(nowMs, "SCHEDULER_NOW_INVALID");
    if (this.items.size === 0) return { status: "empty" };

    const ordered = [...this.items.values()].map((work) => {
      if (nowMs < work.enqueuedAtMs) throw new SchedulerQueueError("SCHEDULER_CLOCK_REGRESSION");
      const ageMs = nowMs - work.enqueuedAtMs;
      const boost = finite(this.ageBoost({ ageMs, work }), "SCHEDULER_AGE_BOOST_INVALID");
      if (boost < 0) throw new SchedulerQueueError("SCHEDULER_AGE_BOOST_INVALID");
      const base = work.request.priority ?? 0;
      if (!Number.isSafeInteger(base) || base < 0) {
        throw new SchedulerQueueError("SCHEDULER_PRIORITY_INVALID");
      }
      return { work, effectivePriority: base + boost };
    });

    ordered.sort((left, right) => {
      if (left.effectivePriority !== right.effectivePriority) {
        return right.effectivePriority - left.effectivePriority;
      }
      if (left.work.enqueuedAtMs !== right.work.enqueuedAtMs) {
        return left.work.enqueuedAtMs - right.work.enqueuedAtMs;
      }
      return left.work.sequence - right.work.sequence;
    });

    const blocked: Array<{ workId: string; retryAfterMs: number }> = [];
    for (const candidate of ordered) {
      const result = this.admission.tryAcquire(candidate.work.request, nowMs);
      if (result.admitted) {
        this.items.delete(candidate.work.workId);
        const { sequence: _sequence, ...work } = candidate.work;
        return { status: "admitted", work, admission: result };
      }
      blocked.push({ workId: candidate.work.workId, retryAfterMs: result.retryAfterMs });
    }

    return {
      status: "blocked",
      retryAfterMs: Math.min(...blocked.map((item) => item.retryAfterMs)),
      blockedWorkIds: blocked.map((item) => item.workId),
    };
  }
}

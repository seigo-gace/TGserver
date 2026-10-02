export type SchedulerScopeLevel = "PROVIDER" | "BOT" | "GROUP" | "CLASS" | "TENANT";

export type SchedulerScope = {
  level: SchedulerScopeLevel;
  key: string;
};

export type SchedulerRequest = {
  providerId: string;
  botSlotId: string;
  groupId: string;
  classKey: string;
  tenantId: string;
  priority?: number;
  cost?: number;
};

export type TokenBudgetPolicy = {
  capacity: number;
  refillTokensPerSecond: number;
};

export type SchedulerPolicyResolver = (
  scope: SchedulerScope,
  request: SchedulerRequest,
) => TokenBudgetPolicy;

export type SchedulerAdmission =
  | { admitted: true; consumed: number; scopes: SchedulerScope[] }
  | {
      admitted: false;
      retryAfterMs: number;
      blocked: Array<{ scope: SchedulerScope; retryAfterMs: number; reason: "BUDGET" | "COOLDOWN" }>;
    };

type BucketState = {
  tokens: number;
  updatedAtMs: number;
  cooldownUntilMs?: number;
};

export class HierarchicalSchedulerError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "HierarchicalSchedulerError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new HierarchicalSchedulerError(code);
  return normalized;
}

function positive(value: number, code: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new HierarchicalSchedulerError(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new HierarchicalSchedulerError(code);
  return value;
}

function scopeId(scope: SchedulerScope): string {
  return `${scope.level}:${scope.key}`;
}

function scopesFor(request: SchedulerRequest): SchedulerScope[] {
  return [
    { level: "PROVIDER", key: required(request.providerId, "SCHEDULER_PROVIDER_ID_REQUIRED") },
    { level: "BOT", key: required(request.botSlotId, "SCHEDULER_BOT_SLOT_ID_REQUIRED") },
    { level: "GROUP", key: required(request.groupId, "SCHEDULER_GROUP_ID_REQUIRED") },
    { level: "CLASS", key: required(request.classKey, "SCHEDULER_CLASS_KEY_REQUIRED") },
    { level: "TENANT", key: required(request.tenantId, "SCHEDULER_TENANT_ID_REQUIRED") },
  ];
}

/**
 * Pure hierarchical admission controller for vNext Telegram work.
 *
 * No production capacities, refill rates, safety margins, or priority weights
 * are embedded here. Every budget comes from an injected policy resolver so
 * benchmark/runtime policy can change without changing correctness code.
 *
 * Admission is atomic across Provider -> Bot -> Group -> Class -> Tenant:
 * if any scope is blocked, no scope consumes tokens.
 */
export class HierarchicalAdmissionController {
  private readonly buckets = new Map<string, BucketState>();

  constructor(private readonly policies: SchedulerPolicyResolver) {}

  tryAcquire(request: SchedulerRequest, nowMs: number): SchedulerAdmission {
    positive(nowMs, "SCHEDULER_NOW_INVALID");
    const cost = request.cost === undefined ? 1 : positive(request.cost, "SCHEDULER_COST_INVALID");
    if (request.priority !== undefined) nonNegativeInt(request.priority, "SCHEDULER_PRIORITY_INVALID");
    const scopes = scopesFor(request);
    const evaluations: Array<{
      scope: SchedulerScope;
      policy: TokenBudgetPolicy;
      state: BucketState;
      retryAfterMs: number;
      reason?: "BUDGET" | "COOLDOWN";
    }> = [];

    for (const scope of scopes) {
      const policy = this.validatePolicy(this.policies(scope, request));
      const state = this.refilledState(scope, policy, nowMs);
      if (state.cooldownUntilMs !== undefined && state.cooldownUntilMs > nowMs) {
        evaluations.push({
          scope,
          policy,
          state,
          retryAfterMs: Math.ceil(state.cooldownUntilMs - nowMs),
          reason: "COOLDOWN",
        });
        continue;
      }
      if (state.tokens < cost) {
        const missing = cost - state.tokens;
        const wait = Math.ceil((missing / policy.refillTokensPerSecond) * 1000);
        evaluations.push({ scope, policy, state, retryAfterMs: Math.max(1, wait), reason: "BUDGET" });
        continue;
      }
      evaluations.push({ scope, policy, state, retryAfterMs: 0 });
    }

    const blocked = evaluations
      .filter((item) => item.reason !== undefined)
      .map((item) => ({
        scope: item.scope,
        retryAfterMs: item.retryAfterMs,
        reason: item.reason as "BUDGET" | "COOLDOWN",
      }));
    if (blocked.length > 0) {
      return {
        admitted: false,
        retryAfterMs: Math.max(...blocked.map((item) => item.retryAfterMs)),
        blocked,
      };
    }

    for (const item of evaluations) {
      this.buckets.set(scopeId(item.scope), {
        ...item.state,
        tokens: item.state.tokens - cost,
        updatedAtMs: nowMs,
      });
    }
    return { admitted: true, consumed: cost, scopes };
  }

  recordCooldown(scope: SchedulerScope, untilMs: number, nowMs: number): void {
    positive(nowMs, "SCHEDULER_NOW_INVALID");
    positive(untilMs, "SCHEDULER_COOLDOWN_INVALID");
    if (untilMs <= nowMs) throw new HierarchicalSchedulerError("SCHEDULER_COOLDOWN_NOT_FUTURE");
    const normalized = { level: scope.level, key: required(scope.key, "SCHEDULER_SCOPE_KEY_REQUIRED") };
    const id = scopeId(normalized);
    const current = this.buckets.get(id) ?? { tokens: 0, updatedAtMs: nowMs };
    this.buckets.set(id, {
      ...current,
      cooldownUntilMs: Math.max(current.cooldownUntilMs ?? 0, untilMs),
    });
  }

  private validatePolicy(policy: TokenBudgetPolicy): TokenBudgetPolicy {
    return {
      capacity: positive(policy.capacity, "SCHEDULER_CAPACITY_INVALID"),
      refillTokensPerSecond: positive(
        policy.refillTokensPerSecond,
        "SCHEDULER_REFILL_RATE_INVALID",
      ),
    };
  }

  private refilledState(
    scope: SchedulerScope,
    policy: TokenBudgetPolicy,
    nowMs: number,
  ): BucketState {
    const id = scopeId(scope);
    const current = this.buckets.get(id);
    if (!current) {
      const created: BucketState = { tokens: policy.capacity, updatedAtMs: nowMs };
      this.buckets.set(id, created);
      return { ...created };
    }
    if (nowMs < current.updatedAtMs) throw new HierarchicalSchedulerError("SCHEDULER_CLOCK_REGRESSION");
    const elapsedSeconds = (nowMs - current.updatedAtMs) / 1000;
    const tokens = Math.min(
      policy.capacity,
      current.tokens + (elapsedSeconds * policy.refillTokensPerSecond),
    );
    const next = {
      ...current,
      tokens,
      updatedAtMs: nowMs,
      cooldownUntilMs: current.cooldownUntilMs !== undefined && current.cooldownUntilMs <= nowMs
        ? undefined
        : current.cooldownUntilMs,
    };
    this.buckets.set(id, next);
    return { ...next };
  }
}

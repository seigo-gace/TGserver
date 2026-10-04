import { ActiveGroup } from "../registry/postgres-routing-registry";

export type GroupPressureSnapshot = {
  groupId: string;
  measuredAtMs: number;
  providerHealthy: boolean;
  botHealthy: boolean;
  writeAllowed: boolean;
  cooldownUntilMs?: number;
  activeTopicCount: number;
  recentWriteRate: number;
  queueWaitP95Ms: number;
  queueWaitP99Ms: number;
  telegramLatencyP95Ms: number;
  recoveryBacklog: number;
  estimatedGrowthBytesPerMinute: number;
};

export type GroupPressureScorer = (snapshot: GroupPressureSnapshot) => number;

export type GroupPlacementExclusionReason =
  | "MEASUREMENT_MISSING"
  | "PROVIDER_UNHEALTHY"
  | "BOT_UNHEALTHY"
  | "WRITE_NOT_ALLOWED"
  | "COOLDOWN_ACTIVE";

export type GroupPlacementEvaluation = {
  groupId: string;
  shardKey: string;
  eligible: boolean;
  score?: number;
  excludedBy?: GroupPlacementExclusionReason;
};

export type GroupPlacementDecision = {
  selected: ActiveGroup;
  score: number;
  evaluations: GroupPlacementEvaluation[];
};

export class GroupPlacementError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "GroupPlacementError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new GroupPlacementError(code);
  return normalized;
}

function nonNegative(value: number, code: string): number {
  if (!Number.isFinite(value) || value < 0) throw new GroupPlacementError(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new GroupPlacementError(code);
  return value;
}

function positiveTime(value: number, code: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new GroupPlacementError(code);
  return value;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function validateSnapshot(snapshot: GroupPressureSnapshot): GroupPressureSnapshot {
  const groupId = required(snapshot.groupId, "GROUP_PRESSURE_GROUP_ID_REQUIRED");
  positiveTime(snapshot.measuredAtMs, "GROUP_PRESSURE_MEASURED_AT_INVALID");
  if (snapshot.cooldownUntilMs !== undefined) {
    positiveTime(snapshot.cooldownUntilMs, "GROUP_PRESSURE_COOLDOWN_INVALID");
  }
  nonNegativeInt(snapshot.activeTopicCount, "GROUP_PRESSURE_ACTIVE_TOPIC_COUNT_INVALID");
  nonNegative(snapshot.recentWriteRate, "GROUP_PRESSURE_WRITE_RATE_INVALID");
  nonNegative(snapshot.queueWaitP95Ms, "GROUP_PRESSURE_QUEUE_P95_INVALID");
  nonNegative(snapshot.queueWaitP99Ms, "GROUP_PRESSURE_QUEUE_P99_INVALID");
  nonNegative(snapshot.telegramLatencyP95Ms, "GROUP_PRESSURE_TELEGRAM_LATENCY_INVALID");
  nonNegativeInt(snapshot.recoveryBacklog, "GROUP_PRESSURE_RECOVERY_BACKLOG_INVALID");
  nonNegative(
    snapshot.estimatedGrowthBytesPerMinute,
    "GROUP_PRESSURE_ESTIMATED_GROWTH_INVALID",
  );
  return { ...snapshot, groupId };
}

/**
 * Selects one ACTIVE-group candidate from measured facts only.
 *
 * This strategy intentionally does not define pressure weights, thresholds, or
 * stale-measurement windows. Those values are benchmark/policy inputs supplied
 * by the caller through `scorer` and snapshot admission. Hard exclusions are
 * limited to explicit provider/bot/write/cooldown facts. Equal scores are
 * resolved deterministically by shard_key then group_id.
 */
export class MeasuredGroupPlacementStrategy {
  constructor(private readonly scorer: GroupPressureScorer) {}

  select(
    groups: readonly ActiveGroup[],
    snapshots: readonly GroupPressureSnapshot[],
    nowMs: number,
  ): GroupPlacementDecision {
    positiveTime(nowMs, "GROUP_PLACEMENT_NOW_INVALID");
    if (groups.length === 0) throw new GroupPlacementError("NO_ACTIVE_GROUPS");

    const measurementByGroup = new Map<string, GroupPressureSnapshot>();
    for (const raw of snapshots) {
      const snapshot = validateSnapshot(raw);
      if (measurementByGroup.has(snapshot.groupId)) {
        throw new GroupPlacementError("GROUP_PRESSURE_DUPLICATE");
      }
      measurementByGroup.set(snapshot.groupId, snapshot);
    }

    const evaluations: GroupPlacementEvaluation[] = [];
    const eligible: Array<{ group: ActiveGroup; score: number }> = [];

    for (const group of groups) {
      const groupId = required(group.groupId, "GROUP_ID_INVALID");
      const shardKey = required(group.shardKey, "SHARD_KEY_INVALID");
      const snapshot = measurementByGroup.get(groupId);
      if (!snapshot) {
        evaluations.push({ groupId, shardKey, eligible: false, excludedBy: "MEASUREMENT_MISSING" });
        continue;
      }
      if (!snapshot.providerHealthy) {
        evaluations.push({ groupId, shardKey, eligible: false, excludedBy: "PROVIDER_UNHEALTHY" });
        continue;
      }
      if (!snapshot.botHealthy) {
        evaluations.push({ groupId, shardKey, eligible: false, excludedBy: "BOT_UNHEALTHY" });
        continue;
      }
      if (!snapshot.writeAllowed) {
        evaluations.push({ groupId, shardKey, eligible: false, excludedBy: "WRITE_NOT_ALLOWED" });
        continue;
      }
      if (snapshot.cooldownUntilMs !== undefined && snapshot.cooldownUntilMs > nowMs) {
        evaluations.push({ groupId, shardKey, eligible: false, excludedBy: "COOLDOWN_ACTIVE" });
        continue;
      }

      const score = this.scorer(snapshot);
      if (!Number.isFinite(score) || score < 0) {
        throw new GroupPlacementError("GROUP_PRESSURE_SCORE_INVALID");
      }
      evaluations.push({ groupId, shardKey, eligible: true, score });
      eligible.push({ group, score });
    }

    if (eligible.length === 0) throw new GroupPlacementError("NO_ELIGIBLE_GROUP");

    eligible.sort((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      const shardOrder = compareText(left.group.shardKey, right.group.shardKey);
      if (shardOrder !== 0) return shardOrder;
      return compareText(left.group.groupId, right.group.groupId);
    });

    evaluations.sort((left, right) => {
      const shardOrder = compareText(left.shardKey, right.shardKey);
      if (shardOrder !== 0) return shardOrder;
      return compareText(left.groupId, right.groupId);
    });

    return {
      selected: eligible[0].group,
      score: eligible[0].score,
      evaluations,
    };
  }
}

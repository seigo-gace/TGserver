import { EligibleBotSlot } from "../providers/provider-registry";

export type BotPressureSnapshot = {
  botSlotId: string;
  measuredAtMs: number;
  healthy: boolean;
  queueWaitP95Ms: number;
  telegramLatencyP95Ms: number;
  recent429Count: number;
  inFlight: number;
};

export type BotPressureScorer = (snapshot: BotPressureSnapshot) => number;

export type BotSelectionEvaluation = {
  botSlotId: string;
  providerId: string;
  eligible: boolean;
  score?: number;
  excludedBy?: "MEASUREMENT_MISSING" | "BOT_UNHEALTHY";
};

export type BotSelectionDecision = {
  selected: EligibleBotSlot;
  score: number;
  evaluations: BotSelectionEvaluation[];
};

export class BotSelectionError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "BotSelectionError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new BotSelectionError(code);
  return normalized;
}

function nonNegative(value: number, code: string): number {
  if (!Number.isFinite(value) || value < 0) throw new BotSelectionError(code);
  return value;
}

function nonNegativeInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new BotSelectionError(code);
  return value;
}

function positiveTime(value: number, code: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new BotSelectionError(code);
  return value;
}

function validateSnapshot(snapshot: BotPressureSnapshot): BotPressureSnapshot {
  const botSlotId = required(snapshot.botSlotId, "BOT_PRESSURE_SLOT_ID_REQUIRED");
  positiveTime(snapshot.measuredAtMs, "BOT_PRESSURE_MEASURED_AT_INVALID");
  nonNegative(snapshot.queueWaitP95Ms, "BOT_PRESSURE_QUEUE_P95_INVALID");
  nonNegative(snapshot.telegramLatencyP95Ms, "BOT_PRESSURE_TELEGRAM_LATENCY_INVALID");
  nonNegativeInt(snapshot.recent429Count, "BOT_PRESSURE_429_COUNT_INVALID");
  nonNegativeInt(snapshot.inFlight, "BOT_PRESSURE_INFLIGHT_INVALID");
  return { ...snapshot, botSlotId };
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Selects one already-registry-eligible bot slot using measured pressure only.
 *
 * Registry state/cooldown/provider activation is enforced before this strategy.
 * Runtime weights and thresholds remain injected through `scorer`; no guessed
 * production constants are embedded here. Missing measurement fails closed.
 */
export class MeasuredBotSelectionStrategy {
  constructor(private readonly scorer: BotPressureScorer) {}

  select(
    slots: readonly EligibleBotSlot[],
    snapshots: readonly BotPressureSnapshot[],
    nowMs: number,
  ): BotSelectionDecision {
    positiveTime(nowMs, "BOT_SELECTION_NOW_INVALID");
    if (slots.length === 0) throw new BotSelectionError("NO_ELIGIBLE_BOT_SLOTS");

    const bySlot = new Map<string, BotPressureSnapshot>();
    for (const raw of snapshots) {
      const snapshot = validateSnapshot(raw);
      if (bySlot.has(snapshot.botSlotId)) throw new BotSelectionError("BOT_PRESSURE_DUPLICATE");
      bySlot.set(snapshot.botSlotId, snapshot);
    }

    const evaluations: BotSelectionEvaluation[] = [];
    const eligible: Array<{ slot: EligibleBotSlot; score: number }> = [];

    for (const slot of slots) {
      const botSlotId = required(slot.botSlotId, "BOT_SLOT_ID_INVALID");
      const providerId = required(slot.providerId, "PROVIDER_ID_INVALID");
      const snapshot = bySlot.get(botSlotId);
      if (!snapshot) {
        evaluations.push({ botSlotId, providerId, eligible: false, excludedBy: "MEASUREMENT_MISSING" });
        continue;
      }
      if (!snapshot.healthy) {
        evaluations.push({ botSlotId, providerId, eligible: false, excludedBy: "BOT_UNHEALTHY" });
        continue;
      }
      const score = this.scorer(snapshot);
      if (!Number.isFinite(score) || score < 0) throw new BotSelectionError("BOT_PRESSURE_SCORE_INVALID");
      evaluations.push({ botSlotId, providerId, eligible: true, score });
      eligible.push({ slot, score });
    }

    if (eligible.length === 0) throw new BotSelectionError("NO_MEASURED_HEALTHY_BOT_SLOT");
    eligible.sort((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      const slotOrder = compareText(left.slot.botSlotId, right.slot.botSlotId);
      if (slotOrder !== 0) return slotOrder;
      return compareText(left.slot.providerId, right.slot.providerId);
    });
    evaluations.sort((left, right) => {
      const slotOrder = compareText(left.botSlotId, right.botSlotId);
      if (slotOrder !== 0) return slotOrder;
      return compareText(left.providerId, right.providerId);
    });
    return { selected: eligible[0].slot, score: eligible[0].score, evaluations };
  }
}

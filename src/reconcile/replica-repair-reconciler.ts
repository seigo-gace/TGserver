import { VNextManifestChunk } from "../storage/vnext-object-manifest";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import {
  PostgresObjectReplicaRepairQueue,
  ReplicaRepairCandidate,
} from "../storage/postgres-object-replica-repair-queue";

export type ReplicaRepairEvidence =
  | { status: "not_committed"; code: string }
  | { status: "committed"; chunks: readonly VNextManifestChunk[] }
  | { status: "ambiguous"; code: string };

export interface ReplicaRepairEvidenceResolver {
  resolve(input: { replica: ReplicaRepairCandidate }): Promise<ReplicaRepairEvidence>;
}

type RepairQueue = Pick<
  PostgresObjectReplicaRepairQueue,
  "listStaleClaims" | "markRetryable" | "quarantine"
>;
type ReplicaLifecycle = Pick<PostgresVNextObjectReplicaStore, "stageChunks" | "markHealthy">;

export type ReplicaRepairReconcileResult = {
  candidates: number;
  recovered: number;
  retryable: number;
  quarantined: number;
  unresolved: number;
};

export class ReplicaRepairReconcilerError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ReplicaRepairReconcilerError";
  }
}

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new ReplicaRepairReconcilerError(code);
  return value;
}

function iso(value: string, code: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new ReplicaRepairReconcilerError(code);
  return parsed.toISOString();
}

function evidenceCode(value: string, fallback: string): string {
  const normalized = value.trim();
  return /^[A-Z][A-Z0-9_:-]{2,127}$/.test(normalized) ? normalized : fallback;
}

/**
 * Evidence-only reconciliation for stale REPAIRING replicas.
 *
 * It never performs a new physical copy. This is the crash-recovery boundary for
 * a worker that may have stopped after claiming work or after provider I/O:
 * - proven NOT_COMMITTED -> DEGRADED and eligible for a fresh repair attempt;
 * - proven COMMITTED -> persist/verify the proven chunks, then HEALTHY;
 * - ambiguous evidence -> QUARANTINED;
 * - evidence-provider failure -> leave REPAIRING untouched for later inspection.
 */
export class ReplicaRepairReconciler {
  constructor(
    private readonly queue: RepairQueue,
    private readonly lifecycle: ReplicaLifecycle,
    private readonly evidence: ReplicaRepairEvidenceResolver,
  ) {}

  async runOnce(input: {
    updatedBefore: string;
    limit: number;
  }): Promise<ReplicaRepairReconcileResult> {
    const limit = positiveInt(input.limit, "REPLICA_REPAIR_RECONCILE_LIMIT_INVALID");
    const cutoff = iso(input.updatedBefore, "REPLICA_REPAIR_RECONCILE_CUTOFF_INVALID");
    const candidates = await this.queue.listStaleClaims({ limit, updatedBefore: cutoff });
    let recovered = 0;
    let retryable = 0;
    let quarantined = 0;
    let unresolved = 0;

    for (const replica of candidates) {
      let result: ReplicaRepairEvidence;
      try {
        result = await this.evidence.resolve({ replica });
      } catch {
        unresolved++;
        continue;
      }

      if (result.status === "not_committed") {
        await this.queue.markRetryable(
          replica.replicaId,
          evidenceCode(result.code, "REPLICA_REPAIR_NOT_COMMITTED"),
        );
        retryable++;
        continue;
      }
      if (result.status === "ambiguous") {
        await this.queue.quarantine(
          replica.replicaId,
          evidenceCode(result.code, "REPLICA_REPAIR_EVIDENCE_AMBIGUOUS"),
        );
        quarantined++;
        continue;
      }

      try {
        await this.lifecycle.stageChunks(replica.replicaId, result.chunks);
        await this.lifecycle.markHealthy(replica.replicaId);
        recovered++;
      } catch {
        await this.queue.quarantine(replica.replicaId, "REPLICA_REPAIR_EVIDENCE_COMMIT_FAILED");
        quarantined++;
      }
    }

    return { candidates: candidates.length, recovered, retryable, quarantined, unresolved };
  }
}

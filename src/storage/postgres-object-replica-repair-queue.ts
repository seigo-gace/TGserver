import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ReplicaRepairCandidate = {
  replicaId: string;
  objectId: string;
  version: number;
  replicaIndex: number;
  targetClass: string;
  repairGeneration: number;
  updatedAt: string;
};

export class ReplicaRepairQueueError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ReplicaRepairQueueError";
  }
}

type Row = Record<string, unknown>;
const COLUMNS = `
  replica_id, object_id, version, replica_index, target_class,
  repair_generation, updated_at
`;
function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ReplicaRepairQueueError(code);
  return value.trim();
}
function uuid(value: unknown, code: string): string {
  const v = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)) throw new ReplicaRepairQueueError(code);
  return v;
}
function positiveInt(value: unknown, code: string): number {
  const v = Number(value); if (!Number.isSafeInteger(v) || v <= 0) throw new ReplicaRepairQueueError(code); return v;
}
function nonNegativeInt(value: unknown, code: string): number {
  const v = Number(value); if (!Number.isSafeInteger(v) || v < 0) throw new ReplicaRepairQueueError(code); return v;
}
function iso(value: unknown, code: string): string {
  const d = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(d.getTime())) throw new ReplicaRepairQueueError(code); return d.toISOString();
}
function candidate(row: Row): ReplicaRepairCandidate {
  return {
    replicaId: uuid(row.replica_id, "REPLICA_ID_INVALID"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    replicaIndex: positiveInt(row.replica_index, "REPLICA_INDEX_INVALID"),
    targetClass: text(row.target_class, "REPLICA_TARGET_CLASS_INVALID"),
    repairGeneration: nonNegativeInt(row.repair_generation, "REPLICA_REPAIR_GENERATION_INVALID"),
    updatedAt: iso(row.updated_at, "REPLICA_UPDATED_AT_INVALID"),
  };
}
function errorCode(value: string): string {
  const v = text(value, "REPLICA_REPAIR_ERROR_CODE_REQUIRED");
  if (!/^[A-Z][A-Z0-9_:-]{2,127}$/.test(v)) throw new ReplicaRepairQueueError("REPLICA_REPAIR_ERROR_CODE_INVALID");
  return v;
}

export class PostgresObjectReplicaRepairQueue {
  constructor(private readonly sql: SqlExecutor) {}
  private async listByState(input: {state: "DEGRADED" | "REPAIRING"; limit: number; updatedBefore: string}): Promise<ReplicaRepairCandidate[]> {
    const limit = positiveInt(input.limit, "REPLICA_REPAIR_LIMIT_INVALID");
    const cutoff = iso(input.updatedBefore, "REPLICA_REPAIR_CUTOFF_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT ${COLUMNS} FROM tgs_object_replicas
       WHERE state = $3 AND updated_at <= $2::timestamptz
       ORDER BY updated_at ASC, replica_id ASC LIMIT $1`,
      [limit, cutoff, input.state],
    );
    return result.rows.map(candidate);
  }
  async listCandidates(input: {limit: number; updatedBefore: string}): Promise<ReplicaRepairCandidate[]> {
    return this.listByState({...input, state: "DEGRADED"});
  }
  async listStaleClaims(input: {limit: number; updatedBefore: string}): Promise<ReplicaRepairCandidate[]> {
    return this.listByState({...input, state: "REPAIRING"});
  }
  async claim(replicaIdInput: string): Promise<ReplicaRepairCandidate | null> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID");
    const result = await this.sql.query<Row>(
      `UPDATE tgs_object_replicas SET state = 'REPAIRING', updated_at = now()
       WHERE replica_id = $1 AND state = 'DEGRADED' RETURNING ${COLUMNS}`,
      [replicaId],
    );
    return result.rows[0] ? candidate(result.rows[0]) : null;
  }
  async markRetryable(replicaId: string, code: string): Promise<void> { await this.transition(replicaId, "DEGRADED", code); }
  async quarantine(replicaId: string, code: string): Promise<void> { await this.transition(replicaId, "QUARANTINED", code); }
  private async transition(replicaIdInput: string, target: "DEGRADED" | "QUARANTINED", errorCodeInput: string): Promise<void> {
    const replicaId = uuid(replicaIdInput, "REPLICA_ID_INVALID"); const code = errorCode(errorCodeInput);
    const updated = await this.sql.query<Row>(
      `UPDATE tgs_object_replicas SET state = $2, last_error_code = $3, updated_at = now()
       WHERE replica_id = $1 AND state = 'REPAIRING' RETURNING replica_id`,
      [replicaId, target, code],
    );
    if (updated.rows[0]) return;
    const existing = await this.sql.query<Row>(`SELECT state, last_error_code FROM tgs_object_replicas WHERE replica_id = $1 LIMIT 1`, [replicaId]);
    if (!existing.rows[0]) throw new ReplicaRepairQueueError("REPLICA_NOT_FOUND");
    if (existing.rows[0].state === target && existing.rows[0].last_error_code === code) return;
    throw new ReplicaRepairQueueError("REPLICA_REPAIR_STATE_CONFLICT");
  }
}

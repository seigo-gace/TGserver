import {
  ListOperationsInput,
  normalizeListOperationsInput,
  OperationLedger,
  OperationRecord,
} from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";
import { OperationReconciliationCandidateSource } from "./operation-reconciler";

type IdRow = Record<string, unknown> & { operation_id: unknown };

function operationId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("OPERATION_ID_INVALID");
  return value.trim();
}

/**
 * PostgreSQL candidate source for the generic Event reconciler.
 *
 * Object operations are deliberately excluded at SQL selection time so a large
 * Object recovery backlog cannot starve EVENT_INGEST reconciliation batches.
 */
export class PostgresEventReconciliationCandidateSource
implements OperationReconciliationCandidateSource {
  constructor(
    private readonly sql: SqlExecutor,
    private readonly ledger: Pick<OperationLedger, "get">,
  ) {}

  async list(input: ListOperationsInput): Promise<OperationRecord[]> {
    const normalized = normalizeListOperationsInput(input);
    const result = await this.sql.query<IdRow>(
      `SELECT operation_id
       FROM tgs_operations
       WHERE operation_kind = 'EVENT_INGEST'
         AND state = ANY($1::text[])
         AND ($2::timestamptz IS NULL OR updated_at <= $2::timestamptz)
       ORDER BY updated_at ASC, operation_id ASC
       LIMIT $3`,
      [normalized.states, normalized.updatedBefore ?? null, normalized.limit],
    );
    const records: OperationRecord[] = [];
    for (const row of result.rows) {
      const record = await this.ledger.get(operationId(row.operation_id));
      if (!record) continue;
      if (record.kind !== "EVENT_INGEST") throw new Error("EVENT_RECONCILE_KIND_MISMATCH");
      records.push(record);
    }
    return records;
  }
}

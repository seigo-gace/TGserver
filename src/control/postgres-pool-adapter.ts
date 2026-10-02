import { SqlExecutor, SqlQueryResult } from "./postgres-operation-ledger";
import { SqlSession, SqlSessionFactory } from "./vnext-migration-runner";

export type PgQueryResultLike = {
  rows: Record<string, unknown>[];
  rowCount?: number | null;
};

export interface PgClientLike {
  query(text: string, params?: unknown[]): Promise<PgQueryResultLike>;
  release(): void;
}

export interface PgPoolLike {
  query(text: string, params?: unknown[]): Promise<PgQueryResultLike>;
  connect(): Promise<PgClientLike>;
  end?(): Promise<void>;
}

function queryResult<T extends Record<string, unknown>>(result: PgQueryResultLike): SqlQueryResult<T> {
  return {
    rows: result.rows as T[],
    ...(result.rowCount === undefined ? {} : { rowCount: result.rowCount }),
  };
}

class PostgresPoolSession implements SqlSession {
  private released = false;

  constructor(private readonly client: PgClientLike) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const result = await this.client.query(text, [...params]);
    return queryResult<T>(result);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.client.release();
  }
}

/**
 * Production-facing PostgreSQL pool adapter.
 *
 * The domain layer remains independent from a concrete npm PostgreSQL package,
 * while an actual pool with the normal `query/connect/end` shape can be injected
 * at runtime. Dedicated migration sessions always keep BEGIN/COMMIT/advisory-lock
 * work on one physical connection and release that connection exactly once.
 */
export class PostgresPoolAdapter implements SqlExecutor, SqlSessionFactory {
  constructor(private readonly pool: PgPoolLike) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const result = await this.pool.query(text, [...params]);
    return queryResult<T>(result);
  }

  async connect(): Promise<SqlSession> {
    return new PostgresPoolSession(await this.pool.connect());
  }

  async close(): Promise<void> {
    if (this.pool.end) await this.pool.end();
  }
}

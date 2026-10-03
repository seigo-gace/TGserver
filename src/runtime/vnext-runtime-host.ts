import { PostgresPoolAdapter } from "../control/postgres-pool-adapter";
import { VNextMigrationRunResult } from "../control/vnext-migration-runner";
import {
  GatedVNextRuntime,
  VNextRuntimeComponents,
  VNextRuntimeGate,
  VNextRuntimeReadiness,
} from "./vnext-runtime";

export interface VNextPostgresHostResource {
  readonly sql: PostgresPoolAdapter;
  readiness(): Promise<{ ready: true } | { ready: false; code: string }>;
  migrate(): Promise<VNextMigrationRunResult>;
  close(): Promise<void>;
}

export type VNextPostgresHostFactory = () => VNextPostgresHostResource;
export type VNextSqlComponentFactory = (sql: PostgresPoolAdapter) => VNextRuntimeComponents;

export class VNextRuntimeHostError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextRuntimeHostError";
  }
}

type HostState = "new" | "started" | "stopped";

/**
 * Process-lifecycle boundary for the isolated vNext runtime.
 *
 * The host keeps PostgreSQL construction behind the default-OFF runtime gate,
 * injects one shared SQL adapter into the component graph, combines database
 * readiness with component readiness, stops workers before closing the pool,
 * and keeps schema migration as a separate explicit operator action.
 *
 * A stopped host is intentionally not restartable: a fresh process/host must
 * construct a fresh pool and component graph rather than reusing closed SQL
 * resources captured by an old runtime component instance.
 */
export class VNextRuntimeHost {
  readonly runtime: GatedVNextRuntime;
  private postgres?: VNextPostgresHostResource;
  private state: HostState = "new";

  constructor(
    private readonly gate: VNextRuntimeGate,
    private readonly postgresFactory: VNextPostgresHostFactory,
    private readonly componentFactory: VNextSqlComponentFactory,
  ) {
    this.runtime = new GatedVNextRuntime(gate, () => {
      const postgres = this.postgres;
      if (!postgres) throw new VNextRuntimeHostError("VNEXT_POSTGRES_HOST_NOT_INITIALIZED");
      const components = this.componentFactory(postgres.sql);
      const componentReadiness = components.readiness;
      return {
        ...components,
        readiness: async () => {
          const database = await postgres.readiness();
          if (!database.ready) return database;
          return componentReadiness();
        },
      };
    });
  }

  async start(): Promise<void> {
    if (this.state === "stopped") {
      throw new VNextRuntimeHostError("VNEXT_RUNTIME_HOST_STOPPED");
    }
    if (this.state === "started") return;
    if (!this.gate.enabled) {
      this.runtime.start();
      this.state = "started";
      return;
    }

    const postgres = this.postgresFactory();
    this.postgres = postgres;
    try {
      this.runtime.start();
      this.state = "started";
    } catch (error) {
      this.postgres = undefined;
      this.state = "stopped";
      await postgres.close().catch(() => undefined);
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.state === "stopped") return;
    let workerError: unknown;
    try {
      this.runtime.stop();
    } catch (error) {
      workerError = error;
    }

    const postgres = this.postgres;
    this.postgres = undefined;
    this.state = "stopped";
    let closeError: unknown;
    if (postgres) {
      try {
        await postgres.close();
      } catch (error) {
        closeError = error;
      }
    }
    if (workerError !== undefined) throw workerError;
    if (closeError !== undefined) throw closeError;
  }

  readiness(): Promise<VNextRuntimeReadiness> {
    return this.runtime.readiness();
  }

  /**
   * Explicit migration action for an enabled isolated profile. It creates a
   * short-lived PostgreSQL resource and never starts Data/API workers.
   */
  async migrate(): Promise<VNextMigrationRunResult> {
    if (!this.gate.enabled) throw new VNextRuntimeHostError("VNEXT_RUNTIME_DISABLED");
    if (this.state === "stopped") throw new VNextRuntimeHostError("VNEXT_RUNTIME_HOST_STOPPED");
    if (this.state === "started") throw new VNextRuntimeHostError("VNEXT_RUNTIME_ALREADY_STARTED");
    const postgres = this.postgresFactory();
    try {
      return await postgres.migrate();
    } finally {
      await postgres.close();
    }
  }
}

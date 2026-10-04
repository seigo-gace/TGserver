import {
  VNextIngestInput,
  VNextIngestResult,
} from "../ingest/vnext-pipeline";
import { VNextNativeObjectRuntime } from "./vnext-native-object-runtime";

export type VNextRuntimeGate =
  | { enabled: false; profile: "disabled" }
  | { enabled: true; profile: "isolated" };

export type VNextRuntimeReadiness =
  | { status: "disabled" }
  | { status: "stopped" }
  | { status: "ready" }
  | { status: "not_ready"; code: string };

export interface VNextRuntimeIngest {
  ingest(input: VNextIngestInput): Promise<VNextIngestResult>;
}

export type VNextRuntimeObjects = Pick<
  VNextNativeObjectRuntime,
  "register" | "write" | "read" | "remove"
>;

export interface VNextRuntimeWorker {
  start(): void;
  stop(): void;
}

export type VNextRuntimeComponents = {
  ingest: VNextRuntimeIngest;
  objects: VNextRuntimeObjects;
  reconciliation: VNextRuntimeWorker;
  readiness: () => Promise<{ ready: true } | { ready: false; code: string }>;
};

export type VNextRuntimeComponentFactory = () => VNextRuntimeComponents;

export class VNextRuntimeGateError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextRuntimeGateError";
  }
}

export function readVNextRuntimeGate(
  env: Readonly<Record<string, string | undefined>>,
): VNextRuntimeGate {
  const enabledRaw = env.TGS_VNEXT_RUNTIME_ENABLED?.trim() ?? "";
  if (enabledRaw === "" || enabledRaw === "0") {
    return { enabled: false, profile: "disabled" };
  }
  if (enabledRaw !== "1") {
    throw new VNextRuntimeGateError("VNEXT_RUNTIME_ENABLED_INVALID");
  }
  const profile = env.TGS_VNEXT_RUNTIME_PROFILE?.trim() ?? "";
  if (profile !== "isolated") {
    throw new VNextRuntimeGateError("VNEXT_RUNTIME_PROFILE_NOT_SUPPORTED");
  }
  return { enabled: true, profile: "isolated" };
}

/**
 * vNext runtime feature-gate boundary.
 *
 * Important:
 * - disabled is the default;
 * - component construction is lazy, so disabled mode does not touch PostgreSQL,
 *   provider credentials, Telegram, Meili, or reconciliation timers;
 * - Event and Native Object operations share the same explicit isolated gate;
 * - the only supported development profile is `isolated`;
 * - this class does not mutate Legacy `/ingest` or production routing.
 */
export class GatedVNextRuntime {
  private components?: VNextRuntimeComponents;
  private started = false;

  constructor(
    private readonly gate: VNextRuntimeGate,
    private readonly factory: VNextRuntimeComponentFactory,
  ) {}

  isEnabled(): boolean {
    return this.gate.enabled;
  }

  isStarted(): boolean {
    return this.started;
  }

  start(): void {
    if (!this.gate.enabled) return;
    if (this.started) return;
    const components = this.components ?? this.factory();
    this.components = components;
    components.reconciliation.start();
    this.started = true;
  }

  stop(): void {
    if (!this.started) return;
    this.components?.reconciliation.stop();
    this.started = false;
  }

  async readiness(): Promise<VNextRuntimeReadiness> {
    if (!this.gate.enabled) return { status: "disabled" };
    if (!this.started || !this.components) return { status: "stopped" };
    const result = await this.components.readiness();
    return result.ready
      ? { status: "ready" }
      : { status: "not_ready", code: result.code };
  }

  async ingest(input: VNextIngestInput): Promise<VNextIngestResult> {
    return this.activeComponents().ingest.ingest(input);
  }

  async register(input: Parameters<VNextRuntimeObjects["register"]>[0]) {
    return this.activeComponents().objects.register(input);
  }

  async write(input: Parameters<VNextRuntimeObjects["write"]>[0]) {
    return this.activeComponents().objects.write(input);
  }

  async read(input: Parameters<VNextRuntimeObjects["read"]>[0]) {
    return this.activeComponents().objects.read(input);
  }

  async remove(input: Parameters<VNextRuntimeObjects["remove"]>[0]) {
    return this.activeComponents().objects.remove(input);
  }

  async registerObject(input: Parameters<VNextRuntimeObjects["register"]>[0]) {
    return this.register(input);
  }

  async writeObject(input: Parameters<VNextRuntimeObjects["write"]>[0]) {
    return this.write(input);
  }

  async readObject(input: Parameters<VNextRuntimeObjects["read"]>[0]) {
    return this.read(input);
  }

  async removeObject(input: Parameters<VNextRuntimeObjects["remove"]>[0]) {
    return this.remove(input);
  }

  private activeComponents(): VNextRuntimeComponents {
    if (!this.gate.enabled) {
      throw new VNextRuntimeGateError("VNEXT_RUNTIME_DISABLED");
    }
    if (!this.started || !this.components) {
      throw new VNextRuntimeGateError("VNEXT_RUNTIME_NOT_STARTED");
    }
    return this.components;
  }
}

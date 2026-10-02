import { Router } from "express";
import { VNextRuntimeReadiness } from "../runtime/vnext-runtime";

export type V1CapabilitySnapshot = {
  schemaVersion: 1;
  nativeApi: {
    events: boolean;
    objects: boolean;
    search: boolean;
    control: boolean;
  };
  providers: {
    hostedBotApi: boolean;
    localBotApi: boolean;
  };
  storage: {
    replica: boolean;
    l1Cache: boolean;
    l2Cache: boolean;
    s3: boolean;
    webdav: boolean;
  };
};

export interface V1OperationalRuntime {
  readiness(): Promise<VNextRuntimeReadiness>;
}

export interface V1CapabilitySource {
  snapshot(): Promise<V1CapabilitySnapshot> | V1CapabilitySnapshot;
}

export class V1OperationalApi {
  constructor(
    private readonly runtime: V1OperationalRuntime,
    private readonly capabilities: V1CapabilitySource,
  ) {}

  live(): { statusCode: 200; body: Record<string, unknown> } {
    return { statusCode: 200, body: { status: "live" } };
  }

  health(): { statusCode: 200; body: Record<string, unknown> } {
    return { statusCode: 200, body: { status: "ok" } };
  }

  async ready(): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    try {
      const readiness = await this.runtime.readiness();
      if (readiness.status === "ready") {
        return { statusCode: 200, body: { status: "ready" } };
      }
      return {
        statusCode: 503,
        body: {
          status: "not_ready",
          code: readiness.status === "not_ready"
            ? readiness.code
            : readiness.status === "disabled"
              ? "VNEXT_RUNTIME_DISABLED"
              : "VNEXT_RUNTIME_NOT_STARTED",
        },
      };
    } catch {
      return { statusCode: 503, body: { status: "not_ready", code: "READINESS_CHECK_FAILED" } };
    }
  }

  async capabilitySnapshot(): Promise<{ statusCode: 200; body: Record<string, unknown> }> {
    const snapshot = await this.capabilities.snapshot();
    return {
      statusCode: 200,
      body: {
        schema_version: snapshot.schemaVersion,
        native_api: { ...snapshot.nativeApi },
        providers: { ...snapshot.providers },
        storage: { ...snapshot.storage },
      },
    };
  }
}

export function createV1OperationalRouter(api: V1OperationalApi): Router {
  const router = Router();
  router.get("/health", (_req, res) => {
    const result = api.health();
    res.status(result.statusCode).json(result.body);
  });
  router.get("/live", (_req, res) => {
    const result = api.live();
    res.status(result.statusCode).json(result.body);
  });
  router.get("/ready", async (_req, res) => {
    const result = await api.ready();
    res.status(result.statusCode).json(result.body);
  });
  router.get("/capabilities", async (_req, res) => {
    try {
      const result = await api.capabilitySnapshot();
      res.status(result.statusCode).json(result.body);
    } catch {
      res.status(503).json({ status: "unavailable", code: "CAPABILITIES_CHECK_FAILED" });
    }
  });
  return router;
}

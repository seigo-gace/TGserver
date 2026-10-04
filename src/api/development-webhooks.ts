import { createHmac, timingSafeEqual } from "crypto";
import express from "express";
import { validateDevelopmentEvent } from "../ingest/development-event";
import type { DevelopmentIngest } from "../ingest/development-ingest";

export function developmentWebhookRouter(ingest: DevelopmentIngest, options: {
  signingSecret: () => string;
  sources: Record<string, string[]>;
  toleranceSeconds?: number;
}) {
  const router = express.Router();
  router.post("/internal/webhooks", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    try {
      const secret = options.signingSecret();
      if (!secret) { res.status(503).json({ error: "GATEWAY_SIGNATURE_NOT_CONFIGURED" }); return; }
      const raw = req.body;
      if (!Buffer.isBuffer(raw)) { res.status(415).json({ error: "RAW_JSON_REQUIRED" }); return; }
      const id = req.header("webhook-id") ?? "";
      const timestamp = req.header("webhook-timestamp") ?? "";
      const ts = Number(timestamp);
      if (!id || !/^\d+$/.test(timestamp) || !Number.isSafeInteger(ts) || Math.abs(Date.now() / 1000 - ts) > (options.toleranceSeconds ?? 300)) {
        res.status(401).json({ error: "INVALID_SIGNATURE_TIME_OR_ID" }); return;
      }
      const key = secret.startsWith("base64:") ? Buffer.from(secret.slice(7), "base64") : Buffer.from(secret);
      if (key.length < 32) { res.status(503).json({ error: "GATEWAY_SIGNATURE_CONTRACT_INVALID" }); return; }
      const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${raw.toString("utf8")}`).digest();
      const signatures = (req.header("webhook-signature") ?? "").split(/\s+/);
      const valid = signatures.some(signature => {
        if (!signature.startsWith("v1,")) return false;
        const actual = Buffer.from(signature.slice(3), "base64");
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      });
      if (!valid) { res.status(401).json({ error: "INVALID_GATEWAY_SIGNATURE" }); return; }
      // Parse only after exact-body authentication.
      const cloud = JSON.parse(raw.toString("utf8"));
      if (cloud.specversion !== "1.0" || cloud.datacontenttype !== "application/json") throw new Error("INVALID_CLOUDEVENT");
      const event = validateDevelopmentEvent(cloud.data);
      if (cloud.id !== event.event_id || cloud.type !== `gace.development.${event.event_type}` || cloud.time !== event.occurred_at) throw new Error("CLOUDEVENT_IDENTITY_MISMATCH");
      if (!options.sources[cloud.source]?.includes(event.project.repository) || event.source_instance !== cloud.source) {
        res.status(403).json({ error: "SOURCE_PROJECT_NOT_AUTHORIZED" }); return;
      }
      const result = await ingest.ingest(event);
      res.setHeader("x-gace-accepted", "true");
      res.json(result);
    } catch (error) {
      const code = error instanceof SyntaxError ? "INVALID_JSON" : error instanceof Error ? error.message : "DEVELOPMENT_INGEST_FAILED";
      const validation = /^(INVALID_|UNKNOWN_|EVENT_NOT_|INTERNAL_|CLOUDEVENT_|EVENT_ID_CONFLICT)/.test(code) || error instanceof SyntaxError;
      // No exception text from external providers or payload fragments in responses/logs.
      res.status(code === "EVENT_ID_CONFLICT" ? 409 : validation ? 422 : 503).json({ error: validation ? code : "DEVELOPMENT_DELIVERY_RETRY_REQUIRED" });
    }
  });
  return router;
}

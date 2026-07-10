import express, { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { ReceiptStore } from "../ingest/receipts";
import { StorageRegistry } from "../storage/registry";
import { Router as TgsRouter } from "../ingest/router";
import { LogBatcher } from "../ingest/batcher";
import { LogIndexer } from "../ingest/indexer";
import { IngestPipeline } from "../ingest/pipeline";
import { TelegramRateLimiter } from "../telegram/ratelimiter";

async function main() {
  const t0 = Date.now();
  const receipts = new ReceiptStore();
  await receipts.loadFromDisk();
  const reg = new StorageRegistry();
  const router = new TgsRouter(reg);
  const rl = new TelegramRateLimiter();
  const batcher = new LogBatcher(rl);
  const indexer = new LogIndexer();
  await indexer.init();
  const pipeline = new IngestPipeline(receipts, router, batcher, indexer);

  const app = express();
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", (_req, res) =>
    res.json({ status: "ok", uptime: process.uptime(), version: "1.5.0-phase2a" }));

  app.post("/ingest", async (req, res) => {
    try {
      const result = await pipeline.ingest(req.body);
      res.status(result.status === "rejected" ? 400 : 200).json(result);
    } catch (error) {
      handleUpstreamError(error, res);
    }
  });

  app.post("/ingest/bulk", async (req, res) => {
    if (!Array.isArray(req.body?.logs)) {
      res.status(400).json({ status: "rejected", reason: "logs must be an array" });
      return;
    }
    try {
      const results = await Promise.all(req.body.logs.map((log: unknown) => pipeline.ingest(log)));
      res.json({ results });
    } catch (error) {
      handleUpstreamError(error, res);
    }
  });

  app.post("/search", async (req, res) => {
    const { query = "", ...opts } = req.body ?? {};
    if (typeof query !== "string") {
      res.status(400).json({ status: "rejected", reason: "query must be a string" });
      return;
    }
    try {
      res.json(await indexer.search(query, opts));
    } catch (error) {
      handleUpstreamError(error, res);
    }
  });

  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(400).json({ status: "rejected", reason: "invalid request body" });
  });

  // 127.0.0.1バインド（WireGuard内部のみ・セキュリティ確定仕様）
  app.listen(config.tgs.port, "127.0.0.1", () =>
    console.log(`[TGS] up on 127.0.0.1:${config.tgs.port} (cold start ${Date.now() - t0}ms)`));
}

function handleUpstreamError(error: unknown, res: Response): void {
  const message = error instanceof Error ? error.message : "unknown upstream error";
  console.error(`[TGS] upstream failure: ${message}`);
  res.status(502).json({ status: "error", reason: "upstream delivery failed" });
}

main().catch((e) => { console.error(e); process.exit(1); });

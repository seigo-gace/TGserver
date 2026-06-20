import express from "express";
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
    const result = await pipeline.ingest(req.body);
    res.status(result.status === "rejected" ? 400 : 200).json(result);
  });

  app.post("/ingest/bulk", async (req, res) => {
    const logs = (req.body?.logs ?? []) as unknown[];
    const results = await Promise.all(logs.map((l) => pipeline.ingest(l)));
    res.json({ results });
  });

  app.post("/search", async (req, res) => {
    const { query = "", ...opts } = req.body ?? {};
    res.json(await indexer.search(query, opts));
  });

  // 127.0.0.1バインド（WireGuard内部のみ・セキュリティ確定仕様）
  app.listen(config.tgs.port, "127.0.0.1", () =>
    console.log(`[TGS] up on 127.0.0.1:${config.tgs.port} (cold start ${Date.now() - t0}ms)`));
}

main().catch((e) => { console.error(e); process.exit(1); });

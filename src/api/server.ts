import fs from "fs";
import express, { NextFunction, Request, Response } from "express";
import { createWriteStream } from "fs";
import { mkdir, rm } from "fs/promises";
import { basename, join, resolve } from "path";
import { pipeline as streamPipeline } from "stream/promises";
import { Transform } from "stream";
import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { config } from "../config";

function assertDockerProductionResidency(): void {
  if (process.env.TGS_ALLOW_HOST_START === "1") return;
  const inDocker =
    fs.existsSync("/.dockerenv") ||
    process.env.DOCKER_CONTAINER === "true" ||
    String(process.env.container ?? "").toLowerCase() === "docker";
  if (!inDocker) {
    console.error("[TGS] 本番常駐は Docker Compose 経由のみ許可されています (docker compose up -d --build)。");
    console.error("[TGS] 開発・検証のみホスト起動する場合は TGS_ALLOW_HOST_START=1 を設定してください。");
    process.exit(1);
  }
}

assertDockerProductionResidency();
import { ReceiptStore } from "../ingest/receipts";
import { StorageRegistry } from "../storage/registry";
import { registrationSnapshot } from "../storage/registration-snapshot";
import { Router as TgsRouter } from "../ingest/router";
import { LogBatcher } from "../ingest/batcher";
import { LogIndexer } from "../ingest/indexer";
import { IngestPipeline } from "../ingest/pipeline";
import {
  DevelopmentEventError,
  DevelopmentEventIngress,
  DevelopmentEventRedis,
  loadDevelopmentProjectMap,
} from "../ingest/development-event";
import { TelegramRateLimiter } from "../telegram/ratelimiter";
import { redis } from "../cache/cache";
import {
  createUserStorageTopic,
  deleteStorageMessage,
  getStorageFileStream,
  sendStorageDocument,
} from "../telegram/client";
import { BotChunkFileTransport } from "../telegram/bot-file-transport";
import { MAX_STORAGE_FILE_BYTES, RedisLike, UserStorageService } from "../storage/user-storage";
import { isDevelopmentEventAuthorizationValid } from "./development-event-auth";

class StorageHttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "StorageHttpError";
  }
}

function header(req: Request, name: string): string {
  const value = req.header(name)?.trim();
  return value ?? "";
}

function constantTimeTokenEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left).digest();
  const rightDigest = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function requireStorageAuth(req: Request): void {
  const expected = config.tgs.storageInternalToken;
  const authorization = header(req, "authorization");
  const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : "";
  if (!expected || !token || !constantTimeTokenEqual(token, expected)) {
    throw new StorageHttpError(401, "STORAGE_AUTHENTICATION_FAILED", "storage authentication failed");
  }
}

function positiveInteger(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new StorageHttpError(422, code, code);
  return parsed;
}

function requiredString(value: unknown, code: string): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new StorageHttpError(422, code, code);
  return normalized;
}

function safeFileName(value: string): string {
  const cleaned = basename(value).replace(/[\u0000-\u001f]/g, "_").trim().slice(0, 240);
  if (!cleaned || cleaned === "." || cleaned === "..") throw new StorageHttpError(422, "FILE_NAME_INVALID", "file name is invalid");
  return cleaned;
}

async function stageRequestBody(req: Request, fileId: string, expectedBytes: number): Promise<string> {
  const tempDir = resolve(config.tgs.storageTempDir);
  await mkdir(tempDir, { recursive: true });
  const stagedPath = join(tempDir, `${fileId}-${randomUUID()}.upload`);
  let received = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      received += Buffer.byteLength(chunk);
      if (received > expectedBytes || received > MAX_STORAGE_FILE_BYTES) {
        callback(new StorageHttpError(413, "FILE_SIZE_MISMATCH", "received bytes exceed declared size"));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await streamPipeline(req, counter, createWriteStream(stagedPath, { flags: "wx" }));
    if (received !== expectedBytes) throw new StorageHttpError(422, "FILE_SIZE_MISMATCH", "received bytes do not match declared size");
    return stagedPath;
  } catch (error) {
    await rm(stagedPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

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
  const projectMap = loadDevelopmentProjectMap();
  const loadedRegistration = registrationSnapshot(reg.registry, reg.state, projectMap);
  const developmentEvents = new DevelopmentEventIngress(
    pipeline,
    redis as unknown as DevelopmentEventRedis,
    projectMap,
    (projectId) => Boolean(reg.registry.projects[projectId]),
    config.dedup.windowMs,
  );

  const storageConfigured = Boolean(
    config.tgs.storageInternalToken &&
    config.telegram.appStorageChatId,
  );
  const storageRedis = redis as unknown as RedisLike;
  const storage = storageConfigured
    ? new UserStorageService(
        storageRedis,
        config.telegram.appStorageChatId,
        createUserStorageTopic,
        new BotChunkFileTransport(
          rl,
          {
            sendDocument: sendStorageDocument,
            getFileStream: getStorageFileStream,
            deleteMessage: deleteStorageMessage,
          },
          storageRedis,
        ),
        config.tgs.maxWaitMs,
      )
    : null;

  const app = express();
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", (_req, res) =>
    res.json({
      status: "ok",
      search_identity_filters: true,
      search_numeric_time_filters: indexer.searchMetadataReady,
      uptime: process.uptime(),
      version: "1.5.0-phase2a-user-storage-bot-chunk",
      user_storage: storage ? "configured" : "not_configured",
      registration: loadedRegistration,
    }));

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

  app.post("/internal/development/events", async (req, res) => {
    try {
      if (!isDevelopmentEventAuthorizationValid(
        req.header("authorization"),
        config.tgs.developmentEventAuthorization,
      )) {
        throw new DevelopmentEventError(401, "DEVELOPMENT_EVENT_AUTHENTICATION_FAILED");
      }
      res.json(await developmentEvents.ingest(req.body));
    } catch (error) {
      if (error instanceof DevelopmentEventError) {
        res.status(error.status).json({ status: "rejected", code: error.code });
        return;
      }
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

  app.get("/internal/storage/users/:userId/topic", async (req, res) => {
    try {
      requireStorageAuth(req);
      if (!storage) throw new StorageHttpError(503, "USER_STORAGE_NOT_CONFIGURED", "user storage is not configured");
      const userId = req.params.userId.trim();
      if (!userId) throw new StorageHttpError(422, "USER_ID_REQUIRED", "user id is required");
      const topicId = await storage.ensureUserTopic(userId);
      res.json({ user_id: userId, topic_id: topicId });
    } catch (error) {
      handleStorageError(error, res);
    }
  });

  app.put("/internal/storage/files/:fileId", async (req, res) => {
    let stagedPath = "";
    try {
      requireStorageAuth(req);
      if (!storage) throw new StorageHttpError(503, "USER_STORAGE_NOT_CONFIGURED", "user storage is not configured");
      if (header(req, "x-astera-private-mode") === "1") {
        throw new StorageHttpError(409, "PRIVATE_MODE_STORAGE_FORBIDDEN", "private mode content cannot enter user storage");
      }
      if (!req.is("application/octet-stream")) {
        throw new StorageHttpError(415, "STORAGE_CONTENT_TYPE_REQUIRED", "application/octet-stream is required");
      }
      const userId = header(req, "x-astera-user-id");
      if (!userId) throw new StorageHttpError(422, "USER_ID_REQUIRED", "user id is required");
      const fileId = req.params.fileId.trim();
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(fileId)) throw new StorageHttpError(422, "FILE_ID_INVALID", "file id is invalid");
      const fileName = safeFileName(decodeURIComponent(header(req, "x-astera-file-name")));
      const fileSize = Number(header(req, "x-astera-file-size"));
      if (!Number.isSafeInteger(fileSize) || fileSize < 0) throw new StorageHttpError(422, "FILE_SIZE_INVALID", "file size is invalid");
      if (fileSize > MAX_STORAGE_FILE_BYTES) throw new StorageHttpError(413, "FILE_TOO_LARGE", "file exceeds 1 GiB");
      stagedPath = await stageRequestBody(req, fileId, fileSize);
      const stored = await storage.storeFile({ userId, filePath: stagedPath, fileName, fileSize, privateMode: false });
      res.status(201).json({
        file_id: fileId,
        topic_id: stored.topicId,
        message_id: stored.messageId,
        telegram_file_id: stored.fileId,
        file_size: fileSize,
        status: "stored",
        waited_in_queue: stored.waited,
      });
    } catch (error) {
      handleStorageError(error, res);
    } finally {
      if (stagedPath) await rm(stagedPath, { force: true }).catch(() => undefined);
    }
  });

  app.get("/internal/storage/files/:messageId", async (req, res) => {
    let outputPath = "";
    try {
      requireStorageAuth(req);
      if (!storage) throw new StorageHttpError(503, "USER_STORAGE_NOT_CONFIGURED", "user storage is not configured");
      const userId = String(req.query.user_id ?? "").trim();
      const topicId = positiveInteger(req.query.topic_id, "TOPIC_ID_INVALID");
      positiveInteger(req.params.messageId, "MESSAGE_ID_INVALID");
      const telegramFileId = requiredString(req.query.telegram_file_id, "TELEGRAM_FILE_ID_REQUIRED");
      const fileName = safeFileName(String(req.query.file_name ?? "Astera-file"));
      if (!userId) throw new StorageHttpError(422, "USER_ID_REQUIRED", "user id is required");
      const tempDir = resolve(config.tgs.storageTempDir);
      await mkdir(tempDir, { recursive: true });
      outputPath = join(tempDir, `${randomUUID()}-${fileName}`);
      await storage.downloadFile({ userId, topicId, fileId: telegramFileId, outputPath });
      res.setHeader("cache-control", "no-store");
      res.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      res.sendFile(outputPath, (error) => {
        rm(outputPath, { force: true }).catch(() => undefined);
        if (error && !res.headersSent) handleStorageError(error, res);
      });
    } catch (error) {
      if (outputPath) await rm(outputPath, { force: true }).catch(() => undefined);
      handleStorageError(error, res);
    }
  });

  app.delete("/internal/storage/files/:messageId", async (req, res) => {
    try {
      requireStorageAuth(req);
      if (!storage) throw new StorageHttpError(503, "USER_STORAGE_NOT_CONFIGURED", "user storage is not configured");
      const userId = String(req.body?.user_id ?? "").trim();
      const topicId = positiveInteger(req.body?.topic_id, "TOPIC_ID_INVALID");
      const messageId = positiveInteger(req.params.messageId, "MESSAGE_ID_INVALID");
      const telegramFileId = requiredString(req.body?.telegram_file_id, "TELEGRAM_FILE_ID_REQUIRED");
      if (!userId) throw new StorageHttpError(422, "USER_ID_REQUIRED", "user id is required");
      await storage.deleteFile({ userId, topicId, messageId, fileId: telegramFileId });
      res.json({ deleted: true, message_id: messageId });
    } catch (error) {
      handleStorageError(error, res);
    }
  });

  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(400).json({ status: "rejected", reason: "invalid request body" });
  });

  app.listen(config.tgs.port, "127.0.0.1", () =>
    console.log(`[TGS] up on 127.0.0.1:${config.tgs.port} (cold start ${Date.now() - t0}ms)`));
}

function handleStorageError(error: unknown, res: Response): void {
  const code = error instanceof StorageHttpError
    ? error.code
    : error instanceof Error
      ? error.message
      : "STORAGE_UPSTREAM_FAILED";
  const normalized = error instanceof StorageHttpError
    ? error
    : code === "STORAGE_MANIFEST_TOPIC_MISMATCH"
      ? new StorageHttpError(409, code, "storage manifest topic does not match requested topic")
      : new StorageHttpError(502, code, "storage operation failed");
  const safeCodes = new Set([
    "STORAGE_AUTHENTICATION_FAILED", "USER_STORAGE_NOT_CONFIGURED", "PRIVATE_MODE_STORAGE_FORBIDDEN", "STORAGE_CONTENT_TYPE_REQUIRED",
    "USER_ID_REQUIRED", "FILE_ID_INVALID", "FILE_NAME_INVALID", "FILE_SIZE_INVALID", "FILE_SIZE_MISMATCH",
    "FILE_TOO_LARGE", "USER_TOPIC_ASSIGNMENT_TIMEOUT", "USER_TOPIC_OWNERSHIP_MISMATCH",
    "TELEGRAM_FILE_ID_REQUIRED", "STORAGE_DOCUMENT_REF_INVALID", "STORAGE_MANIFEST_INVALID", "STORAGE_MANIFEST_TOO_LARGE",
    "STORAGE_CHUNK_SIZE_MISMATCH", "STORAGE_FILE_SIZE_MISMATCH", "MESSAGE_ID_INVALID", "TOPIC_ID_INVALID",
    "STORAGE_MANIFEST_TOPIC_MISMATCH", "STORAGE_DELETE_STATE_INVALID", "STORAGE_DELETE_STATE_MISMATCH",
  ]);
  const safeCode = safeCodes.has(normalized.code) ? normalized.code : "STORAGE_UPSTREAM_FAILED";
  res.status(normalized.status).json({ status: "error", code: safeCode });
}

function handleUpstreamError(error: unknown, res: Response): void {
  const message = error instanceof Error ? error.message : "unknown upstream error";
  console.error(`[TGS] upstream failure: ${message}`);
  res.status(502).json({ status: "error", reason: "upstream delivery failed" });
}

main().catch((e) => { console.error(e); process.exit(1); });

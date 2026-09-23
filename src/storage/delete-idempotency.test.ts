import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "stream";
import { buildStorageManifest } from "./chunk-manifest";
import {
  BotChunkFileTransport,
  type BotFileTransportDeps,
  type DeletionStateStore,
} from "../telegram/bot-file-transport";
import type { TelegramRateLimiter } from "../telegram/ratelimiter";

class PersistentDeletionStateStore implements DeletionStateStore {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<unknown> {
    this.values.set(key, value);
    return "OK";
  }
}

function passthroughRateLimiter(): TelegramRateLimiter {
  return { wrap: async <T>(fn: () => Promise<T>) => fn() } as unknown as TelegramRateLimiter;
}

test("Storage delete resumes from persisted refs after manifest deletion response loss", async () => {
  const topicId = 55;
  const manifestMessageId = 300;
  const manifestFileId = "manifest-file-id";
  const chunks = [
    { index: 1, message_id: 100, file_id: "chunk-file-1", bytes: 2 },
    { index: 2, message_id: 101, file_id: "chunk-file-2", bytes: 3 },
  ];
  const manifest = Buffer.from(JSON.stringify(buildStorageManifest(topicId, 5, chunks)), "utf8");
  const stateStore = new PersistentDeletionStateStore();
  const physicallyDeleted = new Set<number>();
  const deleteCalls: number[] = [];
  let manifestReads = 0;
  let loseManifestDeleteResponse = true;

  const deps: BotFileTransportDeps = {
    async sendDocument() {
      throw new Error("UNUSED");
    },
    getFileStream(fileId) {
      manifestReads += 1;
      if (fileId !== manifestFileId) throw new Error("UNEXPECTED_FILE_ID");
      if (physicallyDeleted.has(manifestMessageId)) {
        throw new Error("MANIFEST_SHOULD_NOT_BE_READ_AFTER_RESTART");
      }
      return Readable.from([manifest]);
    },
    async deleteMessage(_chatId, messageId) {
      deleteCalls.push(messageId);
      physicallyDeleted.add(messageId);
      if (messageId === manifestMessageId && loseManifestDeleteResponse) {
        loseManifestDeleteResponse = false;
        throw new Error("SIMULATED_DELETE_RESPONSE_LOSS");
      }
    },
  };

  const firstProcess = new BotChunkFileTransport(passthroughRateLimiter(), deps, stateStore);
  await assert.rejects(
    () => firstProcess.deleteFile("-1001", topicId, manifestMessageId, manifestFileId),
    /SIMULATED_DELETE_RESPONSE_LOSS/,
  );

  assert.equal(manifestReads, 1);
  assert.deepEqual(deleteCalls, [100, 101, 300]);
  assert.deepEqual([...physicallyDeleted].sort((a, b) => a - b), [100, 101, 300]);
  assert.equal(stateStore.values.size, 1);
  const pendingState = JSON.parse([...stateStore.values.values()][0]!) as { completed: boolean };
  assert.equal(pendingState.completed, false);

  const restartedProcess = new BotChunkFileTransport(passthroughRateLimiter(), deps, stateStore);
  await restartedProcess.deleteFile("-1001", topicId, manifestMessageId, manifestFileId);

  assert.equal(manifestReads, 1, "retry must use persisted refs instead of re-reading deleted manifest");
  assert.deepEqual(deleteCalls, [100, 101, 300, 100, 101, 300]);
  const completedState = JSON.parse([...stateStore.values.values()][0]!) as { completed: boolean };
  assert.equal(completedState.completed, true);

  await restartedProcess.deleteFile("-1001", topicId, manifestMessageId, manifestFileId);
  assert.equal(manifestReads, 1);
  assert.deepEqual(deleteCalls, [100, 101, 300, 100, 101, 300], "completed retry must be a no-op");
});

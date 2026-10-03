import test from "node:test";
import assert from "node:assert/strict";
import { Router } from "./router";
import { StorageRegistry } from "../storage/registry";

function registry(): StorageRegistry {
  return {
    registry: {
      groups: {
        G001: {
          telegram_chat_id: "-1001",
          projects: ["P001", "P010", "P011"],
          capacity: { max_projects: 10, max_topics: 1000 },
        },
      },
      projects: {
        P001: { storage_group_id: "G001", topic_prefix: "P001_" },
        P010: { storage_group_id: "G001", topic_prefix: "P010_", topic_name: "10-Development" },
        P011: { storage_group_id: "G001", topic_prefix: "P011_", topic_name: "11-SystemLog" },
      },
    },
    state: {
      P001: {
        P001_error: { topic_id: 3, created_at: "2026-01-01T00:00:00Z", successor_serial: 0 },
        P001_info: { topic_id: 5, created_at: "2026-01-01T00:00:00Z", successor_serial: 0 },
      },
      P010: {
        "10-Development": { topic_id: 10, created_at: "2026-10-03T00:00:00Z", successor_serial: 0 },
      },
      P011: {
        "11-SystemLog": { topic_id: 11, created_at: "2026-10-03T00:00:00Z", successor_serial: 0 },
      },
    },
  } as unknown as StorageRegistry;
}

test("fixed-topic projects route every severity to one Telegram topic", () => {
  const router = new Router(registry());

  const devError = router.resolve("P010", "error");
  const devTrace = router.resolve("P010", "trace");
  assert.equal(devError.topicId, 10);
  assert.equal(devTrace.topicId, 10);
  assert.equal(devError.topicName, "10-Development");
  assert.equal(devTrace.topicName, "10-Development");

  const sysWarn = router.resolve("P011", "warn");
  const sysDebug = router.resolve("P011", "debug");
  assert.equal(sysWarn.topicId, 11);
  assert.equal(sysDebug.topicId, 11);
  assert.equal(sysWarn.topicName, "11-SystemLog");
  assert.equal(sysDebug.topicName, "11-SystemLog");
});

test("legacy severity-routed projects keep their existing behavior", () => {
  const router = new Router(registry());
  assert.equal(router.resolve("P001", "error").topicName, "P001_error");
  assert.equal(router.resolve("P001", "info").topicName, "P001_info");
});

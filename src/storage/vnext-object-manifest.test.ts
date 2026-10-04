import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeVNextObjectManifest,
  parseVNextObjectManifest,
  serializeVNextObjectManifest,
  VNextManifestError,
  VNEXT_OBJECT_MANIFEST_SCHEMA,
} from "./vnext-object-manifest";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function chunk(index: number, bytes: number, sha256 = SHA_B) {
  return {
    index,
    bytes,
    sha256,
    locator: {
      provider_id: "hosted-primary",
      bot_slot_id: "bot-a",
      chat_id: "-100123",
      message_thread_id: 77,
      message_id: index + 100,
      file_id: `file-${index}`,
    },
  };
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    schema: VNEXT_OBJECT_MANIFEST_SCHEMA,
    object_id: "object-1",
    version: 1,
    logical_bytes: 10,
    sha256: SHA_A,
    encryption: { profile: "vault-envelope-v1", key_id: "key-ref-1" },
    layout: "direct",
    chunks: [chunk(1, 10)],
    ...overrides,
  };
}

test("Manifest v2 normalizes logical identity, integrity and structured locator", () => {
  const parsed = normalizeVNextObjectManifest(manifest());
  assert.equal(parsed.schema, VNEXT_OBJECT_MANIFEST_SCHEMA);
  assert.equal(parsed.objectId, "object-1");
  assert.equal(parsed.logicalBytes, 10);
  assert.equal(parsed.chunks[0].locator.chatId, "-100123");
  assert.equal(parsed.chunks[0].locator.messageId, 101);
  assert.equal(parsed.encryption.keyId, "key-ref-1");
});

test("chunked layout requires consecutive indexes and exact logical byte total", () => {
  const parsed = normalizeVNextObjectManifest(manifest({
    layout: "chunked",
    logical_bytes: 30,
    chunks: [chunk(1, 10, SHA_B), chunk(2, 20, SHA_C)],
  }));
  assert.equal(parsed.chunks.length, 2);
  assert.equal(parsed.logicalBytes, 30);

  assert.throws(
    () => normalizeVNextObjectManifest(manifest({
      layout: "chunked",
      logical_bytes: 30,
      chunks: [chunk(1, 10), chunk(3, 20)],
    })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_CHUNK_ORDER_INVALID",
  );

  assert.throws(
    () => normalizeVNextObjectManifest(manifest({
      layout: "chunked",
      logical_bytes: 31,
      chunks: [chunk(1, 10), chunk(2, 20)],
    })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_LOGICAL_BYTES_MISMATCH",
  );
});

test("direct layout cannot hide multiple physical chunks", () => {
  assert.throws(
    () => normalizeVNextObjectManifest(manifest({
      layout: "direct",
      logical_bytes: 30,
      chunks: [chunk(1, 10), chunk(2, 20)],
    })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_DIRECT_LAYOUT_INVALID",
  );
});

test("unknown envelope, chunk and locator fields fail closed", () => {
  assert.throws(
    () => normalizeVNextObjectManifest(manifest({ raw_secret: "must-not-hitchhike" })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_FIELD_UNKNOWN:raw_secret",
  );

  const unknownChunk = chunk(1, 10) as ReturnType<typeof chunk> & { extra?: string };
  unknownChunk.extra = "x";
  assert.throws(
    () => normalizeVNextObjectManifest(manifest({ chunks: [unknownChunk] })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_CHUNK_FIELD_UNKNOWN:extra",
  );

  const unknownLocator = chunk(1, 10);
  (unknownLocator.locator as Record<string, unknown>).token = "secret";
  assert.throws(
    () => normalizeVNextObjectManifest(manifest({ chunks: [unknownLocator] })),
    (error: unknown) => error instanceof VNextManifestError
      && error.code === "MANIFEST_LOCATOR_FIELD_UNKNOWN:token",
  );
});

test("parser requires caller-supplied manifest and chunk bounds", () => {
  const raw = JSON.stringify(manifest());
  const parsed = parseVNextObjectManifest(raw, { maxManifestBytes: 100_000, maxChunks: 8 });
  assert.equal(parsed.objectId, "object-1");

  assert.throws(
    () => parseVNextObjectManifest(raw, { maxManifestBytes: 8, maxChunks: 8 }),
    (error: unknown) => error instanceof VNextManifestError && error.code === "MANIFEST_TOO_LARGE",
  );

  const twoChunks = JSON.stringify(manifest({
    layout: "chunked",
    logical_bytes: 30,
    chunks: [chunk(1, 10), chunk(2, 20)],
  }));
  assert.throws(
    () => parseVNextObjectManifest(twoChunks, { maxManifestBytes: 100_000, maxChunks: 1 }),
    (error: unknown) => error instanceof VNextManifestError && error.code === "MANIFEST_TOO_MANY_CHUNKS",
  );
});

test("serialization round-trips without exposing implementation-only field names", () => {
  const normalized = normalizeVNextObjectManifest(manifest({
    layout: "chunked",
    logical_bytes: 30,
    chunks: [chunk(1, 10), chunk(2, 20)],
  }));
  const raw = serializeVNextObjectManifest(normalized);
  const document = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(document.object_id, "object-1");
  assert.equal("objectId" in document, false);
  const parsed = parseVNextObjectManifest(raw, { maxManifestBytes: 100_000, maxChunks: 8 });
  assert.deepEqual(parsed, normalized);
});

import test from "node:test";
import assert from "node:assert/strict";
import { ProviderCapabilities } from "../providers/provider-registry";
import {
  planVNextObjectTransport,
  VNextObjectTransportPlanError,
} from "./vnext-object-transport-plan";

function capabilities(maxUploadBytes?: number): ProviderCapabilities {
  return {
    schemaVersion: 1,
    ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
  };
}

const policy = { chunkBytes: 4, maxChunks: 10 };

test("object uses direct layout when verified provider capability fits", () => {
  const plan = planVNextObjectTransport({
    logicalBytes: 7,
    capabilities: capabilities(10),
    policy,
  });
  assert.equal(plan.layout, "direct");
  assert.deepEqual(plan.chunks, [{ index: 1, start: 0, endExclusive: 7, bytes: 7 }]);
});

test("object uses chunked layout when direct provider capability does not fit", () => {
  const plan = planVNextObjectTransport({
    logicalBytes: 10,
    capabilities: capabilities(8),
    policy,
  });
  assert.equal(plan.layout, "chunked");
  assert.deepEqual(plan.chunks, [
    { index: 1, start: 0, endExclusive: 4, bytes: 4 },
    { index: 2, start: 4, endExclusive: 8, bytes: 4 },
    { index: 3, start: 8, endExclusive: 10, bytes: 2 },
  ]);
});

test("policy can prefer chunked layout even when direct would fit", () => {
  const plan = planVNextObjectTransport({
    logicalBytes: 7,
    capabilities: capabilities(10),
    policy: { ...policy, preferChunked: true },
  });
  assert.equal(plan.layout, "chunked");
  assert.equal(plan.chunks.length, 2);
});

test("zero-byte object is manifest-only and has no phantom Telegram data chunk", () => {
  const plan = planVNextObjectTransport({
    logicalBytes: 0,
    capabilities: capabilities(10),
    policy,
  });
  assert.deepEqual(plan, { layout: "direct", logicalBytes: 0, chunks: [] });
});

test("missing provider upload capability fails closed", () => {
  assert.throws(
    () => planVNextObjectTransport({ logicalBytes: 1, capabilities: capabilities(), policy }),
    (error: unknown) => error instanceof VNextObjectTransportPlanError
      && error.code === "PROVIDER_MAX_UPLOAD_BYTES_REQUIRED",
  );
});

test("chunk policy may not silently exceed verified provider capability", () => {
  assert.throws(
    () => planVNextObjectTransport({
      logicalBytes: 20,
      capabilities: capabilities(3),
      policy: { chunkBytes: 4, maxChunks: 10 },
    }),
    (error: unknown) => error instanceof VNextObjectTransportPlanError
      && error.code === "OBJECT_CHUNK_BYTES_EXCEEDS_PROVIDER_CAPABILITY",
  );
});

test("chunk count is bounded by injected policy rather than guessed source constant", () => {
  assert.throws(
    () => planVNextObjectTransport({
      logicalBytes: 13,
      capabilities: capabilities(8),
      policy: { chunkBytes: 4, maxChunks: 3 },
    }),
    (error: unknown) => error instanceof VNextObjectTransportPlanError
      && error.code === "OBJECT_CHUNK_COUNT_EXCEEDED",
  );
});

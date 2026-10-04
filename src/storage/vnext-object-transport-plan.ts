import { ProviderCapabilities } from "../providers/provider-registry";
import { VNextManifestLayout } from "./vnext-object-manifest";

export type VNextObjectTransportPolicy = {
  chunkBytes: number;
  maxChunks: number;
  preferChunked?: boolean;
};

export type VNextObjectChunkPlan = {
  index: number;
  start: number;
  endExclusive: number;
  bytes: number;
};

export type VNextObjectTransportPlan = {
  layout: VNextManifestLayout;
  logicalBytes: number;
  chunks: VNextObjectChunkPlan[];
};

export class VNextObjectTransportPlanError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectTransportPlanError";
  }
}

function nonNegativeSafeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new VNextObjectTransportPlanError(code);
  return parsed;
}

function positiveSafeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextObjectTransportPlanError(code);
  return parsed;
}

/**
 * Plans direct-vs-chunked object transport from verified provider capability and
 * injected policy only. No Telegram size, chunk size, or chunk-count threshold is
 * guessed in Source.
 *
 * A zero-byte object is represented as a manifest-only direct object with no data
 * chunks. Non-empty direct objects always have exactly one chunk plan.
 */
export function planVNextObjectTransport(input: {
  logicalBytes: number;
  capabilities: ProviderCapabilities;
  policy: VNextObjectTransportPolicy;
}): VNextObjectTransportPlan {
  const logicalBytes = nonNegativeSafeInt(input.logicalBytes, "OBJECT_LOGICAL_BYTES_INVALID");
  const maxUploadBytes = positiveSafeInt(
    input.capabilities.maxUploadBytes,
    "PROVIDER_MAX_UPLOAD_BYTES_REQUIRED",
  );
  const chunkBytes = positiveSafeInt(input.policy.chunkBytes, "OBJECT_CHUNK_BYTES_INVALID");
  const maxChunks = positiveSafeInt(input.policy.maxChunks, "OBJECT_MAX_CHUNKS_INVALID");
  if (chunkBytes > maxUploadBytes) {
    throw new VNextObjectTransportPlanError("OBJECT_CHUNK_BYTES_EXCEEDS_PROVIDER_CAPABILITY");
  }

  if (logicalBytes === 0) {
    return { layout: "direct", logicalBytes, chunks: [] };
  }

  if (!input.policy.preferChunked && logicalBytes <= maxUploadBytes) {
    return {
      layout: "direct",
      logicalBytes,
      chunks: [{ index: 1, start: 0, endExclusive: logicalBytes, bytes: logicalBytes }],
    };
  }

  const count = Math.ceil(logicalBytes / chunkBytes);
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new VNextObjectTransportPlanError("OBJECT_CHUNK_COUNT_INVALID");
  }
  if (count > maxChunks) {
    throw new VNextObjectTransportPlanError("OBJECT_CHUNK_COUNT_EXCEEDED");
  }

  const chunks: VNextObjectChunkPlan[] = [];
  for (let offset = 0, index = 1; offset < logicalBytes; offset += chunkBytes, index += 1) {
    const bytes = Math.min(chunkBytes, logicalBytes - offset);
    const endExclusive = offset + bytes;
    if (!Number.isSafeInteger(endExclusive)) {
      throw new VNextObjectTransportPlanError("OBJECT_CHUNK_RANGE_INVALID");
    }
    chunks.push({ index, start: offset, endExclusive, bytes });
  }

  if (chunks.length !== count) {
    throw new VNextObjectTransportPlanError("OBJECT_CHUNK_COUNT_INVALID");
  }
  return { layout: "chunked", logicalBytes, chunks };
}

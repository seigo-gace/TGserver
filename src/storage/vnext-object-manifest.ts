export const VNEXT_OBJECT_MANIFEST_SCHEMA = "tgs.object.manifest.v2";

export type VNextManifestLayout = "direct" | "chunked";

export type VNextManifestEncryption = {
  profile: string;
  keyId?: string;
};

export type VNextManifestLocator = {
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId?: number;
  messageId: number;
  fileId?: string;
  fileUniqueId?: string;
};

export type VNextManifestChunk = {
  index: number;
  bytes: number;
  sha256: string;
  locator: VNextManifestLocator;
};

export type VNextObjectManifest = {
  schema: typeof VNEXT_OBJECT_MANIFEST_SCHEMA;
  objectId: string;
  version: number;
  logicalBytes: number;
  sha256: string;
  encryption: VNextManifestEncryption;
  layout: VNextManifestLayout;
  chunks: VNextManifestChunk[];
};

export type VNextManifestParseLimits = {
  maxManifestBytes: number;
  maxChunks: number;
};

export class VNextManifestError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextManifestError";
  }
}

function record(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new VNextManifestError(code);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], code: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) throw new VNextManifestError(`${code}:${key}`);
  }
}

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextManifestError(code);
  return value.trim();
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextManifestError(code);
  return parsed;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new VNextManifestError(code);
  return parsed;
}

function sha256(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new VNextManifestError(code);
  return normalized;
}

function optionalText(value: unknown, code: string): string | undefined {
  if (value === undefined) return undefined;
  return text(value, code);
}

function optionalPositiveInt(value: unknown, code: string): number | undefined {
  if (value === undefined) return undefined;
  return positiveInt(value, code);
}

function normalizeEncryption(value: unknown): VNextManifestEncryption {
  const input = record(value, "MANIFEST_ENCRYPTION_INVALID");
  exactKeys(input, ["profile", "key_id"], "MANIFEST_ENCRYPTION_FIELD_UNKNOWN");
  return {
    profile: text(input.profile, "MANIFEST_ENCRYPTION_PROFILE_INVALID"),
    keyId: optionalText(input.key_id, "MANIFEST_ENCRYPTION_KEY_ID_INVALID"),
  };
}

function normalizeLocator(value: unknown): VNextManifestLocator {
  const input = record(value, "MANIFEST_LOCATOR_INVALID");
  exactKeys(
    input,
    ["provider_id", "bot_slot_id", "chat_id", "message_thread_id", "message_id", "file_id", "file_unique_id"],
    "MANIFEST_LOCATOR_FIELD_UNKNOWN",
  );
  return {
    providerId: text(input.provider_id, "MANIFEST_PROVIDER_ID_INVALID"),
    botSlotId: text(input.bot_slot_id, "MANIFEST_BOT_SLOT_ID_INVALID"),
    chatId: text(input.chat_id, "MANIFEST_CHAT_ID_INVALID"),
    messageThreadId: optionalPositiveInt(input.message_thread_id, "MANIFEST_THREAD_ID_INVALID"),
    messageId: positiveInt(input.message_id, "MANIFEST_MESSAGE_ID_INVALID"),
    fileId: optionalText(input.file_id, "MANIFEST_FILE_ID_INVALID"),
    fileUniqueId: optionalText(input.file_unique_id, "MANIFEST_FILE_UNIQUE_ID_INVALID"),
  };
}

function normalizeChunk(value: unknown, expectedIndex: number): VNextManifestChunk {
  const input = record(value, "MANIFEST_CHUNK_INVALID");
  exactKeys(input, ["index", "bytes", "sha256", "locator"], "MANIFEST_CHUNK_FIELD_UNKNOWN");
  const index = positiveInt(input.index, "MANIFEST_CHUNK_INDEX_INVALID");
  if (index !== expectedIndex) throw new VNextManifestError("MANIFEST_CHUNK_ORDER_INVALID");
  return {
    index,
    bytes: positiveInt(input.bytes, "MANIFEST_CHUNK_BYTES_INVALID"),
    sha256: sha256(input.sha256, "MANIFEST_CHUNK_SHA256_INVALID"),
    locator: normalizeLocator(input.locator),
  };
}

/**
 * Strict Manifest v2 normalizer. Transport limits are intentionally not hardcoded;
 * provider/policy code supplies measured limits to the parser instead.
 */
export function normalizeVNextObjectManifest(value: unknown): VNextObjectManifest {
  const input = record(value, "MANIFEST_INVALID");
  exactKeys(
    input,
    ["schema", "object_id", "version", "logical_bytes", "sha256", "encryption", "layout", "chunks"],
    "MANIFEST_FIELD_UNKNOWN",
  );
  if (input.schema !== VNEXT_OBJECT_MANIFEST_SCHEMA) {
    throw new VNextManifestError("MANIFEST_SCHEMA_UNSUPPORTED");
  }
  const layout = text(input.layout, "MANIFEST_LAYOUT_INVALID");
  if (layout !== "direct" && layout !== "chunked") {
    throw new VNextManifestError("MANIFEST_LAYOUT_INVALID");
  }
  if (!Array.isArray(input.chunks)) throw new VNextManifestError("MANIFEST_CHUNKS_INVALID");

  const logicalBytes = nonNegativeInt(input.logical_bytes, "MANIFEST_LOGICAL_BYTES_INVALID");
  const chunks = input.chunks.map((chunk, offset) => normalizeChunk(chunk, offset + 1));
  if (logicalBytes === 0 && chunks.length !== 0) {
    throw new VNextManifestError("MANIFEST_LOGICAL_BYTES_MISMATCH");
  }
  if (logicalBytes > 0 && chunks.length === 0) {
    throw new VNextManifestError("MANIFEST_CHUNKS_REQUIRED");
  }
  if (layout === "direct" && chunks.length > 1) {
    throw new VNextManifestError("MANIFEST_DIRECT_LAYOUT_INVALID");
  }
  const chunkBytes = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes !== logicalBytes) {
    throw new VNextManifestError("MANIFEST_LOGICAL_BYTES_MISMATCH");
  }

  return {
    schema: VNEXT_OBJECT_MANIFEST_SCHEMA,
    objectId: text(input.object_id, "MANIFEST_OBJECT_ID_INVALID"),
    version: positiveInt(input.version, "MANIFEST_VERSION_INVALID"),
    logicalBytes,
    sha256: sha256(input.sha256, "MANIFEST_SHA256_INVALID"),
    encryption: normalizeEncryption(input.encryption),
    layout,
    chunks,
  };
}

export function parseVNextObjectManifest(
  raw: string,
  limits: VNextManifestParseLimits,
): VNextObjectManifest {
  const maxManifestBytes = positiveInt(limits.maxManifestBytes, "MANIFEST_MAX_BYTES_INVALID");
  const maxChunks = positiveInt(limits.maxChunks, "MANIFEST_MAX_CHUNKS_INVALID");
  if (Buffer.byteLength(raw, "utf8") > maxManifestBytes) {
    throw new VNextManifestError("MANIFEST_TOO_LARGE");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new VNextManifestError("MANIFEST_INVALID_JSON");
  }
  const normalized = normalizeVNextObjectManifest(parsed);
  if (normalized.chunks.length > maxChunks) {
    throw new VNextManifestError("MANIFEST_TOO_MANY_CHUNKS");
  }
  return normalized;
}

export function serializeVNextObjectManifest(manifest: VNextObjectManifest): string {
  const normalized = normalizeVNextObjectManifest({
    schema: manifest.schema,
    object_id: manifest.objectId,
    version: manifest.version,
    logical_bytes: manifest.logicalBytes,
    sha256: manifest.sha256,
    encryption: {
      profile: manifest.encryption.profile,
      ...(manifest.encryption.keyId ? { key_id: manifest.encryption.keyId } : {}),
    },
    layout: manifest.layout,
    chunks: manifest.chunks.map((chunk) => ({
      index: chunk.index,
      bytes: chunk.bytes,
      sha256: chunk.sha256,
      locator: {
        provider_id: chunk.locator.providerId,
        bot_slot_id: chunk.locator.botSlotId,
        chat_id: chunk.locator.chatId,
        ...(chunk.locator.messageThreadId ? { message_thread_id: chunk.locator.messageThreadId } : {}),
        message_id: chunk.locator.messageId,
        ...(chunk.locator.fileId ? { file_id: chunk.locator.fileId } : {}),
        ...(chunk.locator.fileUniqueId ? { file_unique_id: chunk.locator.fileUniqueId } : {}),
      },
    })),
  });

  return JSON.stringify({
    schema: normalized.schema,
    object_id: normalized.objectId,
    version: normalized.version,
    logical_bytes: normalized.logicalBytes,
    sha256: normalized.sha256,
    encryption: {
      profile: normalized.encryption.profile,
      ...(normalized.encryption.keyId ? { key_id: normalized.encryption.keyId } : {}),
    },
    layout: normalized.layout,
    chunks: normalized.chunks.map((chunk) => ({
      index: chunk.index,
      bytes: chunk.bytes,
      sha256: chunk.sha256,
      locator: {
        provider_id: chunk.locator.providerId,
        bot_slot_id: chunk.locator.botSlotId,
        chat_id: chunk.locator.chatId,
        ...(chunk.locator.messageThreadId ? { message_thread_id: chunk.locator.messageThreadId } : {}),
        message_id: chunk.locator.messageId,
        ...(chunk.locator.fileId ? { file_id: chunk.locator.fileId } : {}),
        ...(chunk.locator.fileUniqueId ? { file_unique_id: chunk.locator.fileUniqueId } : {}),
      },
    })),
  });
}

export const STORAGE_CHUNK_BYTES = 19 * 1024 * 1024;
export const STORAGE_MANIFEST_SCHEMA = "astera.storage.chunks.v1";

export type StorageChunkRef = {
  index: number;
  message_id: number;
  file_id: string;
  bytes: number;
};

export type StorageChunkManifest = {
  schema: typeof STORAGE_MANIFEST_SCHEMA;
  topic_id: number;
  file_size: number;
  chunk_size: number;
  chunks: StorageChunkRef[];
};

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(code);
  return parsed;
}

export function buildStorageManifest(topicId: number, fileSize: number, chunks: StorageChunkRef[]): StorageChunkManifest {
  const normalizedTopicId = positiveInt(topicId, "STORAGE_MANIFEST_INVALID");
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) throw new Error("FILE_SIZE_INVALID");
  const normalized = chunks.map((chunk, offset) => {
    const index = positiveInt(chunk.index, "STORAGE_MANIFEST_INVALID");
    const messageId = positiveInt(chunk.message_id, "STORAGE_MANIFEST_INVALID");
    const bytes = positiveInt(chunk.bytes, "STORAGE_MANIFEST_INVALID");
    if (index !== offset + 1 || bytes > STORAGE_CHUNK_BYTES || !chunk.file_id.trim()) {
      throw new Error("STORAGE_MANIFEST_INVALID");
    }
    return { index, message_id: messageId, file_id: chunk.file_id.trim(), bytes };
  });
  const total = normalized.reduce((sum, chunk) => sum + chunk.bytes, 0);
  if (total !== fileSize || (fileSize === 0 && normalized.length !== 0)) {
    throw new Error("STORAGE_MANIFEST_INVALID");
  }
  return {
    schema: STORAGE_MANIFEST_SCHEMA,
    topic_id: normalizedTopicId,
    file_size: fileSize,
    chunk_size: STORAGE_CHUNK_BYTES,
    chunks: normalized,
  };
}

export function parseStorageManifest(raw: string): StorageChunkManifest {
  if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) throw new Error("STORAGE_MANIFEST_TOO_LARGE");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("STORAGE_MANIFEST_INVALID");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("STORAGE_MANIFEST_INVALID");
  const manifest = parsed as Partial<StorageChunkManifest>;
  if (
    manifest.schema !== STORAGE_MANIFEST_SCHEMA ||
    manifest.chunk_size !== STORAGE_CHUNK_BYTES ||
    !Number.isSafeInteger(manifest.topic_id) ||
    Number(manifest.topic_id) <= 0 ||
    !Number.isSafeInteger(manifest.file_size) ||
    Number(manifest.file_size) < 0 ||
    !Array.isArray(manifest.chunks)
  ) {
    throw new Error("STORAGE_MANIFEST_INVALID");
  }
  return buildStorageManifest(Number(manifest.topic_id), Number(manifest.file_size), manifest.chunks as StorageChunkRef[]);
}

import { createHash } from "crypto";
import { LOG_METADATA_FIELDS, LogEntry } from "../types";

/**
 * Legacy-compatible log dedup hash.
 * Metadata-free entries retain the original identity. When searchable metadata
 * is present, it participates in the identity so equal messages from separate
 * runs/workflows do not overwrite one another in the index.
 */
export function computeHash(entry: LogEntry): string {
  const bucket = Math.floor(new Date(entry.timestamp).getTime() / 60000);
  const metadata = entry.metadata
    ? LOG_METADATA_FIELDS
        .filter((field) => entry.metadata?.[field] !== undefined)
        .map((field) => `${field}=${entry.metadata?.[field]}`)
        .join("|")
    : "";
  const base = `${entry.project_id}|${entry.message}|${bucket}`;
  return createHash("sha256")
    .update(metadata ? `${base}|${metadata}` : base)
    .digest("hex")
    .slice(0, 16);
}

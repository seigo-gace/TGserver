import { createHash } from "crypto";
import { LogEntry } from "../types";

/**
 * Legacy-compatible log dedup hash.
 * Kept pure so correctness/domain tests do not load runtime config or secrets.
 */
export function computeHash(entry: LogEntry): string {
  const bucket = Math.floor(new Date(entry.timestamp).getTime() / 60000);
  return createHash("sha256")
    .update(`${entry.project_id}|${entry.message}|${bucket}`)
    .digest("hex")
    .slice(0, 16);
}

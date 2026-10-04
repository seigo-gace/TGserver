import { createHash } from "crypto";
import type { LogEntry } from "../types";

export function computeHash(entry: LogEntry): string {
  const bucket = Math.floor(new Date(entry.timestamp).getTime() / 60000); // 1分バケット
  return createHash("sha256")
    .update(`${entry.project_id}|${entry.message}|${bucket}`)
    .digest("hex").slice(0, 16);
}

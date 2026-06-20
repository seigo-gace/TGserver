import { LogEntry, Severity } from "../types";

export function classify(entry: LogEntry): LogEntry {
  let sev = entry.severity.toLowerCase() as Severity;
  // hintによる昇格ルール（判定ではなくルールベース・KB-0008）
  if (entry.hint && /\b(critical|fatal)\b/i.test(entry.hint)) sev = "error";
  return { ...entry, severity: sev };
}

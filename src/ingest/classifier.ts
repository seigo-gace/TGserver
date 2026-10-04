import { LogEntry, Severity } from "../types";

const FAILURE_WORDS = /\b(?:FAIL(?:ED|URE)?|ERROR|UNKNOWN|BLOCKED)\b/i;
const NON_ZERO_EXIT = /\bexit[_ -]?code\b\s*["']?\s*[:=]\s*["']?(?!0(?:\D|$))\d+/i;

export function containsAuditFailure(message: string): boolean {
  return FAILURE_WORDS.test(message) || NON_ZERO_EXIT.test(message);
}

export function classify(entry: LogEntry): LogEntry {
  let sev = entry.severity.toLowerCase() as Severity;
  // hintによる昇格ルール（判定ではなくルールベース・KB-0008）
  if (entry.hint && /\b(critical|fatal)\b/i.test(entry.hint)) sev = "error";
  return { ...entry, severity: sev };
}

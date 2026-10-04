export const SCHEDULER_OPERATION_CLASSES = [
  "CONTROL",
  "RECOVERY",
  "EVENT_HIGH",
  "EVENT_NORMAL",
  "OBJECT_WRITE",
  "OBJECT_READ",
  "REPLICA",
  "INDEX_SIDE_EFFECT",
] as const;

export type SchedulerOperationClass = typeof SCHEDULER_OPERATION_CLASSES[number];

const CLASS_SET = new Set<string>(SCHEDULER_OPERATION_CLASSES);

export function normalizeSchedulerOperationClass(value: unknown): SchedulerOperationClass {
  if (typeof value !== "string") throw new Error("SCHEDULER_OPERATION_CLASS_INVALID");
  const normalized = value.trim();
  if (!CLASS_SET.has(normalized)) throw new Error("SCHEDULER_OPERATION_CLASS_INVALID");
  return normalized as SchedulerOperationClass;
}

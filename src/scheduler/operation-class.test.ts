import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSchedulerOperationClass,
  SCHEDULER_OPERATION_CLASSES,
} from "./operation-class";

test("all documented vNext operation classes normalize exactly", () => {
  for (const value of SCHEDULER_OPERATION_CLASSES) {
    assert.equal(normalizeSchedulerOperationClass(` ${value} `), value);
  }
});

test("unknown or non-string operation class fails closed", () => {
  assert.throws(() => normalizeSchedulerOperationClass("EVENT_UNKNOWN"));
  assert.throws(() => normalizeSchedulerOperationClass(""));
  assert.throws(() => normalizeSchedulerOperationClass(1));
});

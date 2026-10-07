import assert from "node:assert/strict";
import test from "node:test";
import { isDevelopmentEventAuthorizationValid } from "./development-event-auth";

test("development event authorization fails closed and accepts only the dedicated bearer value", () => {
  const expected = "Bearer development-event-secret";
  assert.equal(isDevelopmentEventAuthorizationValid(undefined, expected), false);
  assert.equal(isDevelopmentEventAuthorizationValid("", expected), false);
  assert.equal(isDevelopmentEventAuthorizationValid("Basic development-event-secret", expected), false);
  assert.equal(isDevelopmentEventAuthorizationValid("Bearer wrong-secret", expected), false);
  assert.equal(isDevelopmentEventAuthorizationValid("Bearer development-event-secret", ""), false);
  assert.equal(isDevelopmentEventAuthorizationValid("Bearer development-event-secret", "development-event-secret"), false);
  assert.equal(isDevelopmentEventAuthorizationValid("Bearer development-event-secret", expected), true);
});

import test from "node:test";
import assert from "node:assert/strict";
import { registrationSnapshot } from "./registration-snapshot";

test("loaded snapshot stays stable when later input changes; no physical identifiers are disclosed", () => {
  const registry = { projects: { P001: { name: "日本語" } } };
  const snapshot = registrationSnapshot(registry, { P001: { topic_id: 321 } }, { repos: {} });
  registry.projects.P001.name = "Changed";
  assert.notEqual(snapshot.registry_sha256, registrationSnapshot(registry, {}, {}).registry_sha256);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.ok(!JSON.stringify(snapshot).includes("topic_id"));
  assert.match(snapshot.state_sha256, /^[a-f0-9]{64}$/);
});

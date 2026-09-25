import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("DebugAI uses dedicated P004 runtime and P005 KB projects without collisions", () => {
  const registryPath = path.resolve(__dirname, "../../storage-registry.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const group = registry.groups.G001;
  assert.ok(group);
  assert.ok(group.projects.includes("P004"));
  assert.ok(group.projects.includes("P005"));
  assert.equal(registry.projects.P004.name, "debug-ai-runtime");
  assert.equal(registry.projects.P004.storage_group_id, "G001");
  assert.equal(registry.projects.P004.topic_prefix, "P004_");
  assert.equal(registry.projects.P005.name, "debug-ai-kb");
  assert.equal(registry.projects.P005.storage_group_id, "G001");
  assert.equal(registry.projects.P005.topic_prefix, "P005_");
  assert.equal(new Set(group.projects).size, group.projects.length);
  assert.ok(group.projects.length <= group.capacity.max_projects);
});

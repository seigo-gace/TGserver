import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("dedicated runtime projects use unique routes and stay within group capacity", () => {
  const registryPath = path.resolve(__dirname, "../../storage-registry.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const group = registry.groups.G001;
  assert.ok(group);

  for (const projectId of ["P004", "P005", "P006", "P010", "P011"]) {
    assert.ok(group.projects.includes(projectId));
    assert.equal(registry.projects[projectId].storage_group_id, "G001");
    assert.equal(registry.projects[projectId].topic_prefix, `${projectId}_`);
  }

  assert.equal(registry.projects.P004.name, "debug-ai-runtime");
  assert.equal(registry.projects.P005.name, "debug-ai-kb");
  assert.equal(registry.projects.P006.name, "deterministic-japanese-parser-mcp");
  assert.equal(registry.projects.P010.name, "development-log");
  assert.equal(registry.projects.P010.topic_name, "10-Development");
  assert.equal(registry.projects.P011.name, "system-log");
  assert.equal(registry.projects.P011.topic_name, "11-SystemLog");
  assert.equal(registry.projects.P007, undefined);
  assert.equal(registry.projects.P008, undefined);
  assert.equal(registry.projects.P009, undefined);
  assert.equal(new Set(group.projects).size, group.projects.length);
  assert.ok(group.projects.length <= group.capacity.max_projects);
});

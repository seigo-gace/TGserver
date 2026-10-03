import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("dedicated runtime projects use unique routes and stay within group capacity", () => {
  const registryPath = path.resolve(__dirname, "../../storage-registry.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const group = registry.groups.G001;
  assert.ok(group);

  for (const projectId of ["P004", "P005", "P006", "P007", "P008"]) {
    assert.ok(group.projects.includes(projectId));
    assert.equal(registry.projects[projectId].storage_group_id, "G001");
    assert.equal(registry.projects[projectId].topic_prefix, `${projectId}_`);
  }

  assert.equal(registry.projects.P004.name, "debug-ai-runtime");
  assert.equal(registry.projects.P005.name, "debug-ai-kb");
  assert.equal(registry.projects.P006.name, "deterministic-japanese-parser-mcp");
  assert.equal(registry.projects.P007.name, "gace-development");
  assert.equal(registry.projects.P008.name, "gace-server");
  assert.equal(new Set(group.projects).size, group.projects.length);
  assert.equal(new Set(Object.values(registry.projects).map((project: any) => project.topic_prefix)).size, Object.keys(registry.projects).length);
  assert.ok(group.projects.length <= group.capacity.max_projects);
  assert.ok(group.projects.length * 5 <= group.capacity.max_topics);
});

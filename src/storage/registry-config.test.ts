import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("dedicated runtime projects use unique routes and stay within group capacity", () => {
  const registryPath = path.resolve(__dirname, "../../storage-registry.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const group = registry.groups.G001;
  assert.ok(group);

  for (const projectId of ["P004", "P005", "P006", "P007", "P008", "P009", "P010"]) {
    assert.ok(group.projects.includes(projectId));
    assert.equal(registry.projects[projectId].storage_group_id, "G001");
    assert.equal(registry.projects[projectId].topic_prefix, `${projectId}_`);
  }

  assert.equal(registry.projects.P004.name, "debug-ai-runtime");
  assert.equal(registry.projects.P005.name, "debug-ai-kb");
  assert.equal(registry.projects.P006.name, "deterministic-japanese-parser-mcp");
  assert.equal(registry.projects.P007.name, "asteria");
  assert.equal(registry.projects.P008.name, "server-core");
  assert.equal(registry.projects.P009.name, "ai-core");
  assert.equal(registry.projects.P010.name, "astera-app");
  assert.equal(new Set(group.projects).size, group.projects.length);
  assert.equal(group.projects.length, group.capacity.max_projects);
});

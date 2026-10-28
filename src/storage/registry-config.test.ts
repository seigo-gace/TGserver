import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("TGserver ZERO groups keep unique project routes within per-group capacity", () => {
  const registryPath = path.resolve(__dirname, "../../storage-registry.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const g001 = registry.groups.G001;
  const g002 = registry.groups.G002;
  assert.ok(g001);
  assert.ok(g002);

  const expectedG001 = ["P004", "P005", "P006", "P007", "P008", "P009", "P010"];
  for (const projectId of expectedG001) {
    assert.ok(g001.projects.includes(projectId));
    assert.equal(registry.projects[projectId].storage_group_id, "G001");
    assert.equal(registry.projects[projectId].topic_prefix, `${projectId}_`);
  }

  const expectedG002 = ["P011", "P012", "P013", "P014", "P015"];
  for (const projectId of expectedG002) {
    assert.ok(g002.projects.includes(projectId));
    assert.equal(registry.projects[projectId].storage_group_id, "G002");
    assert.equal(registry.projects[projectId].topic_prefix, `${projectId}_`);
  }

  assert.equal(registry.projects.P004.name, "debug-ai-runtime");
  assert.equal(registry.projects.P005.name, "debug-ai-kb");
  assert.equal(registry.projects.P006.name, "deterministic-japanese-parser-mcp");
  assert.equal(registry.projects.P007.name, "asteria");
  assert.equal(registry.projects.P008.name, "server-core");
  assert.equal(registry.projects.P009.name, "ai-core");
  assert.equal(registry.projects.P010.name, "astera-app");
  assert.equal(registry.projects.P011.name, "libral-vault");
  assert.equal(registry.projects.P012.name, "modular-catalog");
  assert.equal(registry.projects.P013.name, "webhook-gateway");
  assert.equal(registry.projects.P014.name, "gace-dev-kb");
  assert.equal(registry.projects.P015.name, "gserver");

  const groups = Object.values(registry.groups) as Array<{
    projects: string[];
    capacity: { max_projects: number };
  }>;

  for (const group of groups) {
    assert.equal(new Set(group.projects).size, group.projects.length);
    assert.ok(group.projects.length <= group.capacity.max_projects);
  }

  const allAssigned = groups.flatMap((group) => group.projects);
  assert.equal(new Set(allAssigned).size, allAssigned.length);
  assert.equal(g001.projects.length, g001.capacity.max_projects);
  assert.equal(g002.projects.length, 5);
});

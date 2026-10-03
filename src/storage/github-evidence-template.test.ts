import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../..");

test("GitHub evidence template is read-only, bounded, and uses shared routes", () => {
  const workflow = fs.readFileSync(
    path.join(root, "clients/github-actions/tgserver-read-evidence-template.yml"),
    "utf8",
  );
  const queryExample = JSON.parse(
    fs.readFileSync(path.join(root, "clients/github-actions/tgserver-evidence-query.example.json"), "utf8"),
  );
  const registry = JSON.parse(fs.readFileSync(path.join(root, "storage-registry.json"), "utf8"));

  assert.match(workflow, /TGSERVER_LANE=READ_ONLY/);
  assert.match(workflow, /\/health/);
  assert.match(workflow, /\/search/);
  assert.doesNotMatch(workflow, /\/ingest(?:\b|\/)/);
  assert.doesNotMatch(workflow, /\/ingest\/bulk/);
  assert.match(workflow, /limit<1\|\|limit>100/);
  assert.match(workflow, /queries\.length>20/);
  assert.match(workflow, /retention-days: 3/);
  assert.match(workflow, /SECRET_VALUE_OUTPUT=NONE/);

  assert.ok(Array.isArray(queryExample.queries));
  assert.ok(queryExample.queries.length >= 1);
  for (const query of queryExample.queries) {
    assert.match(String(query.project_id), /^P\d+$/);
    assert.ok(Number(query.limit) >= 1 && Number(query.limit) <= 100);
  }

  assert.equal(registry.projects.P007.name, "gace-development");
  assert.equal(registry.projects.P007.topic_prefix, "P007_");
  assert.equal(registry.projects.P008.name, "gace-server");
  assert.equal(registry.projects.P008.topic_prefix, "P008_");
});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { inferFormat, isCandidateFile, parseArgs, scanRoots } = require('./tgserver-zero-backfill-inventory');

test('backfill inventory accepts only explicit bounded roots/options', () => {
  assert.deepEqual(parseArgs(['--root', '/tmp/a', '--root', '/tmp/b', '--max-depth', '4', '--max-files', '12', '--docker']), {
    roots: ['/tmp/a', '/tmp/b'],
    maxDepth: 4,
    maxFiles: 12,
    includeDocker: true,
  });
  assert.throws(() => parseArgs([]), /at least one --root/);
  assert.throws(() => parseArgs(['--root', '/tmp/a', '--max-files', '0']), /positive integer/);
  assert.throws(() => parseArgs(['--root', '/tmp/a', '--unknown']), /unknown argument/);
});

test('candidate detection is narrow and format inference is metadata-only', () => {
  assert.equal(isCandidateFile('/srv/app/runtime.log'), true);
  assert.equal(isCandidateFile('/srv/app/parser.jsonl'), true);
  assert.equal(isCandidateFile('/srv/app/stdout'), true);
  assert.equal(isCandidateFile('/srv/app/package.json'), false);
  assert.equal(inferFormat('/srv/app/parser.jsonl'), 'json-lines-candidate');
  assert.equal(inferFormat('/srv/app/runtime.log.1'), 'text-log-candidate');
});

test('filesystem scan never reads log content and skips build/dependency trees', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tgzero-backfill-'));
  const projects = path.join(tmp, 'projects');
  const app = path.join(projects, 'demo');
  fs.mkdirSync(path.join(app, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules', 'pkg'), { recursive: true });
  const secretMarker = 'MUST_NOT_APPEAR_IN_INVENTORY_OUTPUT';
  fs.writeFileSync(path.join(app, 'logs', 'runtime.jsonl'), `${secretMarker}\n`, 'utf8');
  fs.writeFileSync(path.join(app, 'node_modules', 'pkg', 'debug.log'), secretMarker, 'utf8');
  fs.writeFileSync(path.join(app, 'README.md'), secretMarker, 'utf8');

  const result = scanRoots([projects], { maxDepth: 6, maxFiles: 10 });
  assert.equal(result.truncated, false);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].project_hint, 'demo');
  assert.equal(result.candidates[0].format_candidate, 'json-lines-candidate');
  assert.equal(result.candidates[0].content_read, false);
  assert.equal(JSON.stringify(result).includes(secretMarker), false);
  assert.equal(result.roots[0].directories_skipped >= 1, true);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('filesystem scan is bounded by max-files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tgzero-backfill-bound-'));
  for (let i = 0; i < 5; i += 1) fs.writeFileSync(path.join(tmp, `run-${i}.log`), 'x');
  const result = scanRoots([tmp], { maxDepth: 2, maxFiles: 2 });
  assert.equal(result.candidates.length, 2);
  assert.equal(result.truncated, true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

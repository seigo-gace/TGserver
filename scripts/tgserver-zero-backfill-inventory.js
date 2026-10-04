#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SCHEMA = 'tgserver-zero-backfill-inventory.v1';
const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_FILES = 500;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.cache', '.pytest_cache', '__pycache__']);

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function inferFormat(filePath) {
  const name = path.basename(filePath).toLowerCase();
  if (name.endsWith('.jsonl') || name.endsWith('.ndjson')) return 'json-lines-candidate';
  if (name.endsWith('.json')) return 'json-candidate';
  if (name.endsWith('.log') || name.includes('.log.')) return 'text-log-candidate';
  if (name.endsWith('.out') || name === 'stdout') return 'stdout-text-candidate';
  if (name.endsWith('.err') || name === 'stderr') return 'stderr-text-candidate';
  return 'unknown-log-candidate';
}

function isCandidateFile(filePath) {
  const name = path.basename(filePath).toLowerCase();
  return (
    name.endsWith('.log') ||
    name.includes('.log.') ||
    name.endsWith('.jsonl') ||
    name.endsWith('.ndjson') ||
    name.endsWith('.out') ||
    name.endsWith('.err') ||
    name === 'stdout' ||
    name === 'stderr' ||
    /^log[-_.]/.test(name) ||
    /[-_.]log[-_.]/.test(name)
  );
}

function inferProject(filePath, roots) {
  const normalized = path.resolve(filePath);
  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    const relative = path.relative(resolvedRoot, normalized);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const first = relative.split(path.sep)[0];
    if (path.basename(resolvedRoot) === 'projects' && first) return first;
    if (path.basename(resolvedRoot) === 'logs') return 'workspace-logs';
  }
  return 'unknown';
}

function scanRoots(roots, options = {}) {
  const maxDepth = Math.max(0, Math.min(Number(options.maxDepth ?? DEFAULT_MAX_DEPTH), 12));
  const maxFiles = Math.max(1, Math.min(Number(options.maxFiles ?? DEFAULT_MAX_FILES), 5000));
  const candidates = [];
  const rootSummaries = [];
  let truncated = false;

  function walk(current, depth, root, summary) {
    if (truncated || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      summary.errors.push({ path: current, code: error && error.code ? error.code : 'READ_FAILED' });
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        summary.symlinks_skipped += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          summary.directories_skipped += 1;
          continue;
        }
        walk(full, depth + 1, root, summary);
        continue;
      }
      if (!entry.isFile() || !isCandidateFile(full)) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (error) {
        summary.errors.push({ path: full, code: error && error.code ? error.code : 'STAT_FAILED' });
        continue;
      }
      candidates.push({
        project_hint: inferProject(full, roots),
        path: full,
        bytes: stat.size,
        mtime: iso(stat.mtimeMs),
        format_candidate: inferFormat(full),
        content_read: false,
        event_time_source: 'UNKNOWN_CONTENT_NOT_READ',
        sanitization_required: 'TO_BE_CLASSIFIED_BEFORE_REPLAY',
        replay_state: 'INVENTORY_ONLY_NOT_APPROVED'
      });
      summary.candidate_files += 1;
      summary.candidate_bytes += stat.size;
      if (candidates.length >= maxFiles) truncated = true;
    }
  }

  for (const rawRoot of roots) {
    const root = path.resolve(rawRoot);
    const summary = {
      path: root,
      exists: fs.existsSync(root),
      candidate_files: 0,
      candidate_bytes: 0,
      directories_skipped: 0,
      symlinks_skipped: 0,
      errors: []
    };
    rootSummaries.push(summary);
    if (!summary.exists) continue;
    let stat;
    try {
      stat = fs.statSync(root);
    } catch (error) {
      summary.errors.push({ path: root, code: error && error.code ? error.code : 'STAT_FAILED' });
      continue;
    }
    if (!stat.isDirectory()) {
      summary.errors.push({ path: root, code: 'ROOT_NOT_DIRECTORY' });
      continue;
    }
    walk(root, 0, root, summary);
    if (truncated) break;
  }

  candidates.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)) || a.path.localeCompare(b.path));
  return { roots: rootSummaries, candidates, truncated, max_depth: maxDepth, max_files: maxFiles };
}

function dockerInventory() {
  try {
    const text = execFileSync('docker', ['ps', '-a', '--format', '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}'], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    const containers = [];
    for (const line of text ? text.split(/\r?\n/) : []) {
      const [id, name, image, status] = line.split('|');
      let logType = null;
      let logPath = null;
      try {
        const inspected = execFileSync('docker', ['inspect', '--format', '{{.HostConfig.LogConfig.Type}}|{{.LogPath}}', id], {
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'pipe']
        }).trim();
        [logType, logPath] = inspected.split('|');
      } catch {
        logType = 'INSPECT_FAILED';
      }
      let logBytes = null;
      let logMtime = null;
      if (logPath) {
        try {
          const stat = fs.statSync(logPath);
          logBytes = stat.size;
          logMtime = iso(stat.mtimeMs);
        } catch {
          // Docker log paths are often root-owned. Metadata remains NOT_READABLE rather than guessed.
        }
      }
      containers.push({ id, name, image, status, log_driver: logType, log_path: logPath || null, log_bytes: logBytes, log_mtime: logMtime });
    }
    return { available: true, content_read: false, containers };
  } catch (error) {
    return { available: false, content_read: false, error: error && error.code ? String(error.code) : 'DOCKER_UNAVAILABLE', containers: [] };
  }
}

function parseArgs(argv) {
  const roots = [];
  let maxDepth = DEFAULT_MAX_DEPTH;
  let maxFiles = DEFAULT_MAX_FILES;
  let includeDocker = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('--root requires a path');
      roots.push(value);
    } else if (arg === '--max-depth') {
      maxDepth = Number(argv[++i]);
    } else if (arg === '--max-files') {
      maxFiles = Number(argv[++i]);
    } else if (arg === '--docker') {
      includeDocker = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (roots.length === 0) throw new Error('at least one --root is required');
  if (!Number.isInteger(maxDepth) || maxDepth < 0) throw new Error('--max-depth must be a non-negative integer');
  if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new Error('--max-files must be a positive integer');
  return { roots, maxDepth, maxFiles, includeDocker };
}

function buildInventory(args) {
  const scan = scanRoots(args.roots, { maxDepth: args.maxDepth, maxFiles: args.maxFiles });
  return {
    schema: SCHEMA,
    generated_at: new Date().toISOString(),
    purpose: 'TGserver ZERO historical-log backfill preflight inventory',
    mutation_performed: false,
    log_content_read: false,
    backfill_performed: false,
    ...scan,
    docker: args.includeDocker ? dockerInventory() : { inspected: false },
    next_gate: 'CLASSIFY_EACH_SOURCE_BEFORE_ANY_REPLAY'
  };
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(buildInventory(args), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ schema: SCHEMA, status: 'FAIL', error: error instanceof Error ? error.message : String(error) })}\n`);
    process.exitCode = 2;
  }
}

module.exports = { SCHEMA, buildInventory, dockerInventory, inferFormat, isCandidateFile, parseArgs, scanRoots };
if (require.main === module) main();

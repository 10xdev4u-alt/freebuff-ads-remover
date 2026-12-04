#!/usr/bin/env node
// Fails when `git status --porcelain` lists a file larger than 10 MiB.
//
// The upstream-heal workflow opens a bot PR that adds corpus/, config/ and
// receipts/. A runaway artifact in those paths must stop before GitHub's
// 100 MiB hard limit. This replaces an inline shell guard whose `while` body
// ended on a failing `[ -f ] && [ size ] && echo` test: under `set -e
// -o pipefail` every ordinary small delta made the loop return 1, so the step
// failed silently whenever the heal actually produced changes.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const LIMIT_BYTES = 10 * 1024 * 1024;

/** Changed paths from porcelain v1, rename-aware and unquoted. */
export function changedPaths(porcelain) {
  const out = [];
  for (const line of porcelain.split('\n')) {
    if (line.trim() === '') continue;
    let file = line.slice(3);
    // "R  old -> new" carries both sides; only the new path exists on disk.
    if (file.includes(' -> ')) file = file.split(' -> ').pop();
    if (file.startsWith('"') && file.endsWith('"')) {
      file = file.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    out.push(file);
  }
  return out;
}

export function findLargeFiles(cwd = process.cwd(), limit = LIMIT_BYTES) {
  const porcelain = execFileSync('git', ['status', '--porcelain'], {
    cwd,
    encoding: 'utf8',
  });
  const large = [];
  for (const file of changedPaths(porcelain)) {
    let size;
    try {
      size = statSync(join(cwd, file)).size;
    } catch {
      continue; // deleted path or a directory entry
    }
    if (size > limit) large.push({ file, size });
  }
  return large;
}

const invoked = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (invoked === import.meta.url) {
  let large;
  try {
    large = findLargeFiles();
  } catch (error) {
    process.stderr.write(`large-file guard: git status failed: ${error.message}\n`);
    process.exit(1);
  }
  if (large.length > 0) {
    const listing = large.map(({ file, size }) => `${file} (${size} bytes)`).join(', ');
    process.stderr.write(`large files: ${listing}\n`);
    process.exit(1);
  }
}

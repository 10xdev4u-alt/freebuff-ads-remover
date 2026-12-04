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

/**
 * Changed paths from porcelain v1 with `-z`.
 *
 * `-z` emits NUL-terminated records with raw paths, so arrows, tabs and
 * non-ASCII bytes survive untouched. A rename/copy record is `XY new\0old\0`;
 * only the destination exists on disk, so consume and drop the origin.
 */
export function changedPaths(porcelain) {
  const records = porcelain.split('\0');
  const out = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record) continue;
    const status = record.slice(0, 2);
    if (status.includes('R') || status.includes('C')) i += 1;
    out.push(record.slice(3));
  }
  return out;
}

export function findLargeFiles(cwd = process.cwd(), limit = LIMIT_BYTES) {
  // `--untracked-files=all` keeps git from collapsing a new directory to one
  // `dir/` entry, which would hide an oversized file inside it.
  const porcelain = execFileSync(
    'git',
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    { cwd, encoding: 'utf8' },
  );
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

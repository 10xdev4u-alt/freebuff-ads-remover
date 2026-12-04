import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The upstream-heal workflow fails when a >10 MiB artifact would ride along in
// the bot PR. The guard must stay quiet on ordinary small edits: a delta is
// the normal case, and a guard that fails on it blocks every heal.
const script = join(process.cwd(), 'scripts', 'check-large-files.mjs');
const LIMIT = 10 * 1024 * 1024;

function run(cwd: string) {
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
}

describe('large-file guard', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'far-large-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    writeFileSync(join(dir, 'corpus.jsonl'), '{"path":"/api/ad/break"}\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('passes on a clean tree', () => {
    expect(run(dir).status).toBe(0);
  });

  it('passes when a small file changed', () => {
    appendFileSync(join(dir, 'corpus.jsonl'), '{"path":"/api/ad/impression"}\n');
    const result = run(dir);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('fails on an untracked file over the limit', () => {
    writeFileSync(join(dir, 'runaway.bin'), Buffer.alloc(LIMIT + 1, 1));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('runaway.bin');
  });

  it('fails on a tracked file that grew over the limit', () => {
    writeFileSync(join(dir, 'corpus.jsonl'), Buffer.alloc(LIMIT + 1, 1));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('corpus.jsonl');
  });

  it('fails on an oversized file inside a new untracked directory', () => {
    // Default porcelain collapses this to `?? receipts/new-run/`, so a size
    // check of the directory entry would miss the file.
    const nested = join(dir, 'receipts', 'new-run');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'runaway.json'), Buffer.alloc(LIMIT + 1, 1));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('receipts/new-run/runaway.json');
  });

  it('fails on an oversized file whose name contains an arrow', () => {
    // Default porcelain quotes this as `"a -> b.bin"`; splitting on " -> "
    // would yield a phantom `b.bin"` and skip the real file.
    writeFileSync(join(dir, 'a -> b.bin'), Buffer.alloc(LIMIT + 1, 1));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('a -> b.bin');
  });

  it('fails on an oversized renamed file', () => {
    writeFileSync(join(dir, 'old.bin'), Buffer.alloc(LIMIT + 1, 1));
    execFileSync('git', ['add', 'old.bin'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'big'], { cwd: dir });
    execFileSync('git', ['mv', 'old.bin', 'new.bin'], { cwd: dir });
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('new.bin');
  });

  it('is the guard the workflow actually runs', () => {
    const workflow = readFileSync(
      join(process.cwd(), '.github', 'workflows', 'upstream-proof.yml'),
      'utf8',
    );
    expect(workflow).toMatch(
      /- name: Large-file guard\n\s+run: node scripts\/check-large-files\.mjs/,
    );
  });
});

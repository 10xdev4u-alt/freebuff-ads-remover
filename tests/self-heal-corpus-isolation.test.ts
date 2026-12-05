import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(__dirname, '..');
const fixture = path.join(repo, 'tests', 'fixtures', 'payload-gap', 'resources');
const corpusFiles = ['corpus/golden.jsonl', 'corpus/manifest.json'];
const digest = (rel: string) => createHash('sha256').update(fs.readFileSync(path.join(repo, rel))).digest('hex');

// A heal refreshes the corpus it gates against. Six test files used to heal
// fixtures against the *shared* repo corpus and then back it up/restore it.
// Running as parallel files, one file could restore another file's mutation, so
// `npm test` intermittently left the committed corpus poisoned and unrelated
// gate tests failed. --corpus-dir makes each heal own its baseline instead.
describe('self-heal corpus isolation', () => {
  beforeAll(() => {
    if (!fs.existsSync(path.join(repo, 'dist', 'candidates.js'))) {
      execFileSync('npm', ['run', 'build'], { cwd: repo, stdio: 'inherit' });
    }
  });

  it('refreshes --corpus-dir and leaves the shared repo corpus untouched', () => {
    const before = corpusFiles.map(digest);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-isolation-'));
    const corpusDir = path.join(tmp, 'corpus');
    try {
      execFileSync(process.execPath, [
        'scripts/self-heal.mjs',
        '--resources', fixture,
        '--out', path.join(tmp, 'rules.json'),
        '--corpus-dir', corpusDir,
        '--json',
      ], { cwd: repo, encoding: 'utf8' });

      expect(corpusFiles.map(digest)).toEqual(before);
      // The heal really did refresh its own baseline; otherwise a no-op would
      // pass this test for the wrong reason.
      const healedCorpus = fs.readFileSync(path.join(corpusDir, 'golden.jsonl'), 'utf8');
      expect(healedCorpus).toContain('/api/ad/wave29-proof');
      expect(fs.existsSync(path.join(corpusDir, 'manifest.json'))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

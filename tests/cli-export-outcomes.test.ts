import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli.js';

const oldDir = process.env.FREEBUFF_CONFIG_DIR;
let dir: string;
let outDir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-export-outcomes-'));
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-export-out-'));
  process.env.FREEBUFF_CONFIG_DIR = dir;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
  else process.env.FREEBUFF_CONFIG_DIR = oldDir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
});

const row = (at: number, route: string): string => JSON.stringify({
  v: 1, at, healHash: 'h', route, suppressed: true,
});
const target = () => path.join(outDir, 'outcomes.json');
const routes = () => (JSON.parse(fs.readFileSync(target(), 'utf8')) as Array<{ route: string }>)
  .map((r) => r.route);

describe('export-outcomes CLI', () => {
  it('exports the whole log, including a rotated segment', () => {
    fs.writeFileSync(
      path.join(dir, 'outcomes.jsonl.1'),
      [row(1, '/api/ad/a'), row(2, '/api/ad/b')].join('\n') + '\n',
    );
    fs.writeFileSync(path.join(dir, 'outcomes.jsonl'), row(3, '/api/ad/c') + '\n');

    expect(runCli(['export-outcomes', '--out', target()])).toBe(0);
    expect(routes()).toEqual(['/api/ad/a', '/api/ad/b', '/api/ad/c']);
  });

  it('skips a crash-truncated tail instead of failing the export', () => {
    fs.writeFileSync(
      path.join(dir, 'outcomes.jsonl'),
      [row(1, '/api/ad/a'), '{"v":1,"at":2,"healHash'].join('\n') + '\n',
    );

    expect(runCli(['export-outcomes', '--out', target()])).toBe(0);
    expect(routes()).toEqual(['/api/ad/a']);
  });
});

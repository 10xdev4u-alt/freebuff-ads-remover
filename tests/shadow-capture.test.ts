import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShadowCapture, readCaptureLines } from '../src/shadow-capture.js';

describe('ShadowCapture', () => {
  it('hashes origin', () => {
    expect(ShadowCapture.hashOrigin('https://freebuff.com')).toMatch(/^sha256:[0-9a-f]{16}$/);
  });
  it('scrubs query by default', () => {
    const r = ShadowCapture.scrubPath('https://freebuff.com/api/ad/policy?token=secret', true);
    expect(r.path).toBe('/api/ad/policy');
    expect(r.path).not.toContain('secret');
  });
  it('records when enabled', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp, scrubQuery: true });
    expect(sc.isEnabled()).toBe(true);
    sc.record({ at: Date.now(), method: 'GET', path: '/api/ad/policy', originHash: 'sha256:x', session: 'default', decision: { blocked: true }, ms: 1 });
    const content = fs.readFileSync(path.join(tmp, 'capture.jsonl'), 'utf8');
    expect(content).toContain('/api/ad/policy');
    expect(content).not.toContain('token');
  });
  it('reads rotated segments oldest-first around the active file', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-ring-'));
    const file = path.join(tmp, 'capture.jsonl');
    fs.writeFileSync(`${file}.2`, '{"v":1,"at":1}\n');
    fs.writeFileSync(`${file}.1`, '{"v":1,"at":2}\n');
    fs.writeFileSync(file, '{"v":1,"at":3}\n');

    const lines = readCaptureLines(file);
    expect(lines.map((l) => (JSON.parse(l) as { at: number }).at)).toEqual([1, 2, 3]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('starts a new line after a crash-torn tail', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-torn-'));
    const file = path.join(tmp, 'capture.jsonl');
    fs.writeFileSync(file, '{"v":1,"at":1');
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp });
    sc.record({ at: 2, method: 'GET', path: '/api/ad/after', originHash: 'h', session: 's', decision: { blocked: true }, ms: 1 });

    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(() => { JSON.parse(lines[1] ?? ''); }).not.toThrow();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('disabled does not record', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc2-'));
    const sc = new ShadowCapture({ enabled: false, captureDir: tmp });
    sc.record({ at: Date.now(), method: 'GET', path: '/x', originHash: 'h', session: 's', decision: { blocked: false }, ms: 0 });
    expect(fs.existsSync(path.join(tmp, 'capture.jsonl'))).toBe(false);
  });
  it('returns to the default capture dir when captureDir is cleared', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-clear-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    const oldProfile = process.env.FREEBUFF_PROFILE;
    process.env.FREEBUFF_CONFIG_DIR = path.join(base, 'cfg');
    delete process.env.FREEBUFF_PROFILE;
    try {
      const custom = path.join(base, 'custom');
      const sc = new ShadowCapture({ enabled: true, captureDir: custom });
      const entry = {
        at: 1, method: 'GET', path: '/before', originHash: 'h', session: 's',
        decision: { blocked: false }, ms: 0,
      };
      sc.record(entry);
      sc.updateConfig({ captureDir: '' });
      sc.record({ ...entry, path: '/after' });

      expect(fs.readFileSync(path.join(custom, 'capture.jsonl'), 'utf8')).not.toContain('/after');
      expect(fs.readFileSync(path.join(base, 'cfg', 'captures', 'capture.jsonl'), 'utf8')).toContain('/after');
    } finally {
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      if (oldProfile !== undefined) process.env.FREEBUFF_PROFILE = oldProfile;
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('caps the file when maxFiles is 1', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mf1-'));
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp, maxFileBytes: 400, maxFiles: 1 });
    const entry = {
      method: 'GET', path: `/${'x'.repeat(240)}`, originHash: 'h', session: 's',
      decision: { blocked: false }, ms: 0,
    };
    for (let i = 0; i < 30; i++) sc.record({ at: i, ...entry });

    expect(fs.statSync(path.join(tmp, 'capture.jsonl')).size).toBeLessThanOrEqual(400);
    expect(fs.existsSync(path.join(tmp, 'capture.jsonl.1'))).toBe(false);
  });

  it('prunes legacy segments when maxFiles is 1', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mf1-legacy-'));
    for (let i = 1; i <= 4; i++) fs.writeFileSync(path.join(tmp, `capture.jsonl.${String(i)}`), '{"v":1}\n');
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp, maxFileBytes: 400, maxFiles: 1 });
    const entry = {
      method: 'GET', path: `/${'x'.repeat(240)}`, originHash: 'h', session: 's',
      decision: { blocked: false }, ms: 0,
    };
    for (let i = 0; i < 30; i++) sc.record({ at: i, ...entry });

    // A .1 inherited from an earlier maxFiles >= 2 run cannot age out via
    // rotate(), so the cap must remove it here.
    expect(fs.readdirSync(tmp).filter((name) => name.startsWith('capture.jsonl.'))).toEqual([]);
  });

  it('prunes segments above a lowered maxFiles', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mf-lowered-'));
    for (let i = 1; i <= 19; i++) fs.writeFileSync(path.join(tmp, `capture.jsonl.${String(i)}`), '{"v":1}\n');
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp, maxFileBytes: 400, maxFiles: 20 });
    sc.updateConfig({ maxFiles: 5 });
    const entry = {
      method: 'GET', path: `/${'x'.repeat(240)}`, originHash: 'h', session: 's',
      decision: { blocked: false }, ms: 0,
    };
    for (let i = 0; i < 10; i++) sc.record({ at: i, ...entry });

    const indexes = fs.readdirSync(tmp)
      .filter((name) => name.startsWith('capture.jsonl.'))
      .map((name) => Number(name.slice('capture.jsonl.'.length)));
    expect(indexes.filter((index) => index >= 5)).toEqual([]);
  });

  it('does not delete non-segment suffixes that Number() would parse', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mf-suffix-'));
    // captureDir is user-configurable; only decimal segment names are ours.
    const foreign = ['capture.jsonl.1e2', 'capture.jsonl.0x10', 'capture.jsonl.+7', 'capture.jsonl.notes'];
    for (const name of foreign) fs.writeFileSync(path.join(tmp, name), 'keep\n');
    fs.writeFileSync(path.join(tmp, 'capture.jsonl.1'), '{"v":1}\n');
    const sc = new ShadowCapture({ enabled: true, captureDir: tmp, maxFileBytes: 400, maxFiles: 1 });
    const entry = {
      method: 'GET', path: `/${'x'.repeat(240)}`, originHash: 'h', session: 's',
      decision: { blocked: false }, ms: 0,
    };
    for (let i = 0; i < 30; i++) sc.record({ at: i, ...entry });

    const left = fs.readdirSync(tmp).filter((name) => name.startsWith('capture.jsonl.'));
    expect(left.sort()).toEqual([...foreign].sort());
  });

  it('dryRun flag', () => {
    const sc = new ShadowCapture({ enabled: true, dryRun: true });
    expect(sc.isDryRun()).toBe(true);
  });
});

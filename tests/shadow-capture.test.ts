import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShadowCapture } from '../src/shadow-capture.js';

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

  it('dryRun flag', () => {
    const sc = new ShadowCapture({ enabled: true, dryRun: true });
    expect(sc.isDryRun()).toBe(true);
  });
});

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { replay } from '../src/replay.js';
import { runCli } from '../src/cli.js';
import type { ShadowEntry } from '../src/shadow-capture.js';

function entry(path: string, blocked: boolean): ShadowEntry {
  return { v: 1, at: 1, method: 'GET', path, originHash: 'h', session: 's', decision: { blocked }, ms: 1 };
}

describe('replay dry-run captures', () => {
  it('labels a dry-run ad by its endpoint rather than blocked=false', () => {
    const dryRunAd: ShadowEntry = {
      ...entry('/api/ad/policy', false),
      decision: {
        blocked: false, surface: 'sponsorBreak', stage: 'policy', endpoint: '/api/ad/policy',
      },
    };
    const r = replay([dryRunAd, entry('/healthz', false)], {
      isBlocked: (p: string) => p.startsWith('/api/ad/'), endpoints: 1,
    });
    expect(r.capture).toEqual({ entries: 2, ads: 1, controls: 1 });
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.falsePositives).toEqual([]);
    expect(r.pass).toBe(true);
  });

  it('does not score an unblocked ad-shaped request as a control', () => {
    // The capture predates the heal: the ad-shaped route was recorded as a
    // miss, and the current registry blocks it. That is the shield working,
    // not a false positive.
    const r = replay([entry('/api/ad/newroute', false), entry('/healthz', false)], {
      isBlocked: (p: string) => p === '/api/ad/newroute', endpoints: 1,
    });
    expect(r.capture).toEqual({ entries: 2, ads: 0, controls: 1 });
    expect(r.falsePositives).toEqual([]);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.pass).toBe(true);
  });
});

describe('replay rotated capture segments', () => {
  it('does not pass when the only evidence of a regression rotated out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-ring-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enabled: true }));
      const capture = path.join(dir, 'capture.jsonl');
      // The writer moved the earlier ad into a retained segment; the active
      // file only holds a later control.
      fs.writeFileSync(`${capture}.1`, JSON.stringify({
        v: 1, at: 1, method: 'GET', path: '/api/ad/zzz-regression', originHash: 'h', session: 's',
        decision: { blocked: true }, ms: 1,
      }) + '\n');
      fs.writeFileSync(capture, JSON.stringify({
        v: 1, at: 2, method: 'GET', path: '/healthz', originHash: 'h', session: 's',
        decision: { blocked: false }, ms: 1,
      }) + '\n');

      const rc = runCli(['replay', '--capture', capture]);
      const report = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as {
        capture: { entries: number; ads: number }; recall: number; pass: boolean; missedAds: unknown[];
      };
      expect(rc).toBe(1);
      expect(report.capture.entries).toBe(2);
      expect(report.capture.ads).toBe(1);
      expect(report.missedAds).toHaveLength(1);
      expect(report.pass).toBe(false);
    } finally {
      log.mockRestore();
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('replay host-based blocks', () => {
  it('does not report a host block as missed against the same rule set', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-host-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enabled: true, adHosts: ['ads.example.com'] }));
      const capture = path.join(dir, 'capture.jsonl');
      fs.writeFileSync(capture, JSON.stringify({
        v: 1, at: 1, method: 'GET', path: '/logo.png', originHash: 'h', session: 's',
        decision: { blocked: true, endpoint: 'ads.example.com' }, ms: 1,
      }) + '\n');
      const rc = runCli(['replay', '--capture', capture]);
      const report = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as {
        capture: { ads: number }; recall: number; pass: boolean; missedAds: unknown[];
      };
      expect(rc).toBe(0);
      expect(report.capture.ads).toBe(1);
      expect(report.missedAds).toEqual([]);
      expect(report.recall).toBe(1);
      expect(report.pass).toBe(true);
    } finally {
      log.mockRestore();
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('replay opt-in update blocks', () => {
  it('does not report an absolute-endpoint update block as missed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-updates-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enabled: true, blockUpdates: true }));
      const capture = path.join(dir, 'capture.jsonl');
      fs.writeFileSync(capture, JSON.stringify({
        v: 1, at: 1, method: 'GET', path: '/api/desktop/updates', originHash: 'h', session: 's',
        decision: {
          blocked: true, surface: 'sponsorBreak', stage: 'inventory',
          endpoint: 'https://freebuff.com/api/desktop/updates',
        },
        ms: 1,
      }) + '\n');
      const rc = runCli(['replay', '--capture', capture]);
      const report = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as {
        capture: { ads: number }; recall: number; pass: boolean; missedAds: unknown[];
      };
      expect(rc).toBe(0);
      expect(report.capture.ads).toBe(1);
      expect(report.missedAds).toEqual([]);
      expect(report.recall).toBe(1);
      expect(report.pass).toBe(true);
    } finally {
      log.mockRestore();
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('replay effective feed rules', () => {
  it('does not report a feed-healed block as missed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-feed-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enabled: true }));
      fs.writeFileSync(path.join(dir, 'feed-rules.json'), JSON.stringify({
        addEndpoints: ['/api/ad/newroute'], addSelectors: {}, source: 'feed:38',
      }));
      const capture = path.join(dir, 'capture.jsonl');
      fs.writeFileSync(capture, JSON.stringify({
        v: 1, at: 1, method: 'GET', path: '/api/ad/newroute', originHash: 'h', session: 's',
        decision: {
          blocked: true, surface: 'sponsorBreak', stage: 'inventory', endpoint: '/api/ad/newroute',
        },
        ms: 1,
      }) + '\n');
      const rc = runCli(['replay', '--capture', capture]);
      const report = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as {
        recall: number; missedAds: unknown[]; pass: boolean;
      };
      expect(rc).toBe(0);
      expect(report.missedAds).toEqual([]);
      expect(report.recall).toBe(1);
      expect(report.pass).toBe(true);
    } finally {
      log.mockRestore();
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('replay', () => {
  it('perfect precision and recall', () => {
    const entries = [entry('/api/ad/policy', true), entry('/healthz', false)];
    const matcher = { isBlocked: (p: string) => p.startsWith('/api/ad/'), endpoints: 1 };
    const r = replay(entries, matcher);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.pass).toBe(true);
  });
  it('false positive fails precision', () => {
    const entries = [entry('/healthz', false)];
    const matcher = { isBlocked: () => true, endpoints: 1 };
    const r = replay(entries, matcher);
    expect(r.precision).toBe(0);
    expect(r.pass).toBe(false);
    expect(r.falsePositives).toHaveLength(1);
  });
  it('missed ad fails recall', () => {
    const entries = [entry('/api/ad/policy', true)];
    const matcher = { isBlocked: () => false, endpoints: 0 };
    const r = replay(entries, matcher);
    expect(r.recall).toBe(0);
    expect(r.missedAds).toHaveLength(1);
  });
  it('empty capture passes', () => {
    const r = replay([], { isBlocked: () => false, endpoints: 0 });
    expect(r.pass).toBe(true);
  });
});

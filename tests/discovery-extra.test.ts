import { describe, it, expect } from 'vitest';
import { discover } from '../src/discovery.js';
import type { ShadowEntry } from '../src/shadow-capture.js';

function entry(path: string, blocked = false): ShadowEntry {
  return { v: 1, at: 1, method: 'GET', path, originHash: 'h', session: 's', decision: { blocked }, ms: 1 };
}

describe('discovery extra branches', () => {
  it('rejects ad-token paths that contain a non-ad word', () => {
    const entries = [
      entry('/api/admin/ad-panel'),
      entry('/api/admin/ad-panel'),
      entry('/api/admin/ad-panel'),
    ];
    expect(discover(entries, 3)).toHaveLength(0);
  });

  it('does not propose protected first-party segments as ad candidates', () => {
    const entries = [
      ...Array.from({ length: 3 }, () => entry('/api/threads/recent')),
      ...Array.from({ length: 3 }, () => entry('/api/profile/ads')),
    ];
    expect(discover(entries, 3)).toEqual([]);
  });

  it('does not propose first-party routes whose names merely contain "ad"', () => {
    const entries = [
      ...Array.from({ length: 3 }, () => entry('/api/desktop-notifications/read')),
      ...Array.from({ length: 3 }, () => entry('/api/telemetry/funnel')),
    ];
    expect(discover(entries, 3)).toEqual([]);
  });

  it('does not propose dry-run would-blocks as new candidates', () => {
    // Dry-run captures record blocked:false for a matched ad but keep the
    // matched rule in decision.endpoint (see replay.ts); the path is covered.
    const entries: ShadowEntry[] = Array.from({ length: 3 }, () => ({
      ...entry('/api/ad/break'),
      decision: { blocked: false, endpoint: '/api/ad/break' },
    }));
    expect(discover(entries, 3)).toEqual([]);
  });

  it('sorts candidates by count descending', () => {
    const entries = [
      entry('/api/ad/common'),
      entry('/api/ad/common'),
      entry('/api/ad/common'),
      entry('/api/ad/rare'),
      entry('/api/ad/rare'),
      entry('/api/ad/rare'),
      entry('/api/ad/rare'),
    ];
    const candidates = discover(entries, 2);
    expect(candidates[0]?.path).toBe('/api/ad/rare');
    expect(candidates[0]?.count).toBe(4);
  });
});

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  RECEIPT_MAX_FUTURE_MS,
  orderByReceiptTime,
} from '../scripts/lib/live-receipt.mjs';
import { isoWithOffset } from './iso-offset';

describe('orderByReceiptTime', () => {
  it('orders by the parsed instant when the ISO strings disagree', () => {
    const newer = Date.now() - 60 * 60 * 1000;
    const older = Date.now() - 2 * 60 * 60 * 1000;
    const olderAt = isoWithOffset(older, 2);
    const newerAt = new Date(newer).toISOString();
    // The offset wall time is an hour ahead of the newer Z time, so a lexical
    // sort picks the older receipt.
    expect(olderAt > newerAt).toBe(true);

    const ordered = orderByReceiptTime([
      { name: 'older', at: olderAt },
      { name: 'newer', at: newerAt },
    ]);

    expect(ordered.map((entry) => entry.item.name)).toEqual(['newer', 'older']);
    expect(ordered[0]?.t).toBe(Date.parse(newerAt));
  });

  it('orders fractional-second precision by the instant', () => {
    const whole: string = '2026-01-01T00:00:00Z';
    const half: string = '2026-01-01T00:00:00.500Z';
    // Lexically "…00Z" > "…00.500Z" because 'Z' sorts after '.'; the half-second
    // instant is later.
    expect(whole > half).toBe(true);
    expect(orderByReceiptTime([{ at: whole }, { at: half }])[0]?.item.at).toBe(half);
  });

  it('sorts an unparseable timestamp last so it cannot win', () => {
    const ordered = orderByReceiptTime([
      { at: 'not-a-date' },
      { at: '2026-01-01T00:00:00Z' },
    ]);

    expect(ordered.map((entry) => entry.item.at)).toEqual(['2026-01-01T00:00:00Z', 'not-a-date']);
    expect(Number.isFinite(ordered[0]?.t)).toBe(true);
    expect(Number.isFinite(ordered[1]?.t)).toBe(false);
  });

  it('keeps every parseable receipt and reports its instant', () => {
    const items = [
      { at: '2026-01-01T00:00:00Z' },
      { at: '2026-01-03T00:00:00Z' },
      { at: '2026-01-02T00:00:00Z' },
    ];
    const ordered = orderByReceiptTime(items);
    expect(ordered.map((entry) => entry.item.at)).toEqual([
      '2026-01-03T00:00:00Z',
      '2026-01-02T00:00:00Z',
      '2026-01-01T00:00:00Z',
    ]);
    expect(ordered.map((entry) => entry.t)).toEqual(ordered.map((entry) => Date.parse(entry.item.at)));
  });
});

describe('the clock-skew budget', () => {
  it('is one constant shared by every freshness gate', () => {
    expect(RECEIPT_MAX_FUTURE_MS).toBe(5 * 60 * 1000);

    const scripts = path.join(process.cwd(), 'scripts');
    // Each gate used to spell the five minutes as `5 * 60 * 1000`. A future
    // change to the shared budget would silently leave those gates behind, so
    // pin that they all import the constant instead.
    for (const file of ['ledger-check.mjs', 'release-gate.mjs', 'feed-sync.mjs', 'check-runtime-load.mjs']) {
      const source = fs.readFileSync(path.join(scripts, file), 'utf8');
      expect(source, file).toContain('RECEIPT_MAX_FUTURE_MS');
      expect(source, file).not.toMatch(/5\s*\*\s*60\s*\*\s*1000/);
      // A respelled literal must not sneak the budget back in either.
      expect(source, file).not.toMatch(/-\s*300000\b/);
    }
  });
});

import { describe, it, expect } from 'vitest';
import { AdInterceptor } from '../src/interceptor.js';
import { Logger } from '../src/logger.js';
import { StatsStore } from '../src/stats-store.js';
import { DEFAULT_CONFIG } from '../src/types.js';

const logger = new Logger('error', false);
const URL = 'https://freebuff.com/api/v1/ads/proposal';

const withSurfaces = (patch: Record<string, boolean>): AdInterceptor =>
  new AdInterceptor(
    { ...DEFAULT_CONFIG, surfaces: { ...DEFAULT_CONFIG.surfaces, ...patch } },
    logger,
  );

describe('v1 content routes carry their canonical surface and stage', () => {
  it('reports v1 proposal as showcase/bid, not sponsorBreak/inventory', () => {
    const stats = new StatsStore(() => 1000);
    const ic = new AdInterceptor(DEFAULT_CONFIG, logger, stats);
    const r = ic.intercept(URL, 'POST');
    expect(r.blocked).toBe(true);
    expect(r.surface).toBe('showcase');
    expect(r.stage).toBe('bid');
    expect(stats.snapshot().bySurface.showcase).toBe(1);
    expect(stats.snapshot().bySurface.sponsorBreak).toBe(0);
    expect(stats.snapshot().byStage.bid).toBe(1);
  });

  it('gates v1 proposal by showcase, not by sponsorBreak', () => {
    // The user turned off showcase ads: the route they opted out of must pass.
    expect(withSurfaces({ showcase: false }).intercept(URL, 'POST').blocked).toBe(false);
    // The user turned off full-screen breaks but kept showcase: still block.
    const kept = withSurfaces({ sponsorBreak: false, showcase: true }).intercept(URL, 'POST');
    expect(kept.blocked).toBe(true);
    expect(kept.surface).toBe('showcase');
  });

  it('keeps isAdUrl in parity so redirect chains agree with intercept', () => {
    const off = withSurfaces({ showcase: false });
    expect(off.intercept(URL, 'POST').blocked).toBe(off.isAdUrl(URL));
  });

  it('sees an encoded v1 path and leaves tracking/controls alone', () => {
    const r = new AdInterceptor(DEFAULT_CONFIG, logger).intercept(
      'https://freebuff.com/api/%76%31/ads/proposal', 'POST',
    );
    expect(r.surface).toBe('showcase');
    expect(r.stage).toBe('bid');

    const tracking = new AdInterceptor(DEFAULT_CONFIG, logger)
      .intercept('https://freebuff.com/api/v1/ads/impression', 'POST');
    expect(tracking.stage).toBe('delivery');

    expect(new AdInterceptor(DEFAULT_CONFIG, logger)
      .intercept('https://freebuff.com/api/account/usage', 'GET').blocked).toBe(false);
  });

  it('labels and gates v1 invitation tracking by invitation', () => {
    const on = withSurfaces({ invitation: true, sponsorBreak: false });
    const r = on.intercept('https://freebuff.com/api/v1/ads/invitation/click', 'POST');
    expect(r.blocked).toBe(true);
    expect(r.surface).toBe('invitation');
    expect(r.stage).toBe('promo');

    const off = withSurfaces({ invitation: false, sponsorBreak: true });
    expect(off.intercept('https://freebuff.com/api/v1/ads/invitation/click', 'POST').blocked).toBe(false);
  });

  it('records every v1 content block under its canonical endpoint', () => {
    const stats = new StatsStore(() => 1000);
    const ic = new AdInterceptor(DEFAULT_CONFIG, logger, stats);
    const blocked = ['proposal', 'partner', 'prefs'].map((route) =>
      ic.intercept(`https://freebuff.com/api/v1/ads/${route}`, 'POST'));

    expect(blocked.map((r) => r.endpoint)).toEqual([
      '/api/ad/proposal', '/api/ad/partner', '/api/ad/proposal-prefs',
    ]);
    expect(stats.snapshot().byEndpoint).toEqual({
      '/api/ad/proposal': 1,
      '/api/ad/partner': 1,
      '/api/ad/proposal-prefs': 1,
    });

    // The bare prefix has no content route to resolve to; keep its own key.
    expect(ic.intercept('https://freebuff.com/api/v1/ads', 'POST').endpoint).toBe('/api/v1/ads');
  });
});

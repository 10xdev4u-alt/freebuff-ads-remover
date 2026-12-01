import { describe, it, expect, beforeEach } from 'vitest';
import { AdInterceptor } from '../src/interceptor.js';
import { Logger } from '../src/logger.js';
import { DEFAULT_CONFIG } from '../src/types.js';
import { RuleRegistry } from '../src/rule-registry.js';
import { StatsStore } from '../src/stats-store.js';

describe('tracking exception vs ad host rules', () => {
  let logger: Logger;

  beforeEach(() => {
    logger = new Logger('error', false);
  });

  it('blocks a tracking path on a configured ad host when blockTracking is off', () => {
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['ads.example.com'] }, logger,
    );
    const result = interceptor.intercept('https://ads.example.com/api/ad/impression', 'GET');
    expect(result.blocked).toBe(true);
    expect(result.reason).toBe('Ad host: ads.example.com');
    expect(result.stage).toBe('delivery');
    expect(result.surface).toBe('sponsorBreak');
    expect(interceptor.isAdUrl('https://ads.example.com/api/ad/impression')).toBe(true);
  });

  it('classifies a host-blocked URL by its pathname, not its query', () => {
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['ads.example.com'] }, logger,
    );
    const result = interceptor.intercept('https://ads.example.com/api/ad/impression?x=/api/ad/billboard', 'GET');
    expect(result.surface).toBe('sponsorBreak');
    expect(result.stage).toBe('delivery');
  });

  it('decodes an encoded host-blocked path before classifying', () => {
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['ads.example.com'] }, logger,
    );
    const result = interceptor.intercept('https://ads.example.com/api/ad/%70roposal', 'GET');
    expect(result.surface).toBe('showcase');
    expect(result.stage).toBe('bid');
  });

  it('labels a host-blocked request with its canonical stage and surface', () => {
    const stats = new StatsStore(() => 1000);
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['ads.example.com'] }, logger, stats,
    );
    const result = interceptor.intercept('https://ads.example.com/api/ad/proposal', 'GET');
    expect(result.stage).toBe('bid');
    expect(result.surface).toBe('showcase');
    const snap = stats.snapshot();
    expect(snap.byStage.bid).toBe(1);
    expect(snap.bySurface.showcase).toBe(1);
  });

  it('blocks a tracking path on a healed host rule when blockTracking is off', () => {
    const registry = new RuleRegistry();
    registry.apply({
      addEndpoints: [], addHosts: ['ads.example.com'], addSelectors: {}, source: 'ci-healed:test',
    });
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false }, logger, undefined, undefined, registry,
    );
    expect(interceptor.intercept('https://ads.example.com/api/ad/break-event', 'POST').blocked).toBe(true);
    expect(interceptor.isAdUrl('https://ads.example.com/api/ad/break-event')).toBe(true);
  });

  it('still allows tracking on an unconfigured host when blockTracking is off', () => {
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['ads.example.com'] }, logger,
    );
    expect(interceptor.intercept('https://metrics.example.net/api/ad/impression', 'GET').blocked).toBe(false);
    expect(interceptor.isAdUrl('https://metrics.example.net/api/ad/impression')).toBe(false);
  });

  it('still allows first-party tracking even when the host is configured', () => {
    const interceptor = new AdInterceptor(
      { ...DEFAULT_CONFIG, blockTracking: false, adHosts: ['freebuff.com'] }, logger,
    );
    expect(interceptor.intercept('https://freebuff.com/api/ad/impression', 'GET').blocked).toBe(false);
    expect(interceptor.isAdUrl('https://freebuff.com/api/ad/impression')).toBe(false);
  });
});

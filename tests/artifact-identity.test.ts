import { describe, it, expect } from 'vitest';
import {
  ruleFingerprint,
  sameRules,
  withStableSource,
  baselineChanged,
} from '../scripts/lib/artifact-identity.mjs';

// A zero-gap daily heal used to rewrite the artifact's `source` stamp and the
// baseline's `generatedAt`, which re-hashed the shipped artifact and opened a
// heal PR that broke every hash the ledger pins. These helpers make that churn
// impossible: metadata alone is not a change.
describe('artifact identity', () => {
  it('ignores source and version in the fingerprint', () => {
    const a = { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 'ci-healed:unknown' };
    const b = { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 'ci-healed:0.0.209', version: 2 };
    expect(ruleFingerprint(a)).toBe(ruleFingerprint(b));
    expect(sameRules(a, b)).toBe(true);
  });

  it('treats rule changes as changes regardless of order', () => {
    const a = { addEndpoints: ['/api/ad/b', '/api/ad/a'], addSelectors: {} };
    const b = { addEndpoints: ['/api/ad/a', '/api/ad/b'], addSelectors: {} };
    expect(sameRules(a, b)).toBe(true);
    expect(sameRules(a, { ...b, addEndpoints: [...b.addEndpoints, '/api/ad/c'] })).toBe(false);
  });

  it('keeps the old source stamp when nothing changed', () => {
    const existing = { addEndpoints: [], addSelectors: {}, source: 'ci-healed:unknown' };
    const next = { addEndpoints: [], addSelectors: {}, source: 'ci-healed:0.0.209' };
    expect(withStableSource(existing, next)).toEqual(existing);
  });

  it('stamps the new source when rules changed', () => {
    const existing = { addEndpoints: [], addSelectors: {}, source: 'ci-healed:unknown' };
    const next = { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 'ci-healed:0.0.209' };
    expect(withStableSource(existing, next)).toEqual(next);
  });

  it('ignores generatedAt when comparing baselines', () => {
    const routes = ['/api/chat'];
    const classifications = { '/api/chat': { candidate: false } };
    const a = { version: 1, generatedAt: '2026-12-01T00:00:00Z', payloadVersion: '0.0.209', routes, classifications };
    const b = { version: 1, generatedAt: '2026-12-04T00:00:00Z', payloadVersion: '0.0.209', routes, classifications };
    expect(baselineChanged(a, b)).toBe(false);
    expect(baselineChanged(a, { ...b, payloadVersion: '0.0.210' })).toBe(true);
    expect(baselineChanged(a, { ...b, routes: [...routes, '/api/new'] })).toBe(true);
    expect(baselineChanged(a, { ...b, classifications: { '/api/chat': { candidate: true } } })).toBe(true);
    expect(baselineChanged(null, b)).toBe(true);
  });
});

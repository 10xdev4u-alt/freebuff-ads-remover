import { describe, it, expect } from 'vitest';
import {
  ruleFingerprint,
  sameRules,
  withStableSource,
  baselineChanged,
  sameHealReceipt,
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

  it('compares the evidence a heal receipt binds, not the clock or delta', () => {
    const base = {
      version: '1.29.0',
      payloadVersion: '0.0.209',
      corpusHash: 'sha256:corpus',
      artifactHash: 'sha256:artifact',
      addedEndpoints: ['/api/ad/x'],
      gate: { pass: true, recall: 1, precision: 1 },
      domGaps: [],
      provenance: 'machine',
      at: '2026-12-04T00:00:00.000Z',
    };
    const rerun = {
      ...base,
      version: '1.30.0',
      addedEndpoints: [],
      at: '2026-12-04T01:00:00.000Z',
    };
    expect(sameHealReceipt(base, rerun)).toBe(true);
    expect(sameHealReceipt(base, { ...rerun, corpusHash: 'sha256:new-corpus' })).toBe(false);
    expect(sameHealReceipt(base, { ...rerun, artifactHash: 'sha256:new-artifact' })).toBe(false);
  });

  it('treats a changed verdict, payload or provenance as a new receipt', () => {
    const base = {
      payloadVersion: '0.0.209',
      corpusHash: 'sha256:corpus',
      artifactHash: 'sha256:artifact',
      gate: { pass: true },
      domGaps: [],
      provenance: 'machine',
      at: '2026-12-04T00:00:00.000Z',
    };
    expect(sameHealReceipt(base, { ...base, payloadVersion: '0.0.210' })).toBe(false);
    expect(sameHealReceipt(base, { ...base, gate: { pass: false } })).toBe(false);
    expect(sameHealReceipt(base, { ...base, domGaps: ['ad-slot'] })).toBe(false);
    expect(sameHealReceipt(base, { ...base, provenance: 'manual' })).toBe(false);
  });

  it('never calls a missing receipt bound', () => {
    expect(sameHealReceipt(null, { artifactHash: 'sha256:a' })).toBe(false);
    expect(sameHealReceipt({ artifactHash: 'sha256:a' }, null)).toBe(false);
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

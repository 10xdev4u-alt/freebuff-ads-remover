import { describe, it, expect } from 'vitest';
import { classifyRoute, CONTROL_ROUTES } from '../src/candidates.js';

describe('candidate classifier', () => {
  it('flags a renamed monetize route as a candidate', () => {
    const r = classifyRoute('/api/monetize/impression');
    expect(r.candidate).toBe(true);
    expect(r.confidence).toBeGreaterThanOrEqual(0.35);
    expect(r.signals.join(' ')).toContain('monetize');
  });

  it('does not flag a control route', () => {
    const r = classifyRoute('/healthz');
    expect(r.candidate).toBe(false);
    expect(CONTROL_ROUTES.has('/healthz')).toBe(true);
  });

  it('is deterministic', () => {
    expect(classifyRoute('/api/ad/break')).toEqual(classifyRoute('/api/ad/break'));
  });

  it('uses call-site context to raise confidence', () => {
    const base = classifyRoute('/api/foo');
    const boosted = classifyRoute('/api/foo', { module: 'ad-banner', params: ['placement'] });
    expect(boosted.confidence).toBeGreaterThan(base.confidence);
  });

  it('rejects a hyphenated protected segment', () => {
    const r = classifyRoute('/api/survey-events');
    expect(r.candidate).toBe(false);
    expect(r.signals).toContain('not-ad-segment');
  });

  it('ignores the bare /api/ad/ base path', () => {
    const r = classifyRoute('/api/ad/');
    expect(r.candidate).toBe(false);
    expect(r.signals).toContain('ignore-base-path');
    expect(classifyRoute('/api/ad/policy').candidate).toBe(true);
  });

  it('treats a generic surveys endpoint as a control, not an ad', () => {
    // Bundled PostHog analytics calls `${host}/api/surveys/`. The bare word
    // "surveys" is an ad token, so the classifier used to flag it; blocking it
    // would break product surveys without removing an ad. Sponsored surveys
    // have their own explicit route and stay ad-shaped.
    for (const route of ['/api/surveys', '/api/surveys/']) {
      const r = classifyRoute(route);
      expect(r.candidate, route).toBe(false);
      expect(r.signals, route).toContain('control-list');
    }
    expect(classifyRoute('/api/sponsored-survey').candidate).toBe(true);
    // The control is exact: a subpath is not covered by the allow-list.
    expect(classifyRoute('/api/surveys/policy').candidate).toBe(true);
  });

  it('matches controls regardless of a trailing slash or case', () => {
    for (const route of ['/healthz/', '/api/account/usage/', '/API/ACCOUNT/USAGE']) {
      const r = classifyRoute(route);
      expect(r.candidate, route).toBe(false);
      expect(r.signals, route).toContain('control-list');
    }
  });
});

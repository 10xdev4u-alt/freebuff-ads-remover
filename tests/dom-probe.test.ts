// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { buildDomRemoverScript } from '../src/dom-remover.js';
import { buildDomProbeScript } from '../src/dom-probe.js';
import { AD_CSS_SELECTORS } from '../src/types.js';

interface ProbeResult {
  pass: boolean;
  installed: boolean;
  lightRemoved: boolean;
  shadowRemoved: boolean;
  controlSurvived: boolean;
}

const api = (): { teardown(): void } | undefined =>
  (window as unknown as { __farBuffDomArmor?: { teardown(): void } }).__farBuffDomArmor;

afterEach(() => {
  api()?.teardown();
  const bag = window as unknown as Record<string, unknown>;
  delete bag.__farBuffDomArmor;
  delete bag.__farBuffDomArmor_v3;
  document.body.innerHTML = '';
});

describe('dom-probe canary', () => {
  it('passes against a working armor with the full surface set', async () => {
    const selectors = [...new Set(Object.values(AD_CSS_SELECTORS).flat())];
    window.eval(buildDomRemoverScript({ selectors }));
    const r = (await window.eval(buildDomProbeScript())) as ProbeResult;
    expect(r).toEqual({
      pass: true,
      installed: true,
      lightRemoved: true,
      shadowRemoved: true,
      controlSurvived: true,
    });
  });

  it('passes against a single-surface subset', async () => {
    const selectors = [...new Set(AD_CSS_SELECTORS.sponsorBreak)];
    window.eval(buildDomRemoverScript({ selectors }));
    const r = (await window.eval(buildDomProbeScript())) as ProbeResult;
    expect(r.pass).toBe(true);
  });

  it('fails when no armor is installed', async () => {
    const r = (await window.eval(buildDomProbeScript())) as ProbeResult;
    expect(r.installed).toBe(false);
    expect(r.pass).toBe(false);
  });
});

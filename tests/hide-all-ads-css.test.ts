// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { AD_CSS_SELECTORS, AD_SURFACES, HIDE_ALL_ADS_CSS } from '../src/types.js';

// A CSS fallback fails in two directions: it misses an ad (leak) or it matches
// real UI (broken app). The per-surface map and the generated rule are pinned
// as snapshots so any selector edit shows up in review, and the control classes
// below prove the rule never widens onto non-ad chrome.
const NON_AD_CLASSES = [
  'download-cta', // ends with "ad-cta"
  'inline-link', // shares the "inline-link" prefix, not "inline-link-ad"
  'cta-button',
  'advertiser-name',
  'sponsor-tier',
  'thread-inline-link',
];

function isHidden(cls: string): boolean {
  document.head.innerHTML = `<style>${HIDE_ALL_ADS_CSS}</style>`;
  document.body.innerHTML = '';
  const el = document.createElement('div');
  el.className = cls;
  document.body.append(el);
  return window.getComputedStyle(el).display === 'none';
}

describe('HIDE_ALL_ADS_CSS snapshot', () => {
  it('pins the generated rule', () => {
    expect(HIDE_ALL_ADS_CSS).toMatchSnapshot();
  });

  it('pins the per-surface selector map', () => {
    expect(Object.fromEntries(AD_SURFACES.map((s) => [s, AD_CSS_SELECTORS[s]]))).toMatchSnapshot();
  });

  it.each(NON_AD_CLASSES)('does not hide non-ad .%s', (cls) => {
    expect(isHidden(cls)).toBe(false);
  });
});

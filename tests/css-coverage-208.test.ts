// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { HIDE_ALL_ADS_CSS } from '../src/types.js';

// Freebuff 0.0.208 ships CSS-only ad classes that no rule matched: the endpoint
// audit read 47/58. These are the remaining eleven — CTA rows, favicon tiles,
// and the whole inline link unit. They stay visible today because the CSS
// fallback never names them.
const UNCOVERED = [
  'ad-cta',
  'ad-cta-button',
  'ad-cta-primary',
  'ad-favicon-initial',
  'ad-no-mark',
  'inline-link-ad',
  'inline-link-ad-disclosure',
  'inline-link-ad-favicon',
  'inline-link-ad-initial',
  'inline-link-ad-line',
  'inline-link-ad-text',
];

/** Renders one element with `cls` under the current document style. */
function elementWith(cls: string): HTMLElement {
  const el = document.createElement('div');
  el.className = cls;
  document.body.append(el);
  return el;
}

function useCss(css: string): void {
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = '';
}

describe('0.0.208 CSS-only ad classes', () => {
  it.each(UNCOVERED)('hides .%s', (cls) => {
    useCss(HIDE_ALL_ADS_CSS);
    expect(window.getComputedStyle(elementWith(cls)).display).toBe('none');
  });

  it('leaves non-ad CTAs and inline links visible', () => {
    useCss(HIDE_ALL_ADS_CSS);
    // "download-cta" ends with "ad-cta", so a [class*="ad-cta"] rule would hide
    // the download button. Exact class selectors must not.
    for (const cls of ['download-cta', 'inline-link', 'cta-button']) {
      expect(window.getComputedStyle(elementWith(cls)).display).not.toBe('none');
    }
  });
});

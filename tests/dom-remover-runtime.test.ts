// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildDomRemoverScript } from '../src/dom-remover.js';

interface Armor {
  version: number;
  stats: { removed: number; passes: number };
  removeNow(): void;
  teardown(): void;
}

const armor = (): Armor | undefined => (window as unknown as { __farBuffDomArmor?: Armor }).__farBuffDomArmor;
const script = (selectors: string[]) => buildDomRemoverScript({ selectors, debug: false });

function arm(selectors: string[]): Armor {
  window.eval(script(selectors));
  const api = armor();
  if (!api) throw new Error('DomArmor did not arm');
  return api;
}

function ad(className = 'ad'): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  return el;
}

const flush = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  armor()?.teardown();
  const bag = window as unknown as Record<string, unknown>;
  delete bag.__farBuffDomArmor;
  delete bag.__farBuffDomArmor_v3;
});

describe('DomArmor runtime lifecycle', () => {
  it('removes initial and dynamically added ad nodes', async () => {
    const api = arm(['.ad']);
    const first = ad();
    document.body.appendChild(first);
    await flush();
    expect(first.parentNode).toBeNull();
    expect(api.stats.removed).toBe(1);

    const second = ad();
    document.body.appendChild(second);
    await flush();
    expect(second.parentNode).toBeNull();
    expect(api.stats.removed).toBe(2);
  });

  it('removes a node whose class becomes an ad selector after insertion', async () => {
    const api = arm(['.ad']);
    const el = ad('placeholder');
    document.body.appendChild(el);
    await flush();
    expect(el.parentNode).not.toBeNull();

    // A page update mutates an attribute on an existing node; no childList
    // mutation happens, so the remover must observe attributes too.
    el.className = 'ad';
    await flush();
    expect(el.parentNode).toBeNull();
    expect(api.stats.removed).toBe(1);
  });

  it('does not let a torn-down instance act after popstate', async () => {
    const api = arm(['.old']);
    await flush();
    const before = api.stats.passes;
    api.teardown();

    const stale = ad('old');
    document.body.appendChild(stale);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();

    expect(armor()).toBeUndefined();
    expect(api.stats.passes).toBe(before);
    expect(stale.parentNode).not.toBeNull();
  });

  it('does not leak behavior across two different injected configs', async () => {
    const first = arm(['.first']);
    first.teardown();
    const second = arm(['.second']);
    const stale = ad('first');
    const fresh = ad('second');
    document.body.appendChild(stale);
    document.body.appendChild(fresh);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();

    expect(stale.parentNode).not.toBeNull();
    expect(fresh.parentNode).toBeNull();
    expect(second.stats.removed).toBe(1);
  });

  it('does not throw when a host exposes a throwing shadowRoot query', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'shadowRoot', {
      value: { querySelectorAll: () => { throw new Error('boom'); } },
    });
    document.body.appendChild(host);
    const valid = ad();
    document.body.appendChild(valid);
    const api = arm(['.ad']);

    expect(() => { api.removeNow(); }).not.toThrow();
    expect(valid.parentNode).toBeNull();
  });

  it('keeps the guard version in sync with the iframe test', () => {
    expect(arm(['.ad']).version).toBe(3);
  });

  it('does not arm a torn-down instance from a pending DOMContentLoaded', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'readyState');
    let phase: 'loading' | 'interactive' | 'complete' = 'loading';
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => phase });
    try {
      // One config save produces two fs.watch events (Wave 251). Pass 1
      // injects the remover while the document is parsing; pass 2 tears that
      // pending instance down before its deferred start, then re-injects.
      const first = arm(['.old-loading']);
      expect(first.stats.passes).toBe(0);

      // updateConfig pass 2: postScript(teardown) then replaceScript(code).
      first.teardown();
      const second = arm(['.new-loading']);
      expect(second).not.toBe(first);

      phase = 'interactive';
      document.dispatchEvent(new Event('DOMContentLoaded'));

      const stale = ad('old-loading');
      const fresh = ad('new-loading');
      document.body.append(stale, fresh);
      await flush();

      // The retired instance must not have armed when parsing finished.
      expect(first.stats.passes).toBe(0);
      expect(stale.parentNode).not.toBeNull();
      expect(fresh.parentNode).toBeNull();

      // ...and a later disable must not leave the old selector active either.
      second.teardown();
      const afterDisable = ad('old-loading');
      document.body.appendChild(afterDisable);
      await flush();
      expect(afterDisable.parentNode).not.toBeNull();
    } finally {
      if (original) Object.defineProperty(document, 'readyState', original);
      else Reflect.deleteProperty(document, 'readyState');
    }
  });
});

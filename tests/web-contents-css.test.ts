import { describe, it, expect, vi } from 'vitest';
import { WebContentsCssTarget } from '../src/web-contents-css.js';
import { Logger } from '../src/logger.js';
import type { ElectronAppLike, ElectronSessionLike } from '../src/electron-bridge.js';

const APP_URL = 'http://127.0.0.1:5174/';

interface MockWebContents {
  session?: ElectronSessionLike;
  getType: () => string;
  getURL: () => string;
  isDestroyed: () => boolean;
  insertCSS: ReturnType<typeof vi.fn>;
  removeInsertedCSS: ReturnType<typeof vi.fn>;
  on: (event: string, listener: () => void) => void;
  emit: (event: string) => void;
  setUrl: (url: string) => void;
  destroy: () => void;
}

function makeWebContents(initialUrl = APP_URL, type = 'window'): MockWebContents {
  const listeners = new Map<string, Array<() => void>>();
  let url = initialUrl;
  let destroyed = false;
  let seq = 0;

  return {
    getType: () => type,
    getURL: () => url,
    isDestroyed: () => destroyed,
    insertCSS: vi.fn(() => {
      seq += 1;
      return Promise.resolve(`key-${String(seq)}`);
    }),
    removeInsertedCSS: vi.fn(() => Promise.resolve()),
    on: (event: string, listener: () => void) => {
      const existing = listeners.get(event) ?? [];
      existing.push(listener);
      listeners.set(event, existing);
    },
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener();
    },
    setUrl: (next: string) => {
      url = next;
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

interface MockApp extends ElectronAppLike {
  emit: (event: string, ...args: unknown[]) => void;
  listenerCount: (event: string) => number;
}

function makeApp(): MockApp {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    whenReady: () => Promise.resolve(),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const existing = listeners.get(event) ?? [];
      existing.push(listener);
      listeners.set(event, existing);
      return undefined;
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      const existing = listeners.get(event) ?? [];
      listeners.set(event, existing.filter((l) => l !== listener));
      return undefined;
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    listenerCount: (event: string) => (listeners.get(event) ?? []).length,
  };
}

const flush = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('WebContentsCssTarget', () => {
  it('injects a rule into existing app-origin webContents', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    await target.insertCSS('.ad {}');
    await flush();

    expect(wc.insertCSS).toHaveBeenCalledWith('.ad {}');
    target.dispose();
  });

  it('removes a sheet whose insert lands after the rule was retired', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const pending: Array<(key: string) => void> = [];
    wc.insertCSS = vi.fn(() => new Promise<string>((resolve) => { pending.push(resolve); }));
    const target = new WebContentsCssTarget(app, () => [wc], new Logger('error', false));

    const id = await target.insertCSS('.ad {}');
    await target.removeCSS(id); // no key yet: the withdrawal must still win
    pending.shift()?.('key-late');
    await flush();

    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('key-late');
    target.dispose();
  });

  it('keeps exactly one sheet when a rule is re-injected after load', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const pending: Array<(key: string) => void> = [];
    wc.insertCSS = vi.fn(() => new Promise<string>((resolve) => { pending.push(resolve); }));
    const target = new WebContentsCssTarget(app, () => [wc], new Logger('error', false));

    const id = await target.insertCSS('.ad {}'); // armed while the page loads
    wc.emit('did-finish-load'); // documented re-injection path, same document
    pending.shift()?.('key-load');
    pending.shift()?.('key-reinject');
    await flush();
    // The stale duplicate is already gone, but the live sheet stays applied
    // until the rule is withdrawn.
    expect(wc.removeInsertedCSS).toHaveBeenCalledTimes(1);
    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('key-load');
    await target.removeCSS(id);

    expect(wc.removeInsertedCSS).toHaveBeenCalledTimes(2);
    expect(wc.removeInsertedCSS).toHaveBeenLastCalledWith('key-reinject');
    target.dispose();
  });

  it('keeps one live sheet when the insert resolves before the load event', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const live = new Set<string>();
    let seq = 0;
    wc.insertCSS = vi.fn(() => {
      const key = `key-${String(++seq)}`;
      live.add(key);
      return Promise.resolve(key);
    });
    wc.removeInsertedCSS = vi.fn((key: string) => {
      live.delete(key);
      return Promise.resolve();
    });
    const target = new WebContentsCssTarget(app, () => [wc], new Logger('error', false));

    const id = await target.insertCSS('.ad {}'); // lands in the in-flight document
    await flush();
    expect(live.size).toBe(1);

    wc.emit('did-finish-load'); // the document finishes; stored rules are re-injected
    await flush();

    expect(live.size).toBe(1);
    await target.removeCSS(id);
    expect(live.size).toBe(0);
    target.dispose();
  });

  it('ignores webContents on foreign origins (previewed sites)', async () => {
    const app = makeApp();
    const wc = makeWebContents('https://example.com/page');
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    await target.insertCSS('.ad {}');
    await flush();

    expect(wc.insertCSS).not.toHaveBeenCalled();
    target.dispose();
  });

  it('injects into the hosted workspace on freebuff.com', async () => {
    const app = makeApp();
    const wc = makeWebContents('https://freebuff.com/?thread=abc');
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger, true);

    await target.insertCSS('.ad {}');
    await flush();

    expect(wc.insertCSS).toHaveBeenCalledWith('.ad {}');
    target.dispose();
  });

  it('ignores devtools webContents', async () => {
    const app = makeApp();
    const wc = makeWebContents(APP_URL, 'devtools');
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    await target.insertCSS('.ad {}');
    await flush();

    expect(wc.insertCSS).not.toHaveBeenCalled();
    target.dispose();
  });

  it('re-injects rules after a navigation', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    await target.insertCSS('.ad {}');
    await flush();
    expect(wc.insertCSS).toHaveBeenCalledTimes(1);

    wc.emit('did-finish-load');
    await flush();
    expect(wc.insertCSS).toHaveBeenCalledTimes(2);
    target.dispose();
  });

  it('adopts webContents created after activation', async () => {
    const app = makeApp();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [], logger);

    await target.insertCSS('.ad {}');
    const wc = makeWebContents();
    app.emit('web-contents-created', null, wc);
    wc.emit('did-finish-load');
    await flush();

    expect(wc.insertCSS).toHaveBeenCalledWith('.ad {}');
    target.dispose();
  });

  it('removes inserted CSS on removeCSS', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    const id = await target.insertCSS('.ad {}');
    await flush();
    expect(wc.insertCSS).toHaveBeenCalledTimes(1);

    await target.removeCSS(id);
    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('key-1');
    target.dispose();
  });

  it('drops destroyed webContents', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    await target.insertCSS('.ad {}');
    await flush();
    wc.destroy();
    wc.emit('destroyed');
    await target.insertCSS('.ad2 {}');
    await flush();

    expect(wc.insertCSS).toHaveBeenCalledTimes(1);
    target.dispose();
  });

  it('stops listening and injecting after dispose', async () => {
    const app = makeApp();
    const wc = makeWebContents();
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [wc], logger);

    expect(app.listenerCount('web-contents-created')).toBe(1);
    target.dispose();
    expect(target.isDisposed()).toBe(true);
    expect(app.listenerCount('web-contents-created')).toBe(0);

    await target.insertCSS('.ad {}');
    await flush();
    expect(wc.insertCSS).not.toHaveBeenCalled();

    target.dispose();
    expect(target.isDisposed()).toBe(true);
  });

  it('ignores localhost previews in a non-default session', async () => {
    const app = makeApp();
    const defaultSession: ElectronSessionLike = {};
    const ui = makeWebContents(APP_URL);
    ui.session = defaultSession;
    // Agent dev-server previews are served on localhost too, but the app puts
    // them in their own `freebuff-browser-*` partition. Only the default
    // session's localhost document is the app's own UI.
    const preview = makeWebContents('http://127.0.0.1:5173/');
    preview.session = {};
    const logger = new Logger('error', false);
    const target = new WebContentsCssTarget(app, () => [ui, preview], logger, false, defaultSession);

    await target.insertCSS('.ad {}');
    await flush();

    expect(ui.insertCSS).toHaveBeenCalledWith('.ad {}');
    expect(preview.insertCSS).not.toHaveBeenCalled();
    target.dispose();
  });
});

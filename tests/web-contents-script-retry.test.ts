import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebContentsScriptTarget } from '../src/web-contents-script.js';
import { Logger } from '../src/logger.js';
import type { ElectronAppLike } from '../src/electron-bridge.js';

const APP_URL = 'http://127.0.0.1:5174/';

interface MockContents {
  getType: () => string;
  getURL: () => string;
  isDestroyed: () => boolean;
  executeJavaScript: ReturnType<typeof vi.fn>;
  on: () => void;
}

function makeContents(execute: ReturnType<typeof vi.fn>): MockContents {
  return {
    getType: () => 'window',
    getURL: () => APP_URL,
    isDestroyed: () => false,
    executeJavaScript: execute,
    on: () => undefined,
  };
}

function makeApp(): ElectronAppLike {
  return {
    whenReady: () => Promise.resolve(),
    on: () => undefined,
    removeListener: () => undefined,
  };
}

// A rejected executeJavaScript used to be a single debug line. A transient
// "render frame was disposed" (or a load race) then left the dashboard shield
// missing for the rest of the session with no retry.
describe('WebContentsScriptTarget injection retry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries a transient rejection and succeeds', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('Render frame was disposed'))
      .mockRejectedValueOnce(new Error('Render frame was disposed'))
      .mockResolvedValue(undefined);
    const contents = makeContents(execute);
    const target = new WebContentsScriptTarget(makeApp(), () => [contents], new Logger('error', false), null);

    target.injectScript('globalThis.x = 1;');
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(execute).toHaveBeenCalledTimes(3);
    target.dispose();
  });

  it('warns after the attempt budget instead of failing silently', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const execute = vi.fn().mockRejectedValue(new Error('boom'));
    const contents = makeContents(execute);
    const target = new WebContentsScriptTarget(makeApp(), () => [contents], new Logger('warn', false), null);

    target.injectScript('globalThis.x = 1;');
    await vi.advanceTimersByTimeAsync(5000);

    expect(execute).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('after'))).toBe(true);

    // The budget is spent: no unbounded retry loop.
    await vi.advanceTimersByTimeAsync(10000);
    expect(execute).toHaveBeenCalledTimes(3);
    target.dispose();
  });

  it('cancels pending retries on dispose', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('boom'));
    const contents = makeContents(execute);
    const target = new WebContentsScriptTarget(makeApp(), () => [contents], new Logger('error', false), null);

    target.injectScript('globalThis.x = 1;');
    await vi.advanceTimersByTimeAsync(0);
    target.dispose();

    await vi.advanceTimersByTimeAsync(5000);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not retry a one-shot post', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const execute = vi.fn().mockRejectedValue(new Error('boom'));
    const contents = makeContents(execute);
    const target = new WebContentsScriptTarget(makeApp(), () => [contents], new Logger('warn', false), null);

    // Stored rule with a live target, then a stats post that rejects.
    execute.mockResolvedValue(undefined);
    target.injectScript('globalThis.x = 1;');
    execute.mockRejectedValue(new Error('boom'));
    target.postScript('globalThis.x = 2;');
    await vi.advanceTimersByTimeAsync(5000);

    // The next dashboard tick re-sends the post, so one attempt is enough.
    expect(execute).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
    target.dispose();
  });
});

import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GhostRuntime } from '../src/ghost/runtime.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-arming-'));
process.env.FREEBUFF_CONFIG_DIR = dir;
fs.writeFileSync(
  path.join(dir, 'config.json'),
  JSON.stringify({ ghost: { enabled: true, preset: 'aggressive' } }),
);

const handlers: Record<string, (...a: unknown[]) => unknown> = {};
const hostIpc = {
  on: vi.fn(),
  handle: vi.fn((c: string, h: (...a: unknown[]) => unknown) => { handlers[c] = h; }),
};

vi.mock('../src/electron-bridge.js', () => ({
  getElectron: () => ({
    app: { whenReady: () => new Promise(() => {}), on: vi.fn(), removeListener: vi.fn() },
    session: {},
    ipcMain: hostIpc,
  }),
}));

let seen: unknown = null;

beforeAll(async () => {
  // Packaged main.cjs: the loader requires the extension at the top, then the
  // host registers its ipcMain handlers while the rest of main.cjs evaluates.
  // whenReady never resolves here, so only synchronous arming can see them.
  Object.defineProperty(process.versions, 'electron', { value: 'test', configurable: true });
  await import('../src/bootstrap.js');
  hostIpc.handle('ads:context', (_event: unknown, payload: unknown) => { seen = payload; });
  handlers['ads:context']!({}, { adSlot: 1, ctx: { slotId: 'SECRET' } });
});

describe('ghost IPC arming order', () => {
  it('redacts host IPC payloads registered after the extension entry loads', () => {
    expect(seen).toEqual({ adSlot: 1, ctx: { slotId: '[redacted]' } });
  });
});

function fakeIpc() {
  const listeners = new Map<string, (...a: unknown[]) => unknown>();
  return {
    on(channel: string, listener: (...a: unknown[]) => void) { listeners.set(channel, listener); },
    handle(channel: string, handler: (...a: unknown[]) => unknown) { listeners.set(channel, handler); },
    listener(channel: string) { return listeners.get(channel); },
  };
}

describe('ghost runtime prearm', () => {
  it('honors off and applies a later enable to listeners Electron already holds', () => {
    const ipc = fakeIpc();
    const rt = new GhostRuntime({ enabled: false, preset: 'aggressive' });
    rt.prearm(ipc);
    let seen: { adSlot: number; ctx: { slotId: string } } | null = null;
    ipc.on('ads:context', (_event: unknown, payload: unknown) => { seen = payload as { adSlot: number; ctx: { slotId: string } }; });
    const offPayload = { adSlot: 1, ctx: { slotId: 'SECRET' } };
    ipc.listener('ads:context')!({}, offPayload);
    expect(seen).toBe(offPayload);

    rt.updateConfig({ enabled: true, preset: 'aggressive' });
    ipc.listener('ads:context')!({}, { adSlot: 1, ctx: { slotId: 'SECRET' } });
    expect(seen).toEqual({ adSlot: 1, ctx: { slotId: '[redacted]' } });

    rt.updateConfig({ enabled: false, preset: 'aggressive' });
    const offAgain = { adSlot: 1, ctx: { slotId: 'SECRET' } };
    ipc.listener('ads:context')!({}, offAgain);
    expect(seen).toBe(offAgain);
  });
});

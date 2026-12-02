import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activate, deactivate } from '../src/bootstrap.js';

const fake = vi.hoisted(() => {
  const close = vi.fn(() => Promise.resolve());
  const start = vi.fn(() => Promise.resolve({ port: 0, token: 'test-token', close }));
  return { close, start };
});
vi.mock('../src/verify-service.js', () => ({ startVerifyService: fake.start }));

describe('verify service live reload', () => {
  let dir: string;
  const writeConfig = (verify: Record<string, unknown>): void => {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ verify }));
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-verify-reload-'));
    process.env.FREEBUFF_CONFIG_DIR = dir;
    fake.start.mockClear();
    fake.close.mockClear();
  });

  afterEach(() => {
    deactivate();
    delete process.env.FREEBUFF_CONFIG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stops the service when verify.enabled flips to false', async () => {
    writeConfig({ enabled: true, port: 0 });
    expect(activate(undefined, undefined)).toBe(true);
    await vi.waitFor(() => { expect(fake.start).toHaveBeenCalledTimes(1); });

    writeConfig({ enabled: false, port: 0 });
    await vi.waitFor(() => { expect(fake.close).toHaveBeenCalledTimes(1); }, { timeout: 3000 });
  });

  it('starts the service when verify.enabled flips to true', async () => {
    writeConfig({ enabled: false, port: 0 });
    expect(activate(undefined, undefined)).toBe(true);
    expect(fake.start).not.toHaveBeenCalled();

    writeConfig({ enabled: true, port: 0 });
    await vi.waitFor(() => { expect(fake.start).toHaveBeenCalledTimes(1); }, { timeout: 3000 });
  });
});

import { describe, it, expect } from 'vitest';
import { getConfigPath, saveConfig, watchConfig } from '../src/config.js';
import { DEFAULT_CONFIG } from '../src/types.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

describe('watchConfig with a profile', () => {
  it('reports the watched profile, not the active one', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-profile-watch-'));
    process.env.FREEBUFF_CONFIG_DIR = base;
    process.env.FREEBUFF_PROFILE = 'work';

    // The watcher targets "dev"; the ambient profile is "work".
    saveConfig({ ...DEFAULT_CONFIG, logLevel: 'warn' }, 'dev');
    saveConfig({ ...DEFAULT_CONFIG, logLevel: 'error' });

    const seen: string[] = [];
    const unwatch = watchConfig((cfg) => seen.push(cfg.logLevel), 'dev');
    try {
      fs.writeFileSync(getConfigPath('dev'), JSON.stringify({ ...DEFAULT_CONFIG, logLevel: 'debug' }));
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      unwatch();
    }

    expect(seen).toContain('debug');
    expect(seen).not.toContain('error');
  }, 5000);

  it('reloads after an atomic rename write', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-watch-rename-'));
    process.env.FREEBUFF_CONFIG_DIR = base;
    delete process.env.FREEBUFF_PROFILE;
    try {
      saveConfig({ ...DEFAULT_CONFIG, logLevel: 'info' });
      const seen: string[] = [];
      const unwatch = watchConfig((cfg) => seen.push(cfg.logLevel));
      try {
        const tmp = `${getConfigPath()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ ...DEFAULT_CONFIG, logLevel: 'debug' }));
        fs.renameSync(tmp, getConfigPath());
        await new Promise((resolve) => setTimeout(resolve, 300));
      } finally {
        unwatch();
      }
      expect(seen).toContain('debug');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }, 5000);

  it('reloads when config.json is a symlink to a file in another directory', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-watch-symlink-base-'));
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-watch-symlink-target-'));
    process.env.FREEBUFF_CONFIG_DIR = base;
    delete process.env.FREEBUFF_PROFILE;
    try {
      fs.writeFileSync(
        path.join(target, 'config.json'),
        JSON.stringify({ ...DEFAULT_CONFIG, logLevel: 'info' }),
      );
      fs.symlinkSync(path.join(target, 'config.json'), getConfigPath());

      const seen: string[] = [];
      const unwatch = watchConfig((cfg) => seen.push(cfg.logLevel));
      try {
        // "Edit the config file and save": the write resolves through the link
        // and lands on the target inode, in the target's directory.
        fs.writeFileSync(
          getConfigPath(),
          JSON.stringify({ ...DEFAULT_CONFIG, logLevel: 'debug' }),
        );
        await new Promise((resolve) => setTimeout(resolve, 400));
      } finally {
        unwatch();
      }
      expect(seen).toContain('debug');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  }, 5000);

  it('does not recreate config when the watched file is removed', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-watch-delete-'));
    process.env.FREEBUFF_CONFIG_DIR = base;
    delete process.env.FREEBUFF_PROFILE;
    try {
      saveConfig({ ...DEFAULT_CONFIG, logLevel: 'info' });
      const seen: string[] = [];
      const unwatch = watchConfig((cfg) => seen.push(cfg.logLevel));
      try {
        fs.unlinkSync(getConfigPath());
        await new Promise((resolve) => setTimeout(resolve, 300));
      } finally {
        unwatch();
      }
      expect(seen).toEqual([]);
      expect(fs.existsSync(getConfigPath())).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }, 5000);
});

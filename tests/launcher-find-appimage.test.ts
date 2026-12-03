import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Same sourcing trick as launcher-extract.test.ts: drop the final `main` call
// and exercise find_appimage with a controlled HOME.
const launcherPath = join(process.cwd(), 'scripts', 'launch-freebuff.sh');

let root: string;
let home: string;
let harness: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'far-find-appimage-'));
  home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const src = readFileSync(launcherPath, 'utf8');
  harness = join(root, 'harness.sh');
  writeFileSync(harness, src.replace(/^main "\$@"\s*$/m, ''));
  chmodSync(harness, 0o755);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function appImage(dir: string, name: string, mtimeSec?: number): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]));
  chmodSync(file, 0o755);
  if (mtimeSec !== undefined) utimesSync(file, mtimeSec, mtimeSec);
  return file;
}

function find(env: Record<string, string> = {}): { status: number | null; stdout: string } {
  const r = spawnSync('bash', ['-c', 'source "$1"; find_appimage', '_', harness], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      PATH: '/usr/bin:/bin',
      FREEBUFF_CMD: 'freebuff-does-not-exist',
      FREEBUFF_APPIMAGE: '',
      ...env,
    },
  });
  return { status: r.status, stdout: r.stdout.trim() };
}

describe('launch-freebuff find_appimage', () => {
  it('discovers the upstream versioned AppImage in Downloads', () => {
    const found = appImage(join(home, 'Downloads'), 'Freebuff-0.0.208-linux-x86_64.AppImage');
    const r = find();
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(found);
  });

  it('discovers the hashed AppImage name the site hands out', () => {
    const found = appImage(join(home, 'Downloads'), 'Freebuff-b56atg.AppImage');
    const r = find();
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(found);
  });

  it('prefers the explicit install path over a newer download', () => {
    const installed = appImage(join(home, '.local', 'bin'), 'freebuff-app');
    appImage(join(home, 'Downloads'), 'Freebuff-9.9.9-linux-x86_64.AppImage');
    const r = find();
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(installed);
  });

  it('picks the highest version, not the newest mtime', () => {
    const newestVersion = appImage(join(home, 'Downloads'), 'Freebuff-0.0.208-linux-x86_64.AppImage', 1_600_000_000);
    appImage(join(home, 'Downloads'), 'Freebuff-0.0.204-linux-x86_64.AppImage', 1_700_000_000);
    appImage(join(home, 'Downloads'), 'Freebuff-0.0.205-linux-x86_64.AppImage', 1_650_000_000);
    const r = find();
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(newestVersion);
  });

  it('ignores a file named like an AppImage that is not an ELF', () => {
    mkdirSync(join(home, 'Downloads'), { recursive: true });
    writeFileSync(join(home, 'Downloads', 'Freebuff-0.0.208-linux-x86_64.AppImage'), 'not an appimage\n');
    const r = find();
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe('');
  });

  it('honors an explicit FREEBUFF_APPIMAGE override', () => {
    const override = appImage(join(root, 'elsewhere'), 'Freebuff-0.0.207-linux-x86_64.AppImage');
    const r = find({ FREEBUFF_APPIMAGE: override });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(override);
  });
});

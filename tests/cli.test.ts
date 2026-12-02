import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runCli } from '../src/cli.js';
import { signManifest } from '../src/feed.js';

describe('cli', () => {
  it('inspect returns 0', () => { expect(runCli(['inspect'])).toBe(0); });
  it('doctor returns 0', () => { expect(runCli(['doctor'])).toBe(0); });
  it('help returns 0', () => { expect(runCli(['help'])).toBe(0); });
  it('unknown returns 0 (help)', () => { expect(runCli([])).toBe(0); });
});

describe('cli extra', () => {
  it('capture status', () => { expect(runCli(['capture'])).toBe(0); });
  it('replay missing file returns 2', () => { expect(runCli(['replay', '--capture', '/nope.jsonl'])).toBe(2); });
  it('discover missing file returns 2', () => { expect(runCli(['discover', '--capture', '/nope.jsonl'])).toBe(2); });
  it('corpus verify', () => { expect(runCli(['corpus'])).toBe(0); });
  it('gate', () => { expect(runCli(['gate'])).toBe(0); });
});

describe('autopilot audit shape', () => {
  it('normalizes hostCandidates into host gaps', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-autopilot-hosts-'));
    const oldDir = process.env.FREEBUFF_CONFIG_DIR;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const audit = path.join(dir, 'audit.json');
      fs.writeFileSync(audit, JSON.stringify({
        routes: { missing: [], hostCandidates: ['https://ads.example.com/'] }, pass: false,
      }));
      const rc = runCli([
        'autopilot', '--audit', audit, '--corpus', path.join(process.cwd(), 'corpus'), '--dry-run',
      ]);
      const result = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as {
        delta: { addHosts?: string[] } | null;
      };
      expect(rc).toBe(0);
      expect(result.delta?.addHosts).toContain('ads.example.com');
    } finally {
      log.mockRestore();
      if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
      else process.env.FREEBUFF_CONFIG_DIR = oldDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('treats --dry-run=false and --dry-run=0 as apply', () => {
    for (const flag of ['--dry-run=false', '--dry-run=0']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-autopilot-bool-'));
      const oldDir = process.env.FREEBUFF_CONFIG_DIR;
      process.env.FREEBUFF_CONFIG_DIR = dir;
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const audit = path.join(dir, 'audit.json');
        fs.writeFileSync(audit, JSON.stringify({
          routes: { missing: ['/api/ad/autopilot-new'], pass: false }, pass: false,
        }));
        const rc = runCli([
          'autopilot', '--audit', audit, '--corpus', path.join(process.cwd(), 'corpus'), flag,
        ]);
        const result = JSON.parse(String(log.mock.calls.at(-1)?.[0] ?? '{}')) as { promoted?: boolean };
        expect(rc, flag).toBe(0);
        expect(result.promoted, flag).toBe(true);
        expect(fs.existsSync(path.join(dir, 'rules.json')), flag).toBe(true);
      } finally {
        log.mockRestore();
        if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
        else process.env.FREEBUFF_CONFIG_DIR = oldDir;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('feed kill switch', () => {
  function setup(killSwitch: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-kill-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ feed: { killSwitch } }));
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      entries: [{ healHash: 'h', rules: { addEndpoints: ['/api/ad/killswitch-probe'] } }],
    };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, sig: signManifest(manifest, priv) }));
    return { dir, pub, manifestPath };
  }

  const oldKey = process.env.FEED_PUBLIC_KEY;
  const oldDir = process.env.FREEBUFF_CONFIG_DIR;

  function feedSync(dir: string, pub: string, manifestPath: string): number {
    process.env.FEED_PUBLIC_KEY = pub;
    process.env.FREEBUFF_CONFIG_DIR = dir;
    return runCli(['feed-sync', '--url', manifestPath, '--dir', dir]);
  }

  function restoreEnv(): void {
    if (oldKey === undefined) delete process.env.FEED_PUBLIC_KEY;
    else process.env.FEED_PUBLIC_KEY = oldKey;
    if (oldDir === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
    else process.env.FREEBUFF_CONFIG_DIR = oldDir;
  }

  it('resolves feed-sync from the package root, not the caller cwd', () => {
    const { dir, pub, manifestPath } = setup(false);
    const original = process.cwd();
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-cwd-'));
    try {
      process.chdir(elsewhere);
      expect(feedSync(dir, pub, manifestPath)).toBe(0);
      expect(fs.existsSync(path.join(dir, 'feed-rules.json'))).toBe(true);
    } finally {
      process.chdir(original);
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('accepts a manifest signed by the configured previous key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-rollover-'));
    const current = crypto.generateKeyPairSync('ed25519');
    const previous = crypto.generateKeyPairSync('ed25519');
    const currentPub = current.publicKey.export({ type: 'spki', format: 'pem' });
    const previousPub = previous.publicKey.export({ type: 'spki', format: 'pem' });
    const previousPriv = previous.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const oldPrev = process.env.FEED_PREVIOUS_PUBLIC_KEY;
    delete process.env.FEED_PREVIOUS_PUBLIC_KEY;
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
        feed: { publicKey: currentPub, previousPublicKey: previousPub },
      }));
      const manifestPath = path.join(dir, 'manifest.json');
      const manifest = {
        version: 1,
        generatedAt: new Date().toISOString(),
        entries: [{ healHash: 'h', rules: { addEndpoints: ['/api/ad/rollover-probe'] } }],
      };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, sig: signManifest(manifest, previousPriv) }));
      expect(feedSync(dir, currentPub, manifestPath)).toBe(0);
      expect(fs.existsSync(path.join(dir, 'feed-rules.json'))).toBe(true);
    } finally {
      if (oldPrev !== undefined) process.env.FEED_PREVIOUS_PUBLIC_KEY = oldPrev;
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('honours feed.maxRules from config', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-cap-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ feed: { maxRules: 2 } }));
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      entries: [{ healHash: 'h', rules: { addEndpoints: ['/e/1', '/e/2', '/e/3', '/e/4', '/e/5'] } }],
    };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, sig: signManifest(manifest, priv) }));
    try {
      expect(feedSync(dir, pub, manifestPath)).toBe(0);
      const rules = JSON.parse(fs.readFileSync(path.join(dir, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
      expect(rules.addEndpoints).toEqual(['/e/1', '/e/2']);
    } finally {
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses feed.publicKey from the --dir config when no env key is set', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-config-key-'));
    const ambient = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-ambient-key-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ feed: { publicKey: pub } }));
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      entries: [{ healHash: 'h', rules: { addEndpoints: ['/api/ad/config-key'] } }],
    };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, sig: signManifest(manifest, priv) }));
    delete process.env.FEED_PUBLIC_KEY;
    process.env.FREEBUFF_CONFIG_DIR = ambient;
    try {
      expect(runCli(['feed-sync', '--url', manifestPath, '--dir', dir])).toBe(0);
      const rules = JSON.parse(fs.readFileSync(path.join(dir, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
      expect(rules.addEndpoints).toEqual(['/api/ad/config-key']);
    } finally {
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(ambient, { recursive: true, force: true });
    }
  });

  it('uses feed.maxRules from the --dir config, not the ambient one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-cap-target-'));
    const ambient = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feed-cap-ambient-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(path.join(ambient, 'config.json'), JSON.stringify({ feed: { maxRules: 1 } }));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ feed: { maxRules: 5 } }));
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      entries: [{ healHash: 'h', rules: { addEndpoints: ['/e/1', '/e/2', '/e/3', '/e/4', '/e/5'] } }],
    };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, sig: signManifest(manifest, priv) }));
    process.env.FEED_PUBLIC_KEY = pub;
    process.env.FREEBUFF_CONFIG_DIR = ambient;
    try {
      expect(runCli(['feed-sync', '--url', manifestPath, '--dir', dir])).toBe(0);
      const rules = JSON.parse(fs.readFileSync(path.join(dir, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
      expect(rules.addEndpoints).toEqual(['/e/1', '/e/2', '/e/3', '/e/4', '/e/5']);
    } finally {
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(ambient, { recursive: true, force: true });
    }
  });

  it('honours feed.killSwitch from config', () => {
    const { dir, pub, manifestPath } = setup(true);
    try {
      expect(feedSync(dir, pub, manifestPath)).toBe(0);
      expect(fs.existsSync(path.join(dir, 'feed-rules.json'))).toBe(false);
    } finally {
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still applies a signed manifest when the kill switch is off', () => {
    const { dir, pub, manifestPath } = setup(false);
    try {
      expect(feedSync(dir, pub, manifestPath)).toBe(0);
      const rules = JSON.parse(fs.readFileSync(path.join(dir, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
      expect(rules.addEndpoints).toContain('/api/ad/killswitch-probe');
    } finally {
      restoreEnv();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

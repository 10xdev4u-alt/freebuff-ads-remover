import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { signManifest, verifyManifest } from '../src/feed.js';
import { loadEffectiveRegistry } from '../src/rule-registry.js';

describe('feed manifest', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });

  it('verifies a signed manifest', () => {
    const base = { version: 1, entries: [], rollbackTo: null };
    const sig = signManifest(base, privPem);
    expect(verifyManifest({ ...base, sig }, pubPem)).toBe(true);
  });

  it('rejects a tampered manifest', () => {
    const base = { version: 1, entries: [], rollbackTo: null };
    const sig = signManifest(base, privPem);
    const tampered = { ...base, version: 2, sig };
    expect(verifyManifest(tampered, pubPem)).toBe(false);
  });

  it('rejects the wrong key', () => {
    const base = { version: 1, entries: [], rollbackTo: null };
    const sig = signManifest(base, privPem);
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
    expect(verifyManifest({ ...base, sig }, other)).toBe(false);
  });

  it('accepts a previous key during rollover', () => {
    const current = crypto.generateKeyPairSync('ed25519');
    const previous = crypto.generateKeyPairSync('ed25519');
    const currentPub = current.publicKey.export({ type: 'spki', format: 'pem' });
    const previousPub = previous.publicKey.export({ type: 'spki', format: 'pem' });
    const previousPriv = previous.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const base = { version: 1, entries: [], rollbackTo: null };
    const sig = signManifest(base, previousPriv);
    expect(verifyManifest({ ...base, sig }, currentPub, previousPub)).toBe(true);
    expect(verifyManifest({ ...base, sig }, currentPub)).toBe(false);
  });
});

describe('feed sync', () => {
  beforeAll(() => {
    const dist = path.join(process.cwd(), 'dist', 'feed.js');
    if (!fs.existsSync(dist)) execSync('npm run build', { cwd: process.cwd(), stdio: 'inherit' });
  });
  it('materializes signed rules', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-'));
    const manifestPath = path.join(tmp, 'm.json');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const base = { version: 1, generatedAt: new Date().toISOString(), entries: [{ healHash: 'h1', rules: { addEndpoints: ['/api/monetize'] } }], rollbackTo: null };
    const signed = { ...base, sig: signManifest(base, privPem) };
    fs.writeFileSync(manifestPath, JSON.stringify(signed));
    const cfg = path.join(tmp, 'cfg');
    const r = execSync(
      `node ${path.join(process.cwd(), 'scripts', 'feed-sync.mjs')} --manifest ${JSON.stringify(manifestPath)} --config-dir ${JSON.stringify(cfg)}`,
      { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
    );
    expect(r).toContain('applied');
    expect(fs.existsSync(path.join(cfg, 'feed-rules.json.tmp'))).toBe(false);
    const rules = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
    expect(rules.addEndpoints).toContain('/api/monetize');
  });

  it('caps the rules applied from a manifest', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-cap-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const base = {
      version: 1,
      generatedAt: new Date().toISOString(),
      entries: [{ healHash: 'h1', rules: { addEndpoints: ['/e/1', '/e/2', '/e/3', '/e/4', '/e/5'] } }],
      rollbackTo: null,
    };
    const manifestPath = path.join(tmp, 'm.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ ...base, sig: signManifest(base, privPem) }));
    const cfg = path.join(tmp, 'cfg');
    const r = spawnSync(
      process.execPath,
      [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
      { env: { ...process.env, FEED_PUBLIC_KEY: pubPem, FREEBUFF_FEED_MAX_RULES: '2' }, encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    const rules = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
    expect(rules.addEndpoints).toEqual(['/e/1', '/e/2']);
    expect(r.stdout).toContain('"truncated":3');
  });

  it('rejects signed manifests with stale or missing generatedAt', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-stale-'));
    const cfg = path.join(tmp, 'cfg');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, generatedAt?: string) => {
      const base = generatedAt === undefined
        ? { version: 9, entries: [] }
        : { version: 9, generatedAt, entries: [] };
      const manifestPath = path.join(tmp, `${name}.json`);
      fs.writeFileSync(manifestPath, JSON.stringify({ ...base, sig: signManifest(base, privPem) }));
      return spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
    };

    const stale = run('stale', new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString());
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain('stale or invalid generatedAt');
    const missing = run('missing');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('stale or invalid generatedAt');
    // A future stamp must not read as "fresh forever": the 7-day rule has to
    // hold in both directions, matching the release-gate and ledger guards.
    const future = run('future', new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString());
    expect(future.status).toBe(1);
    expect(future.stderr).toContain('future-dated');
    expect(fs.existsSync(path.join(cfg, 'feed-rules.json'))).toBe(false);
    expect(fs.existsSync(path.join(cfg, 'feed-state.json'))).toBe(false);
  });

  it('rejects a replayed signed rollback manifest below the version high-water mark', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-replay-'));
    const cfg = path.join(tmp, 'cfg');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, base: Parameters<typeof signManifest>[0]) => {
      const manifestPath = path.join(tmp, `${name}.json`);
      const withTime = { ...base, generatedAt: new Date().toISOString() };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...withTime, sig: signManifest(withTime, privPem) }));
      return spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
    };

    const fresh = run('fresh', {
      version: 5, rollbackTo: null,
      entries: [{ healHash: 'current', rules: { addEndpoints: ['/api/current'] } }],
    });
    expect(fresh.stdout).toContain('applied');

    const replay = run('replay', { version: 2, rollbackTo: '1', entries: [] });
    expect(replay.status).toBe(0);
    expect(replay.stdout).toContain('up-to-date');
    expect(replay.stdout).not.toContain('rolled-back');

    const rules = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };
    expect(rules.addEndpoints).toContain('/api/current');
    const state = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-state.json'), 'utf8')) as { version: number };
    expect(state.version).toBe(5);
  });

  it('still applies a fresh signed rollback manifest', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-rollback-'));
    const cfg = path.join(tmp, 'cfg');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, base: Parameters<typeof signManifest>[0]) => {
      const manifestPath = path.join(tmp, `${name}.json`);
      const withTime = { ...base, generatedAt: new Date().toISOString() };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...withTime, sig: signManifest(withTime, privPem) }));
      return spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
    };

    expect(run('fresh', {
      version: 5, rollbackTo: null,
      entries: [{ healHash: 'current', rules: { addEndpoints: ['/api/current'] } }],
    }).stdout).toContain('applied');
    const rollback = run('rollback', { version: 6, rollbackTo: '4', entries: [] });
    expect(rollback.stdout).toContain('rolled-back');
    const state = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-state.json'), 'utf8')) as { version: number };
    expect(state.version).toBe(6);
  });

  it('retires a rolled-back feed from the promoted rules snapshot', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-retire-'));
    const cfg = path.join(tmp, 'cfg');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, base: Parameters<typeof signManifest>[0]) => {
      const p = path.join(tmp, `${name}.json`);
      const withTime = { ...base, generatedAt: new Date().toISOString() };
      fs.writeFileSync(p, JSON.stringify({ ...withTime, sig: signManifest(withTime, privPem) }));
      const r = spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', p, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);
      return r.stdout;
    };

    expect(run('bad', {
      version: 5, rollbackTo: null,
      entries: [{ healHash: 'bad', rules: { addEndpoints: ['/api/ad/killed'], addSelectors: {} } }],
    })).toContain('applied');
    // One promotion attempt snapshots the effective registry into rules.json;
    // the live gate's verdict is irrelevant to what gets persisted.
    const registry = loadEffectiveRegistry(cfg);
    registry.apply({ addEndpoints: ['/api/ad/promoted'], addSelectors: {}, source: 'promotion' });
    registry.save(cfg);
    expect(run('rollback', { version: 6, rollbackTo: '5', entries: [] })).toContain('rolled-back');

    const endpoints = loadEffectiveRegistry(cfg).current().endpoints;
    expect(endpoints).not.toContain('/api/ad/killed');
    expect(endpoints).toContain('/api/ad/promoted');
  });

  it('honours the kill switch for a signed rollback manifest', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-kill-'));
    const cfg = path.join(tmp, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const rulesPath = path.join(cfg, 'feed-rules.json');
    const statePath = path.join(cfg, 'feed-state.json');
    fs.writeFileSync(rulesPath, JSON.stringify({ addEndpoints: ['/api/current'] }));
    fs.writeFileSync(statePath, JSON.stringify({ version: 5 }));

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const manifestPath = path.join(tmp, 'rollback.json');
    const base = { version: 6, generatedAt: new Date().toISOString(), rollbackTo: '5', entries: [] };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...base, sig: signManifest(base, privPem) }));

    const r = spawnSync(
      process.execPath,
      [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
      { env: { ...process.env, FEED_PUBLIC_KEY: pubPem, FREEBUFF_FEED_KILL_SWITCH: 'true' }, encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('kill-switch');
    expect(r.stdout).not.toContain('rolled-back');
    expect(JSON.parse(fs.readFileSync(rulesPath, 'utf8')) as { addEndpoints: string[] }).toEqual({ addEndpoints: ['/api/current'] });
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8')) as { version: number }).toEqual({ version: 5 });
  });

  it('rejects signed rules that collide with first-party control routes or hosts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-collision-'));
    const cfg = path.join(tmp, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, rules: { addEndpoints: string[]; addHosts?: string[]; addSelectors: Record<string, string[]> }) => {
      const manifestPath = path.join(tmp, `${name}.json`);
      const base = {
        version: 1, generatedAt: new Date().toISOString(), rollbackTo: null,
        entries: [{ healHash: 'h1', rules }],
      };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...base, sig: signManifest(base, privPem) }));
      return spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
    };

    const endpoint = run('endpoint', { addEndpoints: ['/api/config'], addSelectors: {} });
    expect(endpoint.status).toBe(1);
    expect(endpoint.stderr).toContain('protected-route-collision');

    const host = run('host', { addEndpoints: [], addHosts: ['freebuff.com'], addSelectors: {} });
    expect(host.status).toBe(1);
    expect(host.stderr).toContain('protected-host-collision');

    // A rejected manifest must not materialize any of its files.
    expect(fs.existsSync(path.join(cfg, 'feed-rules.json'))).toBe(false);
    expect(fs.existsSync(path.join(cfg, 'feed-state.json'))).toBe(false);
  });

  it('keeps the previous rules when the manifest signature is invalid', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-'));
    const manifestPath = path.join(tmp, 'm.json');
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const base = { version: 1, generatedAt: new Date().toISOString(), entries: [{ healHash: 'h1', rules: { addEndpoints: ['/api/monetize'] } }], rollbackTo: null };
    const signed = { ...base, sig: signManifest(base, privPem) };
    fs.writeFileSync(manifestPath, JSON.stringify(signed));
    const cfg = path.join(tmp, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const rulesPath = path.join(cfg, 'feed-rules.json');
    fs.writeFileSync(rulesPath, JSON.stringify({ addEndpoints: ['/api/old'] }));

    const otherPub = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
    const r = spawnSync(
      process.execPath,
      [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
      { env: { ...process.env, FEED_PUBLIC_KEY: otherPub }, encoding: 'utf8' },
    );

    expect(r.status).not.toBe(0);
    expect(JSON.parse(fs.readFileSync(rulesPath, 'utf8'))).toEqual({ addEndpoints: ['/api/old'] });
    expect(fs.existsSync(`${rulesPath}.tmp`)).toBe(false);
  });

  it('keeps the last-good snapshot when a republish carries identical rules', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-lastgood-'));
    const cfg = path.join(tmp, 'cfg');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const run = (name: string, base: Parameters<typeof signManifest>[0]) => {
      const manifestPath = path.join(tmp, `${name}.json`);
      const withTime = { ...base, generatedAt: new Date().toISOString() };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...withTime, sig: signManifest(withTime, privPem) }));
      return spawnSync(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'feed-sync.mjs'), '--manifest', manifestPath, '--config-dir', cfg],
        { env: { ...process.env, FEED_PUBLIC_KEY: pubPem }, encoding: 'utf8' },
      );
    };
    const rules = () => JSON.parse(fs.readFileSync(path.join(cfg, 'feed-rules.json'), 'utf8')) as { addEndpoints: string[] };

    expect(run('good', {
      version: 38, rollbackTo: null,
      entries: [{ healHash: 'good', rules: { addEndpoints: ['/api/ad/good'] } }],
    }).stdout).toContain('applied');
    expect(run('bad', {
      version: 39, rollbackTo: null,
      entries: [{ healHash: 'bad', rules: { addEndpoints: ['/api/ad/bad'] } }],
    }).stdout).toContain('applied');
    // The daily publisher re-emits identical rules under a new run number.
    expect(run('republish', {
      version: 40, rollbackTo: null,
      entries: [{ healHash: 'bad', rules: { addEndpoints: ['/api/ad/bad'] } }],
    }).stdout).toContain('applied');

    // An identical republish must not rotate last-good onto its own rules.
    const lastGood = JSON.parse(fs.readFileSync(path.join(cfg, 'feed-rules.last-good.json'), 'utf8')) as { addEndpoints: string[] };
    expect(lastGood.addEndpoints).toEqual(['/api/ad/good']);

    expect(run('rollback', { version: 41, rollbackTo: '38', entries: [] }).stdout).toContain('rolled-back');
    expect(rules().addEndpoints).toEqual(['/api/ad/good']);
  });
});

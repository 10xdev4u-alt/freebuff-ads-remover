import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { applyFeed } from '../scripts/feed-apply.mjs';

const repo = path.resolve(__dirname, '..');
const feedSignScript = path.join(repo, 'scripts', 'feed-sign.mjs');
const artifactHash = 'sha256:'
  + crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(repo, 'config', 'generated-rules.json')))
    .digest('hex');

type Minted = {
  dir: string;
  manifestPath: string;
  publicKey: string;
};

// Mint a manifest signed with an ephemeral key instead of reading
// feed/manifest.json from the repo. The committed manifest is only valid for
// seven days after its receipt timestamp, so a test that applies it directly
// passes on the day it is cut and fails a week later.
function mintFreshManifest(generatedAt = new Date().toISOString()): Minted {
  const keys = crypto.generateKeyPairSync('ed25519');
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'far-feed-'));
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 7,
      generatedAt,
      entries: [{
        healHash: artifactHash,
        rules: { addEndpoints: ['/api/ad/feed-proof'], addSelectors: {}, source: 'feed-test' },
        route: null,
      }],
      rollbackTo: null,
    }, null, 2) + '\n',
  );
  execFileSync(process.execPath, [feedSignScript, '--in', manifestPath, '--out', manifestPath], {
    cwd: repo,
    env: { ...process.env, FEED_SIGNING_PRIVATE_KEY: privateKey },
    encoding: 'utf8',
  });
  return { dir, manifestPath, publicKey };
}

describe('applyFeed', () => {
  beforeAll(() => {
    if (!fs.existsSync(path.join(repo, 'dist', 'feed.js'))) {
      execSync('npm run build', { cwd: repo, stdio: 'inherit' });
    }
  });

  it('materializes the signed feed and reports the delivered rules', () => {
    const { dir, manifestPath, publicKey } = mintFreshManifest();
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      version: number;
      entries: { healHash: string; rules: { addEndpoints?: string[] } }[];
    };
    const healHash = manifest.entries.map((e) => e.healHash).join(',');

    const res = applyFeed({ manifest: manifestPath, configDir: dir, publicKey });

    expect(res.receipt.version).toBe(manifest.version);
    expect(res.receipt.healHash).toBe(healHash);
    expect(res.rules.source).toBe(`feed:${healHash}`);
    expect(res.extraEndpoints).toEqual(manifest.entries.flatMap((e) => e.rules.addEndpoints ?? []));
    expect(fs.existsSync(path.join(dir, 'feed-rules.json'))).toBe(true);
  });

  it('refuses a manifest signed by another key', () => {
    const { dir, manifestPath } = mintFreshManifest();
    const otherKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });

    expect(() => applyFeed({ manifest: manifestPath, configDir: dir, publicKey: otherKey })).toThrow(/feed-sync exited 1/);
    expect(fs.existsSync(path.join(dir, 'delivery-receipt.json'))).toBe(false);
  });

  it('refuses a signed manifest once its evidence is stale', () => {
    const { dir, manifestPath, publicKey } = mintFreshManifest('2020-01-01T00:00:00.000Z');

    expect(() => applyFeed({ manifest: manifestPath, configDir: dir, publicKey })).toThrow(/feed manifest stale/);
    expect(fs.existsSync(path.join(dir, 'delivery-receipt.json'))).toBe(false);
  });
});

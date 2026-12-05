import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, it, expect, beforeAll } from 'vitest';

// The drill refreshes the corpus it heals against. Give it a temp corpus so a
// host-only drill never inherits ad routes left behind by another fixture's
// drill, and never writes the shared repo corpus.
const repo = path.resolve(__dirname, '..');

describe('loop drill heals a host', () => {
  beforeAll(() => {
    if (!fs.existsSync('/tmp/feed-private.pem')) {
      const { privateKey } = crypto.generateKeyPairSync('ed25519');
      fs.writeFileSync('/tmp/feed-private.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }));
    }
  });

  it('counts a host-only heal as a real delta', () => {
    const env = { ...process.env, FEED_SIGNING_PRIVATE_KEY: fs.readFileSync('/tmp/feed-private.pem', 'utf8') };
    const receiptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-host-receipt-'));
    const receiptOut = path.join(receiptDir, 'drill-receipt.json');
    const corpusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-host-corpus-'));
    const out = execSync(
      `node scripts/loop-drill.mjs --json --payload ${JSON.stringify(path.join(repo, 'tests', 'fixtures', 'payload-absolute', 'resources'))} --receipt-out "${receiptOut}" --corpus-dir "${corpusDir}"`,
      { cwd: repo, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const result = JSON.parse(out.trim().split('\n').pop()!) as { status: string; delta: number; work: string };
    expect(result.status).toBe('pass');
    expect(result.delta).toBe(1);
    const artifact = JSON.parse(fs.readFileSync(path.join(result.work, 'generated-rules.json'), 'utf8')) as { addHosts?: string[] };
    expect(artifact.addHosts).toEqual(['ads.example.com']);
  });
});

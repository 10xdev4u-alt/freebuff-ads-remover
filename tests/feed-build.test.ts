import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isoWithOffset } from './iso-offset';

const repo = path.resolve(__dirname, '..');
const script = path.join(repo, 'scripts', 'feed-build.mjs');

describe('feed-build receipt selection', () => {
  it('binds the newest receipt for the shipped artifact by instant', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-build-order-'));
    try {
      const artifactText = JSON.stringify(
        { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 'ci-healed:0.0.209' },
        null,
        2,
      );
      const artifactHash = 'sha256:' + crypto.createHash('sha256').update(artifactText).digest('hex');
      fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'receipts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'config', 'generated-rules.json'), artifactText);

      const newer = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const olderAt = isoWithOffset(Date.now() - 2 * 60 * 60 * 1000, 2);
      // The offset wall time is an hour ahead of the newer Z time, so a lexical
      // sort would sign the older receipt into the manifest.
      expect(olderAt > newer).toBe(true);
      const base = { artifactHash, gate: { pass: true }, provenance: 'live-e2e', pass: true };
      fs.writeFileSync(path.join(dir, 'receipts', 'live-newer.json'),
        JSON.stringify({ ...base, at: newer, payloadVersion: '0.0.209' }));
      fs.writeFileSync(path.join(dir, 'receipts', 'live-older.json'),
        JSON.stringify({ ...base, at: olderAt, payloadVersion: '0.0.900' }));

      execFileSync(process.execPath, [
        script,
        '--artifact', 'config/generated-rules.json',
        '--receipts', 'receipts',
        '--out', 'feed/manifest.json',
        '--version', '7',
      ], { cwd: dir, encoding: 'utf8' });

      const manifest = JSON.parse(
        fs.readFileSync(path.join(dir, 'feed', 'manifest.json'), 'utf8'),
      ) as { generatedAt: string; entries: Array<{ healHash: string }> };

      expect(manifest.generatedAt).toBe(newer);
      expect(manifest.entries[0]?.healHash).toBe(artifactHash);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(process.cwd(), 'scripts', 'pick-live-receipt.mjs');

describe('pick-live-receipt HTML output', () => {
  it('neutralizes HTML-significant characters while preserving JSON', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-xss-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      const payloadVersion = '0.0.999</pre><script>window.PWNED=1</script><pre>';
      const receipt = {
        at: '2099-01-01T00:00:00.000Z',
        payloadVersion,
        pass: true,
        provenance: 'live-e2e',
        artifactHash: 'sha256:abc',
        corpusHash: 'sha256:def',
        probes: 5,
      };
      fs.writeFileSync(path.join(receiptsDir, 'live-crafted.json'), JSON.stringify(receipt));
      const out = path.join(root, 'proof', 'index.html');

      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });
      expect(run.status).toBe(0);
      const html = fs.readFileSync(out, 'utf8');
      expect(html).not.toContain('<script>');
      expect(html.match(/<\/pre>/g)).toHaveLength(1);

      const embedded = html.match(/<pre>([\s\S]*?)<\/pre>/);
      expect(embedded).not.toBeNull();
      const parsed = JSON.parse(embedded?.[1] ?? '{}') as { payloadVersion?: string };
      expect(parsed.payloadVersion).toBe(payloadVersion);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

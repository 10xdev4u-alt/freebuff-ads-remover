import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickLiveReceipt } from '../scripts/pick-live-receipt.mjs';
import { isoWithOffset } from './iso-offset';

const script = path.join(process.cwd(), 'scripts', 'pick-live-receipt.mjs');

describe('feed publish workflow', () => {
  it('stamps published manifests with the publish time', () => {
    const workflow = fs.readFileSync(
      path.join(process.cwd(), '.github', 'workflows', 'feed-publish.yml'), 'utf8',
    );
    expect(workflow).toContain('--generated-at');
  });
});

describe('pick-live-receipt HTML output', () => {
  it('neutralizes HTML-significant characters while preserving JSON', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-xss-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      const payloadVersion = '0.0.999</pre><script>window.PWNED=1</script><pre>';
      const receipt = {
        at: new Date(Date.now() - 60 * 1000).toISOString(),
        payloadVersion,
        pass: true,
        gate: { pass: true },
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
      expect(html).toMatch(/<\/pre><\/body><\/html>\n$/);
      expect(html.match(/<\/pre>/g)).toHaveLength(1);

      const embedded = html.match(/<pre>([\s\S]*?)<\/pre>/);
      expect(embedded).not.toBeNull();
      const parsed = JSON.parse(embedded?.[1] ?? '{}') as { payloadVersion?: string };
      expect(parsed.payloadVersion).toBe(payloadVersion);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to publish a passing receipt older than 7 days', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-stale-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      fs.writeFileSync(path.join(receiptsDir, 'live-stale.json'), JSON.stringify({
        at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
        pass: true,
        gate: { pass: true },
        provenance: 'live-e2e',
        probes: 5,
      }));
      const out = path.join(root, 'proof', 'index.html');
      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('no fresh passing live-e2e receipt');
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to publish a passing receipt dated in the future', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-future-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      // A future `at` has a negative age, so the 7-day upper bound alone
      // treats it as fresh forever. release-gate already rejects it.
      fs.writeFileSync(path.join(receiptsDir, 'live-future.json'), JSON.stringify({
        at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        pass: true,
        gate: { pass: true },
        provenance: 'live-e2e',
        probes: 5,
      }));
      const out = path.join(root, 'proof', 'index.html');
      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('no fresh passing live-e2e receipt');
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to publish a receipt with a missing or invalid timestamp', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-badat-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      fs.writeFileSync(path.join(receiptsDir, 'live-badat.json'), JSON.stringify({
        at: 'not-a-date', pass: true, provenance: 'live-e2e', probes: 5,
      }));
      const out = path.join(root, 'proof', 'index.html');
      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to publish when a passing sibling has an invalid timestamp', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-badat-sibling-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      const base = { pass: true, gate: { pass: true }, provenance: 'live-e2e', probes: 5 };
      fs.writeFileSync(path.join(receiptsDir, 'live-valid.json'),
        JSON.stringify({ ...base, at: new Date().toISOString(), payloadVersion: '0.0.209' }));
      // A corrupt sibling must not be skipped just because a valid receipt sorts
      // first: release-gate rejects the whole set, so the publisher must agree.
      fs.writeFileSync(path.join(receiptsDir, 'live-broken.json'),
        JSON.stringify({ ...base, at: 'not-a-date', payloadVersion: '0.0.208' }));
      const out = path.join(root, 'proof', 'index.html');

      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('no fresh passing live-e2e receipt');
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to publish a receipt whose gate did not pass', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-gate-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      fs.writeFileSync(path.join(receiptsDir, 'live-crafted.json'), JSON.stringify({
        at: new Date().toISOString(),
        pass: true,
        gate: { pass: false },
        provenance: 'live-e2e',
        payloadVersion: '0.0.205',
        probes: 5,
      }));
      const out = path.join(root, 'proof', 'index.html');
      const run = spawnSync(process.execPath, [script, '--receipts', receiptsDir, '--out', out], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('publishes the newest receipt by instant, not by ISO string', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-order-'));
    try {
      const receiptsDir = path.join(root, 'receipts');
      fs.mkdirSync(receiptsDir, { recursive: true });
      const newer = new Date(Date.now() - 60 * 60 * 1000);
      const older = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const olderAt = isoWithOffset(older.getTime(), 2);
      // The offset wall time is an hour ahead of the newer Z time, so a lexical
      // sort would publish the older receipt.
      expect(olderAt > newer.toISOString()).toBe(true);
      const base = { pass: true, gate: { pass: true }, provenance: 'live-e2e', probes: 5 };
      fs.writeFileSync(path.join(receiptsDir, 'live-newer.json'),
        JSON.stringify({ ...base, at: newer.toISOString(), payloadVersion: '0.0.209' }));
      fs.writeFileSync(path.join(receiptsDir, 'live-older.json'),
        JSON.stringify({ ...base, at: olderAt, payloadVersion: '0.0.900' }));

      const picked = pickLiveReceipt(root, {
        receipts: receiptsDir,
        out: path.join(root, 'proof', 'index.html'),
      });

      expect(picked.receipt.payloadVersion).toBe('0.0.209');
      expect(picked.receipt.at).toBe(newer.toISOString());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('shares the 7-day freshness threshold with the ledger gate', () => {
    const scripts = path.join(process.cwd(), 'scripts');
    const publisher = fs.readFileSync(path.join(scripts, 'pick-live-receipt.mjs'), 'utf8');
    const ledger = fs.readFileSync(path.join(scripts, 'ledger-check.mjs'), 'utf8');
    expect(publisher).toContain("from './lib/live-receipt.mjs'");
    expect(publisher).toContain('isFreshReceipt(');
    expect(ledger).toContain("from './lib/live-receipt.mjs'");
    expect(ledger).toContain('RECEIPT_MAX_AGE_MS');
    expect(ledger).not.toContain('7 * 24 * 60 * 60 * 1000');
  });
});

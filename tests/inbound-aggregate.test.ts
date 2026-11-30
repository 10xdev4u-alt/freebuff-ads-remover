import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';

const repo = path.resolve(__dirname, '..');

describe('inbound aggregate', () => {
  beforeAll(() => {
    const dist = path.join(repo, 'dist', 'candidates.js');
    if (!fs.existsSync(dist)) execSync('npm run build', { cwd: repo, stdio: 'inherit' });
  });

  it('fails closed when the classifier build is missing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'far-in-nodist-'));
    try {
      const scripts = path.join(root, 'scripts');
      fs.mkdirSync(scripts);
      fs.copyFileSync(
        path.join(repo, 'scripts', 'inbound-aggregate.mjs'),
        path.join(scripts, 'inbound-aggregate.mjs'),
      );
      const input = path.join(root, 'env.json');
      fs.writeFileSync(input, JSON.stringify({ envelopes: [
        { route: '/api/monetize', host: 'ads.example.com', method: 'POST', installIdHash: 'a' },
        { route: '/api/monetize', host: 'ads.example.com', method: 'POST', installIdHash: 'b' },
        { route: '/api/monetize', host: 'ads.example.com', method: 'POST', installIdHash: 'c' },
      ] }));
      const out = path.join(root, 'cand.json');
      const result = spawnSync(process.execPath, [
        path.join(scripts, 'inbound-aggregate.mjs'), '--input', input, '--out', out, '--min-installs', '3',
      ], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('classifier unavailable');
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('aggregates corroborated misses', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-in-'));
    const envelopes = [
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST', installIdHash: 'a' },
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST', installIdHash: 'b' },
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST', installIdHash: 'c' },
    ];
    const input = path.join(tmp, 'env.json');
    fs.writeFileSync(input, JSON.stringify({ envelopes }));
    const out = path.join(tmp, 'cand.json');
    execSync(`node scripts/inbound-aggregate.mjs --input ${JSON.stringify(input)} --out ${JSON.stringify(out)} --min-installs 3`, { cwd: repo, encoding: 'utf8' });
    const res = JSON.parse(fs.readFileSync(out, 'utf8')) as { candidates: { route: string }[] };
    expect(res.candidates.map((c) => c.route)).toContain('/api/monetize');
  });

  it('corroborates installs that observed the route with different methods', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-in-method-'));
    const envelopes = [
      { route: '/api/monetize', host: 'ads.example.com', method: 'GET', installIdHash: 'a' },
      { route: '/api/monetize', host: 'ads.example.com', method: 'GET', installIdHash: 'b' },
      { route: '/api/monetize', host: 'ads.example.com', method: 'POST', installIdHash: 'c' },
    ];
    const input = path.join(tmp, 'env.json');
    fs.writeFileSync(input, JSON.stringify({ envelopes }));
    const out = path.join(tmp, 'cand.json');
    execSync(`node scripts/inbound-aggregate.mjs --input ${JSON.stringify(input)} --out ${JSON.stringify(out)} --min-installs 3`, { cwd: repo, encoding: 'utf8' });
    const res = JSON.parse(fs.readFileSync(out, 'utf8')) as {
      candidates: { route: string; installs: number }[];
    };
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]?.route).toBe('/api/monetize');
    expect(res.candidates[0]?.installs).toBe(3);
  });

  it('does not count unidentified envelopes as installs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-in-'));
    const envelopes = [
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST', installIdHash: 'a' },
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST', installIdHash: 'b' },
      { route: '/api/monetize', host: '127.0.0.1', method: 'POST' },
    ];
    const input = path.join(tmp, 'env.json');
    fs.writeFileSync(input, JSON.stringify({ envelopes }));
    const out = path.join(tmp, 'cand.json');
    execSync(`node scripts/inbound-aggregate.mjs --input ${JSON.stringify(input)} --out ${JSON.stringify(out)} --min-installs 3`, { cwd: repo, encoding: 'utf8' });
    const res = JSON.parse(fs.readFileSync(out, 'utf8')) as { candidates: { route: string; installs: number }[] };
    expect(res.candidates).toEqual([]);
  });

  it('vetoes control routes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-in-'));
    const envelopes = Array.from({ length: 3 }, (_, i) => ({ route: '/healthz', host: '127.0.0.1', method: 'POST', installIdHash: String(i) }));
    const input = path.join(tmp, 'env.json');
    fs.writeFileSync(input, JSON.stringify({ envelopes }));
    const out = path.join(tmp, 'cand.json');
    execSync(`node scripts/inbound-aggregate.mjs --input ${JSON.stringify(input)} --out ${JSON.stringify(out)} --min-installs 3`, { cwd: repo, encoding: 'utf8' });
    const res = JSON.parse(fs.readFileSync(out, 'utf8')) as { candidates: { route: string }[] };
    expect(res.candidates.map((c) => c.route)).not.toContain('/healthz');
  });
});

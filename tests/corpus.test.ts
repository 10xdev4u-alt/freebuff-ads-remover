import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadCorpus, verifyCorpus } from '../src/corpus.js';
import { classifyEndpoint } from '../src/surface.js';

describe('corpus', () => {
  it('loads and verifies golden corpus', () => {
    const dir = path.join(process.cwd(), 'corpus');
    const { entries, manifest } = loadCorpus(dir);
    expect(entries.length).toBe(manifest.entries);
    expect(manifest.ads).toBeGreaterThan(0);
    expect(verifyCorpus(dir)).toBe(true);
  });
  it('labels every ad with its classified surface', () => {
    const dir = path.join(process.cwd(), 'corpus');
    const { entries } = loadCorpus(dir);
    for (const e of entries) {
      if (e.label === 'ad') expect(e.surface).toBe(classifyEndpoint(e.path));
      else expect(e.surface).toBeNull();
    }
  });
  it('fails when golden.jsonl bytes change without a manifest update', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corp-bytes-'));
    const golden = path.join(tmp, 'golden.jsonl');
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'golden.jsonl'), golden);
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'manifest.json'), path.join(tmp, 'manifest.json'));
    const text = fs.readFileSync(golden, 'utf8');
    fs.writeFileSync(golden, text.replace('\n', '\n\n'));
    expect(verifyCorpus(tmp)).toBe(false);
  });

  it('accepts a manifest hashed from the raw golden.jsonl bytes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corp-raw-'));
    const golden = path.join(tmp, 'golden.jsonl');
    const manifestPath = path.join(tmp, 'manifest.json');
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'golden.jsonl'), golden);
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'manifest.json'), manifestPath);
    const text = fs.readFileSync(golden, 'utf8');
    fs.writeFileSync(golden, text.replace('\n', '\n\n'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { sha256: string };
    manifest.sha256 = crypto.createHash('sha256').update(fs.readFileSync(golden)).digest('hex');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(verifyCorpus(tmp)).toBe(true);
  });

  it('fails on tampered hash', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corp-'));
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'golden.jsonl'), path.join(tmp, 'golden.jsonl'));
    fs.copyFileSync(path.join(process.cwd(), 'corpus', 'manifest.json'), path.join(tmp, 'manifest.json'));
    const m = JSON.parse(fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8')) as { sha256: string };
    m.sha256 = '0'.repeat(64);
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(m));
    expect(verifyCorpus(tmp)).toBe(false);
  });
});

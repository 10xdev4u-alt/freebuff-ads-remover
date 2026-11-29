import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { missingCorpusAds } from '../scripts/lib/probe-set.mjs';

const corpusAds = Array.from({ length: 40 }, (_, i) => `/api/ad/r${String(i)}`);

describe('missingCorpusAds', () => {
  it('reports distinct corpus routes that were never probed despite duplicate probes', () => {
    const probed = corpusAds.slice(0, 20).flatMap((route) => [
      { kind: 'ad', route, pass: true },
      { kind: 'ad', route, pass: true },
    ]);
    expect(missingCorpusAds({ probes: probed }, corpusAds)).toEqual(corpusAds.slice(20));
  });

  it('returns nothing when every corpus route was probed at least once', () => {
    const probes = corpusAds.flatMap((route) => [
      { kind: 'ad', route, pass: true },
      { kind: 'control', route, pass: true },
    ]);
    expect(missingCorpusAds({ probes }, corpusAds)).toEqual([]);
  });

  it('ignores non-ad probes and tolerates a missing probe list', () => {
    expect(missingCorpusAds({ probes: [{ kind: 'control', route: corpusAds[0] }] }, corpusAds)).toEqual(corpusAds);
    expect(missingCorpusAds({}, corpusAds)).toEqual(corpusAds);
  });
});

describe('e2e-headless probe guard', () => {
  it('uses the distinct-route helper and reaps the process tree on failure', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'scripts', 'e2e-headless.mjs'), 'utf8');
    expect(source).toContain("from './lib/probe-set.mjs'");
    expect(source).toContain('missingCorpusAds(');
    expect(source).not.toContain('probedAds.length < corpusAds.length');
    const guard = source.slice(source.indexOf('missingCorpusAds('));
    expect(guard.slice(0, guard.indexOf('process.exit(1)'))).toContain('killTree()');
  });
});

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { checkLedger } from '../scripts/ledger-check.mjs';
import { evaluateReleaseCut } from '../scripts/release-gate.mjs';
import { healRelease } from '../scripts/heal-release.mjs';
import { isoWithOffset } from './iso-offset';

const sha = (value: string | Buffer) => 'sha256:' + createHash('sha256').update(value).digest('hex');

const deps = {
  runVitest: () => ({ code: 0, out: 'Tests 10 passed\nLines : 50.00%\nBranches : 40.00%' }),
  verifyManifest: () => true,
};

type Fixture = {
  root: string;
  now: number;
  oldAt: string;
  newAt: string;
  artifactOld: string;
  artifactNew: string;
  corpusOld: string;
  corpusNew: string;
};

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-release-'));
  const write = (rel: string, content: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  const now = Date.now();
  const oldAt = new Date(now - 60 * 60 * 1000).toISOString();
  const newAt = new Date(now - 60 * 1000).toISOString();

  const artifactOldText = `${JSON.stringify({ addEndpoints: [], addSelectors: {}, source: 'ci-healed:unknown' }, null, 2)}\n`;
  const artifactNewText = `${JSON.stringify({ addEndpoints: ['/api/ad/healed'], addSelectors: {}, source: 'ci-healed:unknown' }, null, 2)}\n`;
  const artifactOld = sha(artifactOldText);
  const artifactNew = sha(artifactNewText);

  const corpusOld = '{"path":"/api/ad/x","label":"ad","surface":"banner","source":"upstream-audit@0.0.209"}\n';
  const corpusNew = corpusOld
    + '{"path":"/api/ad/healed","label":"ad","surface":"banner","source":"upstream-audit@0.0.209"}\n';

  const liveOld = {
    at: oldAt,
    payloadVersion: '0.0.209',
    corpusHash: sha(corpusOld),
    probes: 42,
    pass: true,
    provenance: 'live-e2e',
    artifactHash: artifactOld,
    gate: { pass: true },
    loadConfirmed: true,
  };

  write('README.md', [
    '# Title',
    '',
    '[![Version: 1.29.0](https://img.shields.io/badge/version-1.29.0-blue)](CHANGELOG.md)',
    '',
    '| [Changelog](CHANGELOG.md) | Release history (current: `1.29.0`) |',
    '',
    'npm test            # vitest, 10 tests',
    '',
    'Verified live on `0.0.209`; current.',
    '',
    '# -> 1/1 ad routes blocked',
    '',
  ].join('\n'));
  write('index.html', [
    '<nav><span class="ver-pill">v1.29.0</span></nav>',
    '<span class="eyebrow"><span class="dot"></span> v1.29.0 · verified against Freebuff 0.0.209</span>',
    '<strong>10 tests</strong>',
    '<strong>1/1</strong> ad routes blocked<span class="sep">·</span>',
    '<span class="line" data-l="✓ 10 tests passed · 1 files">✓ 10 tests passed · 1 files</span>',
    '<span class="line" data-l="✓ 1/1 ad routes blocked">✓ 1/1 ad routes blocked</span>',
    '<span class="line" data-l="✓ verified against Freebuff 0.0.209">✓ verified against Freebuff 0.0.209</span>',
    '<span>coverage 50% lines</span>',
    'coverage:{lines:50,branches:40}',
    '<span>2 waves shipped</span>',
    `const receiptJson = { extensionVersion:'1.29.0', freebuffVersion:'0.0.209', hash:'${artifactOld}' };`,
  ].join('\n'));
  write('ROADMAP.md', '### Wave 1 — first\n### Wave 2 — second\n');
  write('CHANGELOG.md', '# Changelog\n\nIntro.\n\n## [1.29.0] - 2026-12-01\n\nnotes\n');
  write('tests/fixture.test.ts', '');
  write('package.json', `${JSON.stringify({ name: 'x', version: '1.29.0' }, null, 2)}\n`);
  write('package-lock.json', `${JSON.stringify({
    name: 'x',
    version: '1.29.0',
    packages: { '': { name: 'x', version: '1.29.0' } },
  }, null, 2)}\n`);

  write('config/generated-rules.json', artifactOldText);
  write('config/endpoint-baseline.json', `${JSON.stringify({
    version: 1,
    generatedAt: new Date(now - 60 * 60 * 1000).toISOString(),
    payloadVersion: '0.0.209',
    routes: ['/api/chat'],
  }, null, 2)}\n`);
  write('corpus/golden.jsonl', corpusOld);
  write('corpus/manifest.json', `${JSON.stringify({
    version: 1,
    freebuffVersion: '0.0.209',
    entries: 1,
    ads: 1,
    controls: 0,
    sha256: sha(corpusOld).slice('sha256:'.length),
  }, null, 2)}\n`);
  write('receipts/live-0.0.209.json', `${JSON.stringify(liveOld, null, 2)}\n`);
  // An older receipt still names the shipped artifact, so the signed feed's
  // healHash keeps matching a committed receipt after the delta lands.
  write('receipts/heal-0.0.205.json', `${JSON.stringify({
    at: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
    payloadVersion: '0.0.205',
    corpusHash: sha(corpusOld),
    artifactHash: artifactOld,
    gate: { pass: true },
    domGaps: [],
    provenance: 'machine',
  }, null, 2)}\n`);
  write('feed/manifest.json', `${JSON.stringify({
    version: 1,
    generatedAt: new Date(now - 60 * 60 * 1000).toISOString(),
    entries: [{ healHash: artifactOld, rules: { addEndpoints: [], addSelectors: {}, source: 'feed' }, route: null }],
    rollbackTo: null,
  }, null, 2)}\n`);
  write('live-proof/index.html', `<!doctype html><html><body><pre>${JSON.stringify(liveOld, null, 2)}</pre></body></html>`);
  write('release/last-cut.json', `${JSON.stringify({
    version: '1.29.0',
    payloadVersion: '0.0.209',
    artifactHash: artifactOld,
    receipt: 'receipts/live-0.0.209.json',
    at: liveOld.at,
  }, null, 2)}\n`);

  return { root, now, oldAt, newAt, artifactOld, artifactNew, corpusOld, corpusNew };
}

/** Mutates a clean tree into the state a heal PR carries: new artifact + corpus. */
function applyHealDelta(f: Fixture, payloadVersion = '0.0.209'): void {
  fs.writeFileSync(path.join(f.root, 'config', 'generated-rules.json'),
    `${JSON.stringify({ addEndpoints: ['/api/ad/healed'], addSelectors: {}, source: 'ci-healed:unknown' }, null, 2)}\n`);
  fs.writeFileSync(path.join(f.root, 'corpus', 'golden.jsonl'), f.corpusNew);
  fs.writeFileSync(path.join(f.root, 'corpus', 'manifest.json'), `${JSON.stringify({
    version: 1,
    freebuffVersion: payloadVersion,
    entries: 2,
    ads: 2,
    controls: 0,
    sha256: sha(f.corpusNew).slice('sha256:'.length),
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(f.root, 'config', 'endpoint-baseline.json'), `${JSON.stringify({
    version: 1,
    generatedAt: new Date(f.now - 60 * 1000).toISOString(),
    payloadVersion,
    routes: ['/api/chat'],
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(f.root, 'receipts', 'heal-0.0.209.json'), `${JSON.stringify({
    at: f.newAt,
    payloadVersion,
    corpusHash: sha(f.corpusNew),
    artifactHash: f.artifactNew,
    gate: { pass: true },
    domGaps: [],
    provenance: 'machine',
    version: '1.29.0',
  }, null, 2)}\n`);
}

function writeLiveReceipt(f: Fixture, overrides: Record<string, unknown> = {}, rel = 'out/live-receipt.json'): string {
  const receipt = {
    at: f.newAt,
    payloadVersion: '0.0.209',
    corpusHash: sha(f.corpusNew),
    probes: 42,
    pass: true,
    provenance: 'live-e2e',
    artifactHash: f.artifactNew,
    gate: { pass: true },
    loadConfirmed: true,
    ...overrides,
  };
  const file = path.join(f.root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(receipt, null, 2)}\n`);
  return rel;
}

const roots: string[] = [];
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

function fixture(): Fixture {
  const f = makeFixture();
  roots.push(f.root);
  return f;
}

describe('heal release assembly', () => {
  it('passes the ledger on a clean pre-delta tree', async () => {
    const f = fixture();
    const result = await checkLedger(f.root, deps);
    expect(result.findings).toEqual([]);
  });

  it('cannot pass the ledger as a plain heal PR: the shipped artifact has no live proof', async () => {
    const f = fixture();
    applyHealDelta(f);
    const result = await checkLedger(f.root, deps);
    expect(result.ok).toBe(false);
    expect(result.findings).toContain('live receipt artifactHash does not match config/generated-rules.json');
    expect(result.findings).toContain('landing ad-route claim 1/1 != corpus 2/2');
  });

  it('assembles the heal, live proof, marker and version into one converging commit', async () => {
    const f = fixture();
    applyHealDelta(f);
    const receipt = writeLiveReceipt(f);

    const result = healRelease(f.root, {
      receipt,
      now: f.now,
      date: '2026-12-05',
      notes: 'Wave 302: land the healed ruleset.',
    });

    expect(result.status).toBe('cut');
    expect(result.bump).toBe('patch');
    expect(result.version).toBe('1.29.1');
    expect(result.payloadVersion).toBe('0.0.209');
    expect(result.artifactHash).toBe(f.artifactNew);
    expect(result.receiptFile).toBe('receipts/live-0.0.209.json');

    const pkg = JSON.parse(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toBe('1.29.1');
    const marker = JSON.parse(fs.readFileSync(path.join(f.root, 'release', 'last-cut.json'), 'utf8')) as {
      version: string; payloadVersion: string; artifactHash: string; receipt: string;
    };
    expect(marker).toMatchObject({
      version: '1.29.1',
      payloadVersion: '0.0.209',
      artifactHash: f.artifactNew,
      receipt: 'receipts/live-0.0.209.json',
    });

    // The corpus-derived landing claims move with the corpus.
    const landing = fs.readFileSync(path.join(f.root, 'index.html'), 'utf8');
    expect(landing).toContain('<strong>2/2</strong> ad routes blocked');
    expect(landing).toContain('✓ 2/2 ad routes blocked');
    expect(fs.readFileSync(path.join(f.root, 'README.md'), 'utf8')).toContain('# -> 2/2 ad routes blocked');

    // The post-condition is the same gate release-cut runs: it must be a no-op.
    expect(evaluateReleaseCut(f.root, f.now).status).toBe('none');
    const ledger = await checkLedger(f.root, deps);
    expect(ledger.findings).toEqual([]);
    expect(ledger.ok).toBe(true);
  });

  it('bumps minor when the healing payload version changed', async () => {
    const f = fixture();
    applyHealDelta(f, '0.0.210');
    const receipt = writeLiveReceipt(f, { payloadVersion: '0.0.210' });

    const result = healRelease(f.root, { receipt, now: f.now, date: '2026-12-05' });

    expect(result.status).toBe('cut');
    expect(result.bump).toBe('minor');
    expect(result.version).toBe('1.30.0');
    expect(result.receiptFile).toBe('receipts/live-0.0.210.json');
    expect(fs.existsSync(path.join(f.root, 'receipts', 'live-0.0.210.json'))).toBe(true);

    expect(evaluateReleaseCut(f.root, f.now).status).toBe('none');
    expect((await checkLedger(f.root, deps)).findings).toEqual([]);
  });

  it('refuses a receipt that does not prove the healed artifact', async () => {
    const f = fixture();
    applyHealDelta(f);
    const receipt = writeLiveReceipt(f, { artifactHash: f.artifactOld });

    expect(() => healRelease(f.root, { receipt, now: f.now })).toThrow(/artifactHash .* does not match/);
    // Nothing was written.
    expect(JSON.parse(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8'))).toMatchObject({ version: '1.29.0' });
  });

  it('refuses a receipt for a different corpus', async () => {
    const f = fixture();
    applyHealDelta(f);
    const receipt = writeLiveReceipt(f, { corpusHash: sha(f.corpusOld) });

    expect(() => healRelease(f.root, { receipt, now: f.now })).toThrow(/corpusHash .* does not match/);
  });

  it('refuses a stale receipt', async () => {
    const f = fixture();
    applyHealDelta(f);
    const receipt = writeLiveReceipt(f, { at: new Date(f.now - 30 * 24 * 60 * 60 * 1000).toISOString() });

    expect(() => healRelease(f.root, { receipt, now: f.now })).toThrow(/stale/);
  });

  it('returns none on an already recorded tree and touches nothing', () => {
    const f = fixture();
    const readme = fs.readFileSync(path.join(f.root, 'README.md'), 'utf8');
    const landing = fs.readFileSync(path.join(f.root, 'index.html'), 'utf8');
    const pkg = fs.readFileSync(path.join(f.root, 'package.json'), 'utf8');

    const result = healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now });

    expect(result.status).toBe('none');
    expect(result.version).toBe('1.29.0');
    expect(result.files).toEqual([]);
    expect(fs.readFileSync(path.join(f.root, 'README.md'), 'utf8')).toBe(readme);
    expect(fs.readFileSync(path.join(f.root, 'index.html'), 'utf8')).toBe(landing);
    expect(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8')).toBe(pkg);
    expect(evaluateReleaseCut(f.root, f.now).status).toBe('none');
  });

  it('refuses a corpus-only refresh it cannot publish instead of rewriting claims', () => {
    const f = fixture();
    applyHealDelta(f);
    const first = writeLiveReceipt(f, {}, 'out/first.json');
    healRelease(f.root, { receipt: first, now: f.now, date: '2026-12-05' });

    // A corpus-only refresh lands a third ad route while the artifact bytes stay
    // put, so the recorded (payload, artifactHash) pair still matches. This
    // assembler cannot publish that delta: the marker, its receipt and the
    // live-proof page all describe the recorded cut, and a `none` run is gated
    // off from opening a PR, so rewriting the claims here only discards them.
    const corpusMore = f.corpusNew
      + '{"path":"/api/ad/new","label":"ad","surface":"banner","source":"upstream-audit@0.0.209"}\n';
    fs.writeFileSync(path.join(f.root, 'corpus', 'golden.jsonl'), corpusMore);
    fs.writeFileSync(path.join(f.root, 'corpus', 'manifest.json'), `${JSON.stringify({
      version: 1,
      freebuffVersion: '0.0.209',
      entries: 3,
      ads: 3,
      controls: 0,
      sha256: sha(corpusMore).slice('sha256:'.length),
    }, null, 2)}\n`);
    const second = writeLiveReceipt(f, {
      at: new Date(f.now - 30 * 1000).toISOString(),
      corpusHash: sha(corpusMore),
    }, 'out/second.json');

    const readme = fs.readFileSync(path.join(f.root, 'README.md'), 'utf8');
    const landing = fs.readFileSync(path.join(f.root, 'index.html'), 'utf8');

    expect(() => healRelease(f.root, { receipt: second, now: f.now, date: '2026-12-05' }))
      .toThrow(/corpus-only refresh/);

    // The unlandable delta must not be half-applied: the claims stay exactly as
    // the committed release describes them.
    expect(fs.readFileSync(path.join(f.root, 'README.md'), 'utf8')).toBe(readme);
    expect(fs.readFileSync(path.join(f.root, 'index.html'), 'utf8')).toBe(landing);
    expect(fs.readFileSync(path.join(f.root, 'README.md'), 'utf8')).toContain('# -> 2/2 ad routes blocked');
    expect(JSON.parse(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8'))).toMatchObject({ version: '1.29.1' });
  });

  it('refuses a stale README ad-route claim', () => {
    const f = fixture();
    const readme = fs.readFileSync(path.join(f.root, 'README.md'), 'utf8');
    fs.writeFileSync(path.join(f.root, 'README.md'), readme.replace('# -> 1/1', '# -> 2/2'));

    expect(() => healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now }))
      .toThrow(/README\.md claims 2\/2 ad routes but corpus\/golden\.jsonl has 1\/1/);
  });

  it('refuses a stale landing ad-route claim', () => {
    const f = fixture();
    const landing = fs.readFileSync(path.join(f.root, 'index.html'), 'utf8');
    fs.writeFileSync(path.join(f.root, 'index.html'), landing.replace('<strong>1/1</strong>', '<strong>2/2</strong>'));

    expect(() => healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now }))
      .toThrow(/index\.html <strong> claims 2\/2 ad routes but corpus\/golden\.jsonl has 1\/1/);
  });

  it('refuses a stale second landing claim when the first copy is current', () => {
    const f = fixture();
    // The landing page carries the check twice: a `data-l` copy and the visible
    // copy. A first-match check would miss this divergence.
    const landing = fs.readFileSync(path.join(f.root, 'index.html'), 'utf8');
    fs.writeFileSync(path.join(f.root, 'index.html'),
      landing.replace('>✓ 1/1 ad routes blocked<', '>✓ 2/2 ad routes blocked<'));

    expect(fs.readFileSync(path.join(f.root, 'index.html'), 'utf8'))
      .toContain('data-l="✓ 1/1 ad routes blocked"');
    expect(() => healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now }))
      .toThrow(/index\.html check claims 2\/2 ad routes but corpus\/golden\.jsonl has 1\/1/);
  });

  it('accepts a none run when e2e refreshed the marker receipt in place', () => {
    const f = fixture();
    // The real flow overwrites receipts/live-<payload>.json with the newest run;
    // the marker keeps its original `at` and points at that same file.
    const markerPath = path.join(f.root, 'release', 'last-cut.json');
    const marker = fs.readFileSync(markerPath, 'utf8');
    const receiptPath = path.join(f.root, 'receipts', 'live-0.0.209.json');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(receiptPath, `${JSON.stringify({ ...receipt, at: f.newAt }, null, 2)}\n`);

    const result = healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now });

    expect(result.status).toBe('none');
    expect(result.version).toBe('1.29.0');
    expect(fs.readFileSync(markerPath, 'utf8')).toBe(marker);
  });

  it('refuses a none run whose marker disagrees with package.json', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.root, 'package.json'), `${JSON.stringify({ name: 'x', version: '1.29.1' }, null, 2)}\n`);

    expect(() => healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now }))
      .toThrow(/release marker version 1\.29\.0 != package\.json 1\.29\.1/);
  });

  it('refuses a none run whose marker does not point at the newest live receipt', () => {
    const f = fixture();
    // A newer proof for the same pair: the pair check alone would call this
    // converged, but the ledger requires the marker to name the newest receipt.
    fs.writeFileSync(path.join(f.root, 'receipts', 'live-0.0.209-rerun.json'), `${JSON.stringify({
      at: f.newAt,
      payloadVersion: '0.0.209',
      corpusHash: sha(f.corpusOld),
      probes: 42,
      pass: true,
      provenance: 'live-e2e',
      artifactHash: f.artifactOld,
      gate: { pass: true },
      loadConfirmed: true,
    }, null, 2)}\n`);

    expect(() => healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now }))
      .toThrow(/not the newest (verified )?live receipt/);
  });

  it('cuts when an older live receipt has a lexically later offset timestamp', () => {
    const f = fixture();
    applyHealDelta(f);
    // An hour older, but its +02:00 wall time sorts after the new receipt's Z
    // time. A string comparison would refuse a legitimate cut.
    const olderAt = isoWithOffset(Date.parse(f.newAt) - 60 * 60 * 1000, 2);
    expect(olderAt >= f.newAt).toBe(true);
    fs.writeFileSync(path.join(f.root, 'receipts', 'live-0.0.208.json'),
      `${JSON.stringify({ at: olderAt, payloadVersion: '0.0.208' }, null, 2)}\n`);

    const receipt = writeLiveReceipt(f);
    const result = healRelease(f.root, { receipt, now: f.now, date: '2026-12-05' });
    expect(result.status).toBe('cut');
  });

  it('is idempotent: re-running on an assembled tree mints no second version', async () => {
    const f = fixture();
    applyHealDelta(f);
    const receipt = writeLiveReceipt(f);
    healRelease(f.root, { receipt, now: f.now, date: '2026-12-05' });

    const again = healRelease(f.root, { receipt: 'receipts/live-0.0.209.json', now: f.now, date: '2026-12-05' });
    expect(again.status).toBe('none');
    expect(JSON.parse(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8'))).toMatchObject({ version: '1.29.1' });
  });
});

describe('upstream heal-release wiring', () => {
  const workflow = fs.readFileSync(
    path.join(process.cwd(), '.github', 'workflows', 'upstream-proof.yml'),
    'utf8',
  );

  // Slice out one workflow step by its `- name:` marker, stopping at the next
  // top-level step. Assertions on a block cannot accidentally match a `path:`
  // or `shell:` that belongs to a different step.
  const stepBlock = (name: string): string => {
    const start = workflow.indexOf(`- name: ${name}`);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = workflow.slice(start);
    const next = rest.slice(1).search(/\n {6}- (?:name|uses|run):/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it('stops opening an unmergeable heal-only PR', () => {
    expect(workflow).not.toContain('Open heal PR');
    expect(workflow).not.toContain('ci/upstream-heal-');
  });

  it('hands the healed tree to E2E instead of abandoning it', () => {
    expect(workflow).toContain('name: upstream-healed-${{ steps.ver.outputs.version }}');
    expect(workflow).toContain('if: steps.drift.outputs.changed == \'true\'');
    expect(workflow).toContain('config/generated-rules.json');
    expect(workflow).toContain('config/endpoint-baseline.json');
  });

  it('proves the healed artifact and publishes its receipt', () => {
    expect(workflow).toContain('name: upstream-healed-${{ needs.audit.outputs.version }}');
    expect(workflow).toContain('--generated-rules config/generated-rules.json');
    expect(workflow).toContain('name: upstream-live-${{ needs.audit.outputs.version }}');
    expect(workflow).toContain('FREEBUFF_PAYLOAD_VERSION: ${{ needs.audit.outputs.version }}');
  });

  it('downloads the live receipt back into receipts/', () => {
    // The e2e job uploads `receipts/` as a single path, so the artifact is
    // rooted at `receipts/`; the release overlay must restore it there. A
    // `path: .` overlay scatters `live-<V>.json` to the repo root and the
    // assembler reads a missing/stale receipt.
    const step = stepBlock('Overlay live receipt');
    expect(step).toContain('name: upstream-live-${{ needs.audit.outputs.version }}');
    expect(step).toMatch(/^\s+path: receipts\s*$/m);
    expect(step).not.toMatch(/^\s+path: \.\s*$/m);
  });

  it('fails the release job when the assembler fails', () => {
    // `bash -e` does not imply pipefail: `node ... | tee` would exit 0 even
    // when node fails and still open the unmergeable heal-only PR.
    const step = stepBlock('Assemble the heal release');
    expect(step).toMatch(/^\s+shell: bash\s*$/m);
    expect(step).toMatch(/set -o pipefail/);
  });

  it('opens a heal PR only when the assembler cut a release', () => {
    // The release job already runs when drift was detected, but the assembler
    // can decide the (payload, artifactHash) pair is already recorded and
    // return `status: 'none'`. Opening a PR then ships nothing and claims a
    // heal that did not happen, so both publishing steps must gate on the
    // status the assembler actually reported.
    const assemble = stepBlock('Assemble the heal release');
    // The output must carry the parsed status, not a hard-coded literal, and
    // the allowlist keeps an unexpected value from silently skipping publish.
    expect(assemble).toMatch(/echo "status=\$status"\s*>>\s*"\$GITHUB_OUTPUT"/);
    expect(assemble).toMatch(/cut\|none/);

    for (const name of ['Compose PR body', 'Open heal release PR']) {
      const step = stepBlock(name);
      expect(step).toMatch(/if: steps\.assemble\.outputs\.status == 'cut'/);
    }
  });

  it('assembles one PR whose paths carry every pinned binding', () => {
    const release = workflow.slice(workflow.indexOf('\n  release:'));
    expect(release).toContain('node scripts/heal-release.mjs');
    expect(release).toContain('--receipt "receipts/live-${{ needs.audit.outputs.version }}.json"');
    expect(release).toContain('release/last-cut.json');
    expect(release).toContain('live-proof/index.html');
    expect(release).toContain('receipts/');
    expect(release).toContain('corpus/');
    expect(release).toContain('config/generated-rules.json');
    expect(release).toContain('labels: bot-train');
  });
});

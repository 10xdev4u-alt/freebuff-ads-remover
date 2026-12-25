import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(__dirname, '..');
const installs: Array<{ root: string; copy: string; binDir: string }> = [];
const children: ChildProcess[] = [];

type Run = { code: number | null; stdout: string; stderr: string };

beforeAll(() => {
  if (fs.existsSync(path.join(repo, 'dist', 'cli.js'))) return;
  const npmExecpath = process.env.npm_execpath;
  if (!npmExecpath) throw new Error('dist/cli.js is missing; run npm run build before tests');
  execFileSync(process.execPath, [npmExecpath, 'run', 'build'], { cwd: repo, stdio: 'inherit' });
});

afterEach(() => {
  children.splice(0).forEach((child) => { if (!child.killed) child.kill(); });
  installs.splice(0).forEach(({ root, binDir }) => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  });
});

function makeInstall(segment: string): { root: string; copy: string; binDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-path-'));
  const copy = path.join(root, segment);
  for (const dir of ['scripts', path.join('scripts', 'lib'), 'corpus', 'config', path.join('resources', 'orchestrator'), 'out']) {
    fs.mkdirSync(path.join(copy, dir), { recursive: true });
  }
  // These must be copies: Node resolves symlinks to their realpath, which
  // would hide the install-path bug import.meta.url is supposed to see.
  for (const script of ['self-heal.mjs', 'audit-endpoints.mjs', 'update-corpus.mjs']) {
    fs.copyFileSync(path.join(repo, 'scripts', script), path.join(copy, 'scripts', script));
  }
  fs.copyFileSync(
    path.join(repo, 'scripts', 'lib', 'artifact-identity.mjs'),
    path.join(copy, 'scripts', 'lib', 'artifact-identity.mjs'),
  );
  fs.copyFileSync(path.join(repo, 'corpus', 'golden.jsonl'), path.join(copy, 'corpus', 'golden.jsonl'));
  fs.writeFileSync(path.join(copy, 'corpus', 'manifest.json'), JSON.stringify({ freebuffVersion: 'sentinel' }));
  fs.copyFileSync(path.join(repo, 'config', 'endpoint-baseline.json'), path.join(copy, 'config', 'endpoint-baseline.json'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(copy, 'package.json'));
  fs.symlinkSync(path.join(repo, 'dist'), path.join(copy, 'dist'), 'dir');
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(copy, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(copy, 'resources', 'orchestrator', 'app.js'), '// benign fixture\nconst route = "/api/ad/refresh-probe";\n');
  fs.writeFileSync(path.join(copy, 'resources', 'package.json'), JSON.stringify({ version: '0.0.205' }));

  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-bin-'));
  fs.symlinkSync(process.execPath, path.join(binDir, 'node'));
  const install = { root, copy, binDir };
  installs.push(install);
  return install;
}

function run(install: { copy: string; binDir: string }, extra: string[] = []): Promise<Run> {
  return new Promise((resolve, reject) => {
    const args = [
      path.join(install.copy, 'scripts', 'self-heal.mjs'),
      '--resources', path.join(install.copy, 'resources'),
      '--out', path.join(install.copy, 'out', 'generated-rules.json'),
      '--json',
      ...extra,
    ];
    const child = spawn(process.execPath, args, {
      cwd: repo,
      env: { ...process.env, PATH: `${install.binDir}${path.delimiter}${process.env.PATH ?? ''}` },
    });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error('self-heal timed out')); }, 10000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function expectHealthy(install: { copy: string; binDir: string }): Promise<void> {
  const result = await run(install);
  expect(result.stderr).toBe('');
  expect(result.code).toBe(0);
  const summary = JSON.parse(result.stdout) as { pass: boolean; payloadVersion: string };
  expect(summary.pass).toBe(true);
  expect(summary.payloadVersion).toBe('0.0.205');
  const artifact = JSON.parse(fs.readFileSync(path.join(install.copy, 'out', 'generated-rules.json'), 'utf8')) as { source: string };
  expect(artifact.source).toBe('ci-healed:0.0.205');
  const manifest = JSON.parse(fs.readFileSync(path.join(install.copy, 'corpus', 'manifest.json'), 'utf8')) as { freebuffVersion: string };
  expect(manifest.freebuffVersion).toBe('0.0.205');
  const corpus = fs.readFileSync(path.join(install.copy, 'corpus', 'golden.jsonl'), 'utf8');
  expect(corpus).toContain('/api/ad/refresh-probe');
}

describe('self-heal install paths', () => {
  it('heals from a plain install path', async () => {
    await expectHealthy(makeInstall('plain'));
  });

  it('does not restamp the artifact when a second heal finds nothing new', async () => {
    const install = makeInstall('stable-source');
    expect((await run(install)).code).toBe(0);
    const artifactPath = path.join(install.copy, 'out', 'generated-rules.json');
    // Simulate the shipped artifact: rules already current, source from an
    // older heal whose payload version was unknown.
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as Record<string, unknown>;
    artifact.source = 'ci-healed:unknown';
    const pinned = JSON.stringify(artifact, null, 2);
    fs.writeFileSync(artifactPath, pinned);

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await run(install);
    expect(second.stderr).toBe('');
    expect(second.code).toBe(0);
    expect(fs.readFileSync(artifactPath, 'utf8')).toBe(pinned);
  });

  it('keeps the baseline byte-identical when only the clock moved', async () => {
    const install = makeInstall('stable-baseline');
    expect((await run(install)).code).toBe(0);
    const baselinePath = path.join(install.copy, 'out', 'endpoint-baseline.json');
    const pinned = fs.readFileSync(baselinePath);

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await run(install);
    expect(second.code).toBe(0);
    expect(fs.readFileSync(baselinePath).equals(pinned)).toBe(true);
  });

  it('leaves a receipt that binds the installed artifact byte-identical', async () => {
    const install = makeInstall('receipt-stable');
    const receiptPath = path.join(install.copy, 'out', 'heal-receipt.json');
    expect((await run(install, ['--receipt', receiptPath])).code).toBe(0);
    const pinned = fs.readFileSync(receiptPath);

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await run(install, ['--receipt', receiptPath]);
    expect(second.stderr).toBe('');
    expect(second.code).toBe(0);
    expect(fs.readFileSync(receiptPath).equals(pinned)).toBe(true);
  });

  it('repairs a receipt left missing by an interrupted write', async () => {
    const install = makeInstall('receipt-missing');
    const receiptPath = path.join(install.copy, 'out', 'heal-receipt.json');
    const artifactPath = path.join(install.copy, 'out', 'generated-rules.json');
    expect((await run(install, ['--receipt', receiptPath])).code).toBe(0);
    const installed = fs.readFileSync(artifactPath);
    const installedHash = 'sha256:' + createHash('sha256').update(installed).digest('hex');
    fs.rmSync(receiptPath);

    const second = await run(install, ['--receipt', receiptPath]);
    expect(second.stderr).toBe('');
    expect(second.code).toBe(0);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as { artifactHash: string };
    expect(receipt.artifactHash).toBe(installedHash);
    expect(fs.readFileSync(artifactPath).equals(installed)).toBe(true);
  });

  it('repairs a stale receipt that does not bind the installed artifact', async () => {
    const install = makeInstall('receipt-stale');
    const receiptPath = path.join(install.copy, 'out', 'heal-receipt.json');
    const artifactPath = path.join(install.copy, 'out', 'generated-rules.json');
    expect((await run(install, ['--receipt', receiptPath])).code).toBe(0);
    const installed = fs.readFileSync(artifactPath);
    const installedHash = 'sha256:' + createHash('sha256').update(installed).digest('hex');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, artifactHash: 'sha256:stale' }, null, 2));

    const second = await run(install, ['--receipt', receiptPath]);
    expect(second.stderr).toBe('');
    expect(second.code).toBe(0);
    const repaired = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as { artifactHash: string };
    expect(repaired.artifactHash).toBe(installedHash);
  });

  it('rebinds a receipt whose corpus hash no longer matches the verified corpus', async () => {
    const install = makeInstall('receipt-corpus');
    const receiptPath = path.join(install.copy, 'out', 'heal-receipt.json');
    expect((await run(install, ['--receipt', receiptPath])).code).toBe(0);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    const verifiedCorpusHash = receipt.corpusHash;
    expect(verifiedCorpusHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, corpusHash: 'sha256:stale' }, null, 2));

    const second = await run(install, ['--receipt', receiptPath]);
    expect(second.stderr).toBe('');
    expect(second.code).toBe(0);
    const repaired = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as { corpusHash: string };
    expect(repaired.corpusHash).toBe(verifiedCorpusHash);
  });

  it('writes the artifact when --existing matches but --out is missing', async () => {
    const install = makeInstall('seed-only');
    expect((await run(install)).code).toBe(0);
    const outPath = path.join(install.copy, 'out', 'generated-rules.json');
    const seedPath = path.join(install.copy, 'out', 'seed.json');
    fs.copyFileSync(outPath, seedPath);
    fs.rmSync(outPath);

    const result = await run(install, ['--existing', seedPath]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(fs.existsSync(outPath)).toBe(true);
    expect(fs.readFileSync(outPath, 'utf8')).toBe(fs.readFileSync(seedPath, 'utf8'));
  });

  it.each(['with space', 'with%20literal', 'with"quote'])('heals from an install path containing %s', async (segment) => {
    await expectHealthy(makeInstall(segment));
  });

  it('fails closed when the existing artifact is unreadable', async () => {
    const install = makeInstall('corrupt-existing');
    const bad = path.join(install.copy, 'out', 'bad.json');
    fs.writeFileSync(bad, '{ not json');
    const result = await run(install, ['--existing', bad]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('existing artifact unreadable');
    expect(fs.existsSync(path.join(install.copy, 'out', 'generated-rules.json'))).toBe(false);
  });

  it('cleans .heal-tmp when a control route aborts the heal', async () => {
    const install = makeInstall('failure');
    const seed = path.join(install.copy, 'out', 'seed.json');
    fs.writeFileSync(seed, JSON.stringify({
      addEndpoints: ['/api/ad/refresh-probe'], addSelectors: {}, source: 'test:seed',
    }));
    const result = await run(install, [
      '--existing', seed, '--control-routes', '/api/ad/refresh-probe',
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('control route in delta');
    expect(fs.existsSync(path.join(install.copy, '.heal-tmp'))).toBe(false);
  });
});

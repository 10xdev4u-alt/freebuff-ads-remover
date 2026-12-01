import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(__dirname, '..');
const bin = path.join(repo, 'bin', 'farbuff.mjs');
const cleanups: Array<() => void> = [];
const children: ChildProcess[] = [];

type Run = { code: number | null; stdout: string; stderr: string };

function run(args: string[], cwd: string, env: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env } });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI timed out')); }, 10000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

type HeldServer = {
  port: number;
  bodies: string[];
  firstRequest: Promise<void>;
  release: () => void;
  close: () => void;
};

async function heldServer(status = 200): Promise<HeldServer> {
  const bodies: string[] = [];
  let first!: () => void;
  const firstRequest = new Promise<void>((resolve) => { first = resolve; });
  let go!: () => void;
  const released = new Promise<void>((resolve) => { go = resolve; });
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => {
      bodies.push(body);
      first();
      void released.then(() => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    port,
    bodies,
    firstRequest,
    release: () => { go(); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

beforeAll(() => {
  if (fs.existsSync(path.join(repo, 'dist', 'cli.js'))) return;
  const npmExecpath = process.env.npm_execpath;
  if (!npmExecpath) throw new Error('dist/cli.js is missing; run npm run build before tests');
  execFileSync(process.execPath, [npmExecpath, 'run', 'build'], {
    cwd: repo, stdio: 'inherit',
  });
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => { cleanup(); });
  children.splice(0).forEach((child) => { if (!child.killed) child.kill(); });
});

async function relayCase(command: 'submit-misses' | 'submit-outcomes', file: string): Promise<void> {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-entry-config-'));
  cleanups.push(() => { fs.rmSync(configDir, { recursive: true, force: true }); });
  const rows = [
    { v: 1, at: 1, route: '/a' },
    { v: 1, at: 2, route: '/b' },
  ];
  fs.writeFileSync(path.join(configDir, file), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  const server = await heldServer();
  cleanups.push(server.close);
  const closed = run([bin, command, '--url', `http://127.0.0.1:${String(server.port)}/submit`], repo, {
    FREEBUFF_CONFIG_DIR: configDir,
  });
  const winner = await Promise.race([
    server.firstRequest.then(() => 'request'),
    closed.then(() => 'exit'),
  ]);
  expect(winner, 'the POST must arrive before the process exits').toBe('request');

  server.release();
  const result = await closed;
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('"submitted":2');
  expect(result.stdout).toContain('"status":200');
  const submitted = JSON.parse(server.bodies[0] ?? '{}') as { envelopes: unknown[] };
  expect(submitted.envelopes).toHaveLength(2);
  expect(fs.readFileSync(path.join(configDir, file), 'utf8').trim()).toBe('');
}

async function relayBatchCase(
  command: 'submit-misses' | 'submit-outcomes',
  file: string,
  section: 'inbound' | 'outbound',
  maxBatch: number,
  extraArgs: string[] = [],
): Promise<string> {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-batch-config-'));
  cleanups.push(() => { fs.rmSync(configDir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({
    [section]: { enabled: true, submitUrl: 'http://127.0.0.1:1/submit', maxBatch },
  }));
  const rows = [1, 2, 3].map((at) => ({ v: 1, at, route: `/api/ad/${String(at)}`, healHash: 'h', suppressed: true }));
  fs.writeFileSync(path.join(configDir, file), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  const server = await heldServer();
  cleanups.push(server.close);
  const closed = run([bin, command, '--url', `http://127.0.0.1:${String(server.port)}/submit`, ...extraArgs], repo, {
    FREEBUFF_CONFIG_DIR: configDir,
  });
  await server.firstRequest;
  server.release();
  const result = await closed;
  expect(result.code).toBe(0);
  return server.bodies[0] ?? '{}';
}

async function relayFailureCase(command: 'submit-misses' | 'submit-outcomes', file: string): Promise<void> {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-relay-fail-'));
  cleanups.push(() => { fs.rmSync(configDir, { recursive: true, force: true }); });
  const rows = [
    { v: 1, at: 1, route: '/api/ad/x', healHash: 'h', suppressed: true },
    { v: 1, at: 2, route: '/api/ad/y', healHash: 'h', suppressed: true },
  ];
  const original = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  fs.writeFileSync(path.join(configDir, file), original);

  const server = await heldServer(500);
  cleanups.push(server.close);
  const closed = run([bin, command, '--url', `http://127.0.0.1:${String(server.port)}/submit`], repo, {
    FREEBUFF_CONFIG_DIR: configDir,
  });
  await server.firstRequest;
  server.release();
  const result = await closed;
  expect(result.code).toBe(1);
  expect(result.stdout).toContain('"status":500');
  expect(fs.readFileSync(path.join(configDir, file), 'utf8')).toBe(original);
}

describe('farbuff CLI entry point', () => {
  it('exits non-zero when submit-misses is rejected', async () => {
    await relayFailureCase('submit-misses', 'miss-log.jsonl');
  });

  it('exits non-zero when submit-outcomes is rejected', async () => {
    await relayFailureCase('submit-outcomes', 'outcomes.jsonl');
  });

  it('lets submit-misses finish before the process exits', async () => {
    await relayCase('submit-misses', 'miss-log.jsonl');
  });

  it('lets submit-outcomes finish before the process exits', async () => {
    await relayCase('submit-outcomes', 'outcomes.jsonl');
  });

  it('bounds submit-outcomes by the configured maxBatch', async () => {
    const body = await relayBatchCase('submit-outcomes', 'outcomes.jsonl', 'outbound', 1);
    expect((JSON.parse(body) as { envelopes: unknown[] }).envelopes).toHaveLength(1);
  });

  it('bounds submit-misses by the configured maxBatch', async () => {
    const body = await relayBatchCase('submit-misses', 'miss-log.jsonl', 'inbound', 1);
    expect((JSON.parse(body) as { envelopes: unknown[] }).envelopes).toHaveLength(1);
  });

  it('falls back to the configured maxBatch when the flag is not a positive integer', async () => {
    const body = await relayBatchCase('submit-outcomes', 'outcomes.jsonl', 'outbound', 2, ['--max-batch', '0']);
    expect((JSON.parse(body) as { envelopes: unknown[] }).envelopes).toHaveLength(2);
  });

  it.each(['with space', 'with%20literal'])('resolves dist under the install path %s', async (segment) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-entry-'));
    const spaced = path.join(root, segment);
    cleanups.push(() => { fs.rmSync(root, { recursive: true, force: true }); });
    const binDir = path.join(spaced, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const spacedBin = path.join(binDir, 'farbuff.mjs');
    fs.copyFileSync(bin, spacedBin);
    fs.symlinkSync(path.join(repo, 'dist'), path.join(spaced, 'dist'), 'dir');
    const configDir = path.join(spaced, 'config');
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ feed: { enabled: true } }));

    const result = await run([spacedBin, 'config-get', 'feed.enabled'], repo, {
      FREEBUFF_CONFIG_DIR: configDir,
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('true');
    expect(result.stderr).toBe('');
  });

  it('reports a signal-killed update as failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-update-signal-'));
    cleanups.push(() => { fs.rmSync(root, { recursive: true, force: true }); });
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(binDir);
    const testBin = path.join(binDir, 'farbuff.mjs');
    fs.copyFileSync(bin, testBin);
    // Copy rather than symlink so __dirname resolves inside this fixture and
    // the self-killing update script is the one actually invoked.
    fs.cpSync(path.join(repo, 'dist'), path.join(root, 'dist'), { recursive: true });
    const scripts = path.join(root, 'scripts');
    fs.mkdirSync(scripts);
    fs.writeFileSync(path.join(scripts, 'update.mjs'), "process.kill(process.pid, 'SIGTERM');\n");
    const configDir = path.join(root, 'config');
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, 'config.json'), '{}');

    const result = await run([testBin, 'update'], root, { FREEBUFF_CONFIG_DIR: configDir });
    expect(result.code).toBe(1);
  });

  it('reports a signal-killed feed-sync as failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-feedsync-signal-'));
    cleanups.push(() => { fs.rmSync(root, { recursive: true, force: true }); });
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(binDir);
    const testBin = path.join(binDir, 'farbuff.mjs');
    fs.copyFileSync(bin, testBin);
    fs.cpSync(path.join(repo, 'dist'), path.join(root, 'dist'), { recursive: true });
    const scripts = path.join(root, 'scripts');
    fs.mkdirSync(scripts);
    fs.writeFileSync(path.join(scripts, 'feed-sync.mjs'), "process.kill(process.pid, 'SIGTERM');\n");
    const configDir = path.join(root, 'config');
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, 'config.json'), '{}');

    const result = await run([
      testBin, 'feed-sync', '--url', 'http://example.invalid/manifest.json', '--dir', configDir,
    ], root, { FREEBUFF_CONFIG_DIR: configDir });
    expect(result.code).toBe(1);
  });

  it('resolves the audit script from the install dir, not cwd', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-audit-cwd-'));
    cleanups.push(() => { fs.rmSync(elsewhere, { recursive: true, force: true }); });
    const result = await run([bin, 'audit', path.join(elsewhere, 'missing-resources')], elsewhere, {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('usage: audit-endpoints.mjs');
    expect(result.stderr).not.toContain('Cannot find module');
  });

  it('preserves command exit codes', async () => {
    const unknown = await run([bin, 'unknown-command'], repo, {});
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command');
    const help = await run([bin, 'help'], repo, {});
    expect(help.code).toBe(0);
  });
});

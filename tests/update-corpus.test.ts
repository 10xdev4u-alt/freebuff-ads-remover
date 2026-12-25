import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const repo = process.cwd();
const script = path.join(repo, 'scripts', 'update-corpus.mjs');

beforeAll(() => {
  if (
    !fs.existsSync(path.join(repo, 'dist', 'candidates.js')) ||
    !fs.existsSync(path.join(repo, 'dist', 'surface.js'))
  ) {
    execFileSync('npm', ['run', 'build'], { cwd: repo, stdio: 'inherit' });
  }
});

describe('update-corpus', () => {
  it('preserves controls and source tags from earlier runs', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-'));
    try {
      fs.mkdirSync(path.join(project, 'corpus'), { recursive: true });
      const golden = [
        { path: '/api/ad/known', label: 'ad', surface: 'sponsorBreak', source: 'upstream-audit@0.0.201' },
        { path: '/healthz', label: 'control', surface: null, source: 'upstream-audit@0.0.201' },
        { path: '/custom/control', label: 'control', surface: null, source: 'manual@2026-01-01' },
        { path: '/api/ad/control', label: 'control', surface: null, source: 'manual@2026-01-01' },
      ];
      fs.writeFileSync(
        path.join(project, 'corpus', 'golden.jsonl'),
        golden.map((e) => JSON.stringify(e)).join('\n') + '\n',
      );
      const resources = path.join(project, 'resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'app.js'),
        'const x = "/api/ad/new";\nconst y = "/api/ad/control";\n',
      );

      const out = path.join(project, 'out', 'golden.jsonl');
      const manifest = path.join(project, 'out', 'manifest.json');
      const r = spawnSync(
        process.execPath,
        [script, '--resources', resources, '--out', out, '--manifest', manifest, '--version', '0.0.204'],
        { cwd: project, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);

      const entries = fs
        .readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { path: string; label: string; source: string });
      const custom = entries.find((e) => e.path === '/custom/control');
      expect(custom).toBeDefined();
      expect(custom?.source).toBe('manual@2026-01-01');
      const known = entries.find((e) => e.path === '/api/ad/known');
      expect(known?.source).toBe('upstream-audit@0.0.201');
      expect(entries.some((e) => e.path === '/api/ad/new')).toBe(true);
      // A retained control that looks ad-shaped must stay a control only.
      expect(entries.filter((e) => e.path === '/api/ad/control').map((e) => e.label)).toEqual(['control']);
      // Atomic writes must not leave temp files behind.
      expect(fs.existsSync(out + '.tmp')).toBe(false);
      expect(fs.existsSync(manifest + '.tmp')).toBe(false);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it('finds an ad route built from a template prefix', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-template-'));
    try {
      const resources = path.join(project, 'resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'app.js'),
        'const HOST = "http://127.0.0.1:5174";\nfetch(`${HOST}/api/ad/template-prefix`);\n',
      );

      const out = path.join(project, 'out', 'golden.jsonl');
      const manifest = path.join(project, 'out', 'manifest.json');
      const r = spawnSync(
        process.execPath,
        [script, '--resources', resources, '--out', out, '--manifest', manifest, '--version', '0.0.209'],
        { cwd: project, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);

      const entries = fs
        .readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { path: string; label: string });
      // The audit would heal this route, but the corpus refresher must also
      // carry it or verifyDelta has no sentinel for a later regression.
      expect(entries.find((e) => e.path === '/api/ad/template-prefix')?.label).toBe('ad');
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it('keeps the literal suffix after a complete template expression', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-expression-'));
    try {
      const resources = path.join(project, 'resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'app.js'),
        'const HOST = "http://127.0.0.1:5174";\nconst id = "abc";\n'
          + 'fetch(`${HOST}/api/ad/template-expr/${encodeURIComponent(id)}/history`);\n',
      );

      const out = path.join(project, 'out', 'golden.jsonl');
      const manifest = path.join(project, 'out', 'manifest.json');
      const r = spawnSync(
        process.execPath,
        [script, '--resources', resources, '--out', out, '--manifest', manifest, '--version', '0.0.209'],
        { cwd: project, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);

      const paths = fs
        .readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { path: string }).path);
      // The recorded route must keep `/history`; truncating at `(` records a
      // key that never matches the real request.
      expect(paths).toContain('/api/ad/template-expr/:param/history');
      expect(paths.some((p) => p.includes('${'))).toBe(false);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it('keeps a literal dollar sign in a corpus route', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-dollar-'));
    try {
      const resources = path.join(project, 'resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'app.js'),
        'fetch("/api/ad/dollar/$metadata");\n',
      );

      const out = path.join(project, 'out', 'golden.jsonl');
      const manifest = path.join(project, 'out', 'manifest.json');
      const r = spawnSync(
        process.execPath,
        [script, '--resources', resources, '--out', out, '--manifest', manifest, '--version', '0.0.209'],
        { cwd: project, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);

      const paths = fs
        .readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { path: string }).path);
      // Stopping at the literal `$` records `/api/ad/dollar/`, which never
      // matches the real request and drops the sentinel from the corpus.
      expect(paths).toContain('/api/ad/dollar/$metadata');
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it('keeps a request nested inside a template interpolation', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'far-corpus-nested-'));
    try {
      const resources = path.join(project, 'resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'app.js'),
        'const HOST = "http://127.0.0.1:5174";\nconst flag = true;\n'
          + 'fetch(`${HOST}/api/account/${await fetch("/api/ad/nested").then((r) => r.text())}/profile`);\n'
          + 'fetch(`/api/ad/backtick/${flag ? `a` : `b`}`);\n',
      );

      const out = path.join(project, 'out', 'golden.jsonl');
      const manifest = path.join(project, 'out', 'manifest.json');
      const r = spawnSync(
        process.execPath,
        [script, '--resources', resources, '--out', out, '--manifest', manifest, '--version', '0.0.209'],
        { cwd: project, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);

      const entries = fs
        .readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { path: string; label: string });
      // The outer account route is not an ad, but the nested ad request inside
      // its `${...}` body must still become a corpus sentinel.
      expect(entries.find((e) => e.path === '/api/ad/nested')?.label).toBe('ad');
      // A `${...}` body with backtick-quoted segments must stay one group.
      expect(entries.find((e) => e.path === '/api/ad/backtick/:param')?.label).toBe('ad');
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

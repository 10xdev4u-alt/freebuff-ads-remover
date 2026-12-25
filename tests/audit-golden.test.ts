import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';

const repo = path.resolve(__dirname, '..');
const goldens = path.join(repo, 'tests', 'fixtures', 'audit-golden');

type Audit = {
  freebuffVersion: string | null;
  routes: {
    total: number;
    blocked: number;
    missing: string[];
    missingDetail: unknown[];
    candidates: unknown[];
    absolute: string[];
    hostCandidates: string[];
    classifications: Record<string, { candidate: boolean; confidence: number; signals: string[] }>;
  };
  dom: { total: number; covered: number; gaps: string[] };
  css: { total: number; covered: number; gaps: string[] };
  baseline: { newRoutes: string[]; changedClassification: string[] };
  pass: boolean;
};

function runAudit(fixture: string): Audit {
  const dir = path.join(repo, 'tests', 'fixtures', fixture, 'resources');
  const args = ['scripts/audit-endpoints.mjs', dir, '--json'];
  try {
    return JSON.parse(execFileSync(process.execPath, args, { cwd: repo, encoding: 'utf8' })) as Audit;
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout?.toString() ?? '';
    if (!stdout) throw error;
    return JSON.parse(stdout) as Audit;
  }
}

beforeAll(() => {
  const interceptor = path.join(repo, 'dist', 'interceptor.js');
  if (fs.existsSync(interceptor)) return;
  const npmExecpath = process.env.npm_execpath;
  if (!npmExecpath) throw new Error('dist/interceptor.js is missing; run npm run build before tests');
  execFileSync(process.execPath, [npmExecpath, 'run', 'build'], {
    cwd: repo, stdio: 'inherit',
  });
});

describe('audit JSON golden contract', () => {
  it('pins the full audit summary for the absolute-URL fixture', () => {
    const goldenPath = path.join(goldens, 'payload-absolute.json');
    expect(fs.existsSync(goldenPath), 'run the audit once to capture the golden').toBe(true);
    const expected = JSON.parse(fs.readFileSync(goldenPath, 'utf8')) as Audit;
    const actual = runAudit('payload-absolute');
    // The fixture has no package.json, so the audit falls back to the repo's
    // endpoint-baseline payload version. Keep that field dynamic instead of
    // pinning a release number in the golden: a heal-release bump must not
    // break this contract.
    expect(actual.freebuffVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect({ ...actual, freebuffVersion: expected.freebuffVersion }).toEqual(expected);
  });

  it('pins the full audit summary for the payload-gap fixture', () => {
    const goldenPath = path.join(goldens, 'payload-gap.json');
    expect(fs.existsSync(goldenPath), 'run the audit once to capture the golden').toBe(true);
    const expected = JSON.parse(fs.readFileSync(goldenPath, 'utf8')) as Audit;
    const actual = runAudit('payload-gap');
    expect(actual.freebuffVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect({ ...actual, freebuffVersion: expected.freebuffVersion }).toEqual(expected);
  });

  it('does not certify a class the shipped CSS cannot match', () => {
    const audit = runAudit('payload-dom-case');
    expect(audit.dom.gaps).toContain('.Sponsor-Break');
    expect(audit.css.gaps).toContain('sponsored');
    expect(audit.pass).toBe(false);
  });

  it('emits the payload version that self-heal consumes', () => {
    for (const fixture of ['payload-absolute', 'payload-gap']) {
      const audit = runAudit(fixture);
      expect(audit.freebuffVersion, fixture).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('pins the heal-consumed route and DOM fields as load-bearing facts', () => {
    const absolute = runAudit('payload-absolute');
    expect(absolute.routes.missing).toContain('https://ads.example.com/api/ad/wave59-absolute');
    expect(absolute.routes.hostCandidates).toEqual(expect.any(Array));
    expect(absolute.dom.gaps).toEqual(expect.any(Array));
    expect(absolute.routes.classifications).toEqual(expect.any(Object));
    expect(absolute.pass).toBe(false);

    const gap = runAudit('payload-gap');
    expect(gap.routes.missing).toContain('/api/ad/wave29-proof');
    expect(gap.pass).toBe(false);
  });

  it('discovers an ad route that follows a template expression', () => {
    // `fetch(`${host}/api/ad/x`)` puts the path inside a template literal but
    // not immediately after its opening backtick. The quote-anchored scan never
    // saw it, so a route added this way leaked while the audit still passed.
    const audit = runAudit('payload-template-prefix');
    expect(audit.routes.missing).toContain('/api/ad/wave39-template');
    expect(audit.routes.classifications['/api/ad/wave39-template']?.candidate).toBe(true);
    expect(audit.pass).toBe(false);
  });

  it('keeps the literal suffix after a complete template expression', () => {
    // A scanner that stops at `(` inside `${encodeURIComponent(id)}` records
    // `/api/ad/wave39/${encodeURIComponent` and drops `/history`. The route is
    // then stored under a wrong key and never healed under its real path.
    const audit = runAudit('payload-template-expression');
    const route = '/api/ad/wave39/:param/history';
    expect(audit.routes.missing).toContain(route);
    expect(audit.routes.classifications[route]?.candidate).toBe(true);
    expect(audit.routes.classifications['/api/ad/wave39/${encodeURIComponent']).toBeUndefined();
    expect(audit.pass).toBe(false);
  });

  it('keeps a literal dollar sign in a route path', () => {
    // `fetch("/api/ad/$metadata")` was captured whole by the old matcher. A
    // matcher that only accepts `$` as the start of `${...}` stops at
    // `/api/ad/` (which the audit ignores), so the route disappears.
    const audit = runAudit('payload-template-dollar');
    expect(audit.routes.missing).toContain('/api/ad/$metadata');
    expect(audit.routes.classifications['/api/ad/$metadata']?.candidate).toBe(true);
    expect(audit.pass).toBe(false);
  });

  it('still discovers a request nested inside a template interpolation', () => {
    // The outer route normalizes to a non-ad account path. The inner request
    // is an ad endpoint and must be recorded independently.
    const audit = runAudit('payload-template-nested');
    expect(audit.routes.missing).toContain('/api/ad/new');
    expect(audit.routes.classifications['/api/ad/new']?.candidate).toBe(true);
    expect(audit.routes.classifications['/api/account/:param/profile']?.candidate).toBe(false);
    // A `${...}` body with its own backtick-quoted segments is still one group;
    // stopping at the literal `$` would drop `/api/ad/:param` entirely.
    expect(audit.routes.missing).toContain('/api/ad/backtick/:param');
    expect(audit.routes.classifications['/api/ad/backtick/:param']?.candidate).toBe(true);
    expect(audit.pass).toBe(false);
  });
});

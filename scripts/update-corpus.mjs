#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
function get(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i+1] : null; }
const resources = get('--resources');
const out = get('--out') || 'corpus/golden.jsonl';
const manifestOut = get('--manifest') || 'corpus/manifest.json';
const dryRun = args.includes('--dry-run');
const version = get('--version') || '0.0.204';
// The additive-superset check must read the corpus this run is refreshing, not
// always the repo corpus. A caller healing into a custom --out passes
// --baseline so a second run into the same directory does not drop entries the
// first run added.
const baseline = get('--baseline');

if (!resources) { console.error('usage: update-corpus.mjs --resources <dir> [--version X] [--dry-run]'); process.exit(2); }

// Loaded only after arg validation so a missing --resources exits 2 without
// requiring a prior build.
const { classifyRoute } = await import('../dist/candidates.js');
const { classifyEndpoint } = await import('../dist/surface.js');

// Load existing corpus for additive-superset check
let existingAds = new Set();
let existingControls = new Set();
const existingSource = new Map();
const corpusPath = path.resolve(baseline || 'corpus/golden.jsonl');
if (fs.existsSync(corpusPath)) {
  for (const line of fs.readFileSync(corpusPath,'utf8').trim().split('\n').filter(Boolean)) {
    try { const e = JSON.parse(line); if (e.label === 'ad') existingAds.add(e.path); else if (e.label === 'control') existingControls.add(e.path); if (e.path && e.source) existingSource.set(e.path, e.source); } catch {}
  }
}

const CONTROL_ROUTES = ['/healthz', '/api/account/usage'];

// Walk resources for ad-shaped routes (reuse audit output if present)
let routes = [];
const auditPath = path.join(resources, '..', 'audit.json');
// Try to gather from a simple scan of js files for /api/ paths
function scan(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...scan(f));
    else if (/\.(js|mjs|cjs)$/.test(e.name)) {
      const txt = fs.readFileSync(f, 'utf8');
      // Same shape as scripts/audit-endpoints.mjs: a path inside a template
      // literal follows an expression (`${host}/api/ad/x`), so `}` must anchor
      // it too. A complete `${...}` group may contain parentheses
      // (`${encodeURIComponent(id)}`), and the literal suffix after it is part
      // of the route, so capture the whole group instead of stopping at `(`.
      const re = /["'`}](\/api\/(?:[a-zA-Z0-9/_.:-]|\$\{[^}`\n]*\})*)/g;
      let m; while ((m = re.exec(txt))) out.push(m[1].replace(/\$\{[^}]*\}/g, ':param'));
    }
  }
  return out;
}
const found = [...new Set(scan(resources))];

const ads = new Set(existingAds);
// Keep controls added by earlier runs; the hardcoded pair is the minimum.
const controls = new Set([...existingControls, ...CONTROL_ROUTES]);
for (const r of found) {
  // A retained control must never also be classified as an ad, or the corpus
  // carries both labels for one path.
  if (controls.has(r)) continue;
  if (classifyRoute(r).candidate) ads.add(r);
}

// Additive superset check
for (const a of existingAds) if (!ads.has(a)) { console.error('DROPPED golden ad:', a); process.exit(1); }

const sourceFor = (p) => existingSource.get(p) || `upstream-audit@${version}`;
const entries = [
  ...[...ads].map((p) => ({ path: p, label: 'ad', surface: classifyEndpoint(p), source: sourceFor(p) })),
  ...[...controls].map((p) => ({ path: p, label: 'control', surface: null, source: sourceFor(p) })),
];

const body = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const hash = crypto.createHash('sha256').update(body).digest('hex');

if (dryRun) {
  console.log('would write', entries.length, 'entries (ads:', ads.size, 'controls:', controls.size, ')');
  console.log('hash:', hash);
  process.exit(0);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
// Write through a sibling temp file and rename: a crash or ENOSPC mid-write
// must leave the previous corpus intact rather than a truncated one.
fs.writeFileSync(out + '.tmp', body);
fs.renameSync(out + '.tmp', out);
fs.writeFileSync(manifestOut + '.tmp', JSON.stringify({ version: 1, freebuffVersion: version, entries: entries.length, ads: ads.size, controls: controls.size, sha256: hash }, null, 2) + '\n');
fs.renameSync(manifestOut + '.tmp', manifestOut);
console.log(JSON.stringify({ entries: entries.length, ads: ads.size, controls: controls.size, hash }));

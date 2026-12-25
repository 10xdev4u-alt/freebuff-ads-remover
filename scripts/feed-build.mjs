#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { orderByReceiptTime } from './lib/live-receipt.mjs';

const args = process.argv.slice(2);
function get(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; }
const artifactPath = get('--artifact') || 'config/generated-rules.json';
const receiptsDir = get('--receipts') || 'receipts';
const out = get('--out') || 'feed/manifest.json';
const version = get('--version') || '1';
const generatedAtArg = get('--generated-at');

let artifact = { addEndpoints: [], addSelectors: {} };
try { artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')); } catch {}

const receipts = fs.existsSync(receiptsDir)
  ? fs.readdirSync(receiptsDir).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(receiptsDir, f), 'utf8')); } catch { return null; }
    }).filter(Boolean)
  : [];
const crypto = await import('node:crypto');
const artifactText = fs.readFileSync(artifactPath, 'utf8');
const artifactHash = 'sha256:' + crypto.createHash('sha256').update(artifactText).digest('hex');
// The published healHash must be the hash of the artifact actually shipped, and
// the receipt that vouches for it must record a passing gate. Falling back to
// any receipt made the chain tautological: the feed signed whatever receipt was
// newest, not the artifact it published.
const sorted = orderByReceiptTime(receipts).map((entry) => entry.item);
const latest = sorted.find((r) => r.artifactHash === artifactHash);
if (!latest) { console.error('no receipt matches artifact ' + artifactHash); process.exit(1); }
if (latest.gate?.pass !== true) { console.error('receipt gate not pass for ' + artifactHash); process.exit(1); }
if (!latest.provenance) { console.error('receipt missing provenance for ' + artifactHash); process.exit(1); }

const manifest = {
  version: Number(version),
  generatedAt: generatedAtArg || latest.at || new Date().toISOString(),
  entries: [{
    healHash: latest.artifactHash,
    rules: {
      addEndpoints: artifact.addEndpoints ?? [],
      ...(Array.isArray(artifact.addHosts) && artifact.addHosts.length > 0 ? { addHosts: artifact.addHosts } : {}),
      addSelectors: artifact.addSelectors ?? {},
      source: artifact.source ?? 'feed',
    },
    route: null,
  }],
  rollbackTo: null,
};
if (!manifest.entries[0].healHash || manifest.entries[0].healHash === 'unknown') { console.error('refuse unknown healHash'); process.exit(1); }
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ out, version: manifest.version, healHash: manifest.entries[0].healHash }));

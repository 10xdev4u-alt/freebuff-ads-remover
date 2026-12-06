#!/usr/bin/env node
// Assembles one combined heal+release commit from a healed working tree and a
// live-e2e receipt produced against the healed artifact.
//
// A heal PR that carries a new artifact but not a matching live receipt, release
// marker and live-proof page fails the ledger, so it can never merge. The four
// bindings are all statements about one artifact hash; writing them in the same
// commit is the only way a genuine delta can land. This module owns that write,
// and refuses to touch the tree unless the receipt proves the exact bytes that
// are about to ship.
//
// The corpus can also move: a new audited ad route changes the ad count the
// landing page and README claim. Those derived claim surfaces are refreshed as
// part of a cut, from the same corpus the ledger measures. A corpus-only move
// has nothing to publish and is refused rather than half-applied.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { applyVersionBump } from './bump-version.mjs';
import {
  evaluateReleaseCut,
  assertTagReady,
  bumpSemver,
  parseSemver,
  compareSemver,
} from './release-gate.mjs';
import { pickLiveReceipt } from './pick-live-receipt.mjs';
import {
  RECEIPT_MAX_AGE_MS,
  RECEIPT_MAX_FUTURE_MS,
  receiptAgeMs,
} from './lib/live-receipt.mjs';

const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function sha256(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

function readJson(file) {
  try { return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch { return { ok: false, value: null }; }
}

function readText(root, rel) {
  try { return fs.readFileSync(path.join(root, rel), 'utf8'); }
  catch { throw new Error(`${rel} is missing or unreadable`); }
}

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

/** Counts the ad routes the landing page and README claim to block. */
function corpusAdCount(root) {
  const text = readText(root, 'corpus/golden.jsonl');
  let count = 0;
  for (const line of text.trim().split('\n').filter(Boolean)) {
    let entry;
    try { entry = JSON.parse(line); } catch { throw new Error('corpus/golden.jsonl is not valid JSONL'); }
    if (entry.label === 'ad') count += 1;
  }
  return count;
}

/**
 * Reads the corpus-derived claims without writing. A surface that no longer
 * carries the claim aborts instead of being silently skipped; `npm run
 * release:check` would otherwise fail later with a less obvious message.
 */
function readClaimSurfaces(root) {
  const count = corpusAdCount(root);
  const claim = `${count}/${count}`;
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert(/# -> \d+\/\d+ ad routes blocked/.test(readme),
    'README.md is missing the "# -> N/N ad routes blocked" claim');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert(/<strong>\d+\/\d+<\/strong> ad routes blocked/.test(html),
    'index.html is missing the "<strong>N/N</strong> ad routes blocked" claim');
  assert(/✓ \d+\/\d+ ad routes blocked/.test(html),
    'index.html is missing the "✓ N/N ad routes blocked" claim');
  return { claim, readme, html };
}

/**
 * Rewrites the corpus-derived claims so they state the count the ledger will
 * measure.
 */
function syncCorpusClaims(root) {
  const { claim, readme, html } = readClaimSurfaces(root);
  const changed = [];

  const readmeNext = readme.replace(/# -> \d+\/\d+ ad routes blocked/g, `# -> ${claim} ad routes blocked`);
  if (readmeNext !== readme) {
    atomicWrite(path.join(root, 'README.md'), readmeNext);
    changed.push('README.md');
  }

  const htmlNext = html
    .replace(/<strong>\d+\/\d+<\/strong> ad routes blocked/g, `<strong>${claim}</strong> ad routes blocked`)
    .replace(/✓ \d+\/\d+ ad routes blocked/g, `✓ ${claim} ad routes blocked`);
  if (htmlNext !== html) {
    atomicWrite(path.join(root, 'index.html'), htmlNext);
    changed.push('index.html');
  }

  return changed;
}

/**
 * Proves a `none` run really is the recorded cut instead of returning before
 * the checks the cut path runs. `assertTagReady` is the stricter contract --
 * the one the tag workflow enforces -- so a tree that satisfies it also makes
 * the release gate converge (the marker pair equals the newest verified
 * receipt's pair).
 *
 * A corpus-only refresh is the one legitimate divergence: a newly audited route
 * that existing rules already cover moves `corpus/golden.jsonl` without moving
 * the artifact hash. This assembler cannot publish that delta -- the marker,
 * its receipt and the proof page all describe the recorded cut, and the
 * workflow skips publishing a `none` run -- so name it and leave the tree
 * untouched rather than rewording claims that will be discarded.
 */
function assertRecordedTreeConverges(root, now) {
  const { claim, readme, html } = readClaimSurfaces(root);
  // Every occurrence must state the measured count: a surface can carry the
  // claim twice (the landing page has a `data-l` copy and a visible copy), and
  // a first-match check would let the other one go stale.
  const surfaces = [
    ['README.md', [...readme.matchAll(/# -> (\d+)\/(\d+) ad routes blocked/g)]],
    ['index.html <strong>', [...html.matchAll(/<strong>(\d+)\/(\d+)<\/strong> ad routes blocked/g)]],
    ['index.html check', [...html.matchAll(/✓ (\d+)\/(\d+) ad routes blocked/g)]],
  ];
  for (const [surface, matches] of surfaces) {
    for (const match of matches) {
      const found = `${match[1]}/${match[2]}`;
      assert(found === claim,
        `corpus-only refresh or stale claim: ${surface} claims ${found} ad routes but corpus/golden.jsonl has ${claim}; this assembler cannot publish a version-free repair`);
    }
  }

  return assertTagReady(root, now).version;
}

/**
 * Plans and applies a heal release. Returns `status: 'none'` when the healed
 * (payloadVersion, artifactHash) pair is already recorded, so a repeated run
 * cannot mint a second version.
 */
export function healRelease(root, options = {}) {
  assert(options && typeof options === 'object', 'options are required');
  assert(typeof options.receipt === 'string' && options.receipt.length > 0, 'receipt is required');
  const now = Number.isFinite(options.now) ? options.now : Date.now();

  const receiptPath = path.isAbsolute(options.receipt)
    ? options.receipt
    : path.join(root, options.receipt);
  const receiptRead = readJson(receiptPath);
  assert(receiptRead.ok, `live receipt ${options.receipt} is missing or corrupt`);
  const receipt = receiptRead.value;

  // ---- the receipt must prove the bytes about to ship ----
  assert(receipt.provenance === 'live-e2e',
    `live receipt provenance ${JSON.stringify(receipt.provenance)} != "live-e2e"`);
  assert(receipt.pass === true, 'live receipt did not pass');
  assert(receipt.gate?.pass === true, 'live receipt gate not pass');
  assert(Number.isFinite(receipt.probes) && receipt.probes > 0, 'live receipt has no probes');
  assert(parseSemver(receipt.payloadVersion),
    `live receipt payloadVersion ${JSON.stringify(receipt.payloadVersion)} is not a semver triple`);

  const age = receiptAgeMs(receipt.at, now);
  assert(Number.isFinite(age), 'live receipt has a missing or invalid timestamp');
  assert(age <= RECEIPT_MAX_AGE_MS, 'live receipt is stale (>7d)');
  assert(age >= -RECEIPT_MAX_FUTURE_MS, 'live receipt is in the future');

  const artifactPath = path.join(root, 'config', 'generated-rules.json');
  let artifactBuffer;
  try { artifactBuffer = fs.readFileSync(artifactPath); }
  catch { throw new Error('config/generated-rules.json is missing'); }
  const artifactHash = sha256(artifactBuffer);
  assert(receipt.artifactHash === artifactHash,
    `live receipt artifactHash ${JSON.stringify(receipt.artifactHash)} does not match config/generated-rules.json`);

  const corpusBuffer = fs.readFileSync(path.join(root, 'corpus', 'golden.jsonl'));
  const corpusHash = sha256(corpusBuffer);
  assert(receipt.corpusHash === corpusHash,
    `live receipt corpusHash ${JSON.stringify(receipt.corpusHash)} does not match corpus/golden.jsonl`);

  const manifest = readJson(path.join(root, 'corpus', 'manifest.json'));
  assert(manifest.ok, 'corpus/manifest.json is missing or corrupt');
  assert(manifest.value.sha256 === corpusHash.slice('sha256:'.length), 'corpus manifest hash mismatch');

  // ---- what is already recorded ----
  const markerRead = readJson(path.join(root, 'release', 'last-cut.json'));
  assert(markerRead.ok, 'release/last-cut.json is missing or corrupt');
  const marker = markerRead.value;
  assert(parseSemver(marker.version), `release marker version ${JSON.stringify(marker.version)} is not semver`);
  assert(parseSemver(marker.payloadVersion),
    `release marker payloadVersion ${JSON.stringify(marker.payloadVersion)} is not a semver triple`);
  // The marker deliberately records the *previous* artifact; the pair check
  // below is what decides whether this healed state is already recorded.
  assert(typeof marker.artifactHash === 'string' && SHA256_RE.test(marker.artifactHash),
    'release marker artifactHash is not sha256:<64 hex>');

  if (marker.payloadVersion === receipt.payloadVersion && marker.artifactHash === artifactHash) {
    const version = assertRecordedTreeConverges(root, now);
    return {
      status: 'none',
      version,
      reason: `(${receipt.payloadVersion}, ${artifactHash}) pair already recorded in ${marker.version}`,
      files: [],
    };
  }

  const pkg = readJson(path.join(root, 'package.json'));
  assert(pkg.ok, 'package.json is missing or corrupt');
  assert(parseSemver(pkg.value.version),
    `package.json version ${JSON.stringify(pkg.value.version)} is not semver`);
  assert(marker.version === pkg.value.version,
    `release marker version ${marker.version} != package.json ${pkg.value.version}`);
  assert(
    compareSemver(parseSemver(receipt.payloadVersion), parseSemver(marker.payloadVersion)) >= 0,
    `live receipt payloadVersion ${receipt.payloadVersion} is older than the last cut ${marker.payloadVersion}`,
  );

  const bump = receipt.payloadVersion !== marker.payloadVersion ? 'minor' : 'patch';
  const version = bumpSemver(pkg.value.version, bump);
  assert(version, `cannot compute a ${bump} bump from ${pkg.value.version}`);
  assert(compareSemver(parseSemver(version), parseSemver(pkg.value.version)) > 0,
    `computed version ${version} is not greater than package.json ${pkg.value.version}`);

  const date = options.date || new Date(now).toISOString().slice(0, 10);
  assert(DATE_RE.test(date), `date ${JSON.stringify(date)} is not YYYY-MM-DD`);
  const notes = options.notes || `Heal release for Freebuff ${receipt.payloadVersion}: shipped the verified healed ruleset.`;

  // ---- our receipt must become the newest live proof ----
  // The marker has to name the newest live receipt. If a newer receipt somehow
  // already exists, the caller is assembling a stale run; fail closed instead
  // of writing a marker that the ledger will reject.
  const targetFile = `receipts/live-${receipt.payloadVersion}.json`;
  const targetName = path.basename(targetFile);
  const receiptsDir = path.join(root, 'receipts');
  if (fs.existsSync(receiptsDir)) {
    for (const file of fs.readdirSync(receiptsDir).filter((f) => f.startsWith('live-') && f.endsWith('.json'))) {
      if (file === targetName) continue;
      const other = readJson(path.join(receiptsDir, file));
      if (!other.ok) continue;
      // Parse both instants: a receipt carrying a UTC offset (`10:00+02:00` is
      // 08:00Z) does not order lexically against the new receipt's Z string, so
      // a string compare would refuse a legitimate cut.
      const otherAt = Date.parse(other.value?.at);
      if (!Number.isFinite(otherAt)) {
        throw new Error(`live receipt ${file} has a missing or invalid timestamp`);
      }
      if (otherAt >= Date.parse(receipt.at)) {
        throw new Error(`live receipt is not newer than ${file} (${other.value?.at})`);
      }
    }
  }

  // One receipt per payload: the fresh run replaces the old proof for the same
  // payload so the newest selection can never be ambiguous.
  const claimsChanged = syncCorpusClaims(root);

  fs.mkdirSync(receiptsDir, { recursive: true });
  atomicWrite(path.join(root, targetFile), `${JSON.stringify(receipt, null, 2)}\n`);

  const bumped = applyVersionBump(root, {
    version,
    payloadVersion: receipt.payloadVersion,
    artifactHash,
    receiptFile: targetFile,
    receiptAt: receipt.at,
    notes,
    date,
  });

  // Publish the same page CI would from the same receipts directory, so the
  // page in this commit cannot keep describing the previous artifact.
  const picked = pickLiveReceipt(root, { receipts: 'receipts', out: 'live-proof/index.html' });
  assert(picked.receipt.artifactHash === artifactHash,
    'newest live receipt does not bind the healed artifact');
  assert(picked.file === targetName, `newest live receipt ${picked.file} is not ${targetName}`);

  // ---- post-condition: the release gate must now converge to a no-op ----
  const gate = evaluateReleaseCut(root, now);
  assert(gate.status === 'none',
    `heal release did not converge: ${gate.status} ${gate.reason || gate.error || ''}`.trim());

  return {
    status: 'cut',
    version,
    bump,
    payloadVersion: receipt.payloadVersion,
    artifactHash,
    receiptFile: targetFile,
    receiptAt: receipt.at,
    files: [...new Set([...claimsChanged, ...bumped.files, targetFile, 'live-proof/index.html'])],
  };
}

function arg(name, fallback = '') {
  const flag = `--${name}`;
  const hit = process.argv.findIndex((value) => value === flag || value.startsWith(`${flag}=`));
  if (hit === -1) return fallback;
  const inline = process.argv[hit].slice(name.length + 3);
  return inline || process.argv[hit + 1] || fallback;
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (invoked === import.meta.url) {
  try {
    const result = healRelease(arg('root', process.cwd()), {
      receipt: arg('receipt'),
      date: arg('date', ''),
      notes: arg('notes', ''),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`heal-release failed: ${error.message}\n`);
    process.exit(1);
  }
}

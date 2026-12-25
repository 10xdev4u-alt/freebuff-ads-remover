#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { verifyManifest } from '../dist/feed.js';
import { hashRuleSet } from '../dist/rule-registry.js';
import { isFirstPartyHost } from '../dist/candidates.js';
import { hasProtectedCollision } from '../dist/protected-routes.js';
import { RECEIPT_MAX_AGE_MS, RECEIPT_MAX_FUTURE_MS } from './lib/live-receipt.mjs';

// The shared skew budget (lib/live-receipt.mjs) is the same one release-gate
// and the ledger use, so a runner clock a few minutes ahead does not fail a
// genuinely fresh manifest.

const args = process.argv.slice(2);
function get(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; }
const source = get('--manifest') || get('--url') || get('--file');
const configDir = get('--config-dir');
const publicKey = get('--public-key') || process.env.FEED_PUBLIC_KEY;
const killSwitch = process.env.FREEBUFF_FEED_KILL_SWITCH === 'true';
const previousPublicKey = process.env.FEED_PREVIOUS_PUBLIC_KEY || '';
if (!source || !configDir || !publicKey) {
  console.error('usage: feed-sync.mjs --manifest <file|url> --config-dir <dir> [--public-key <pem>]');
  process.exit(2);
}
// The kill switch freezes the feed before any manifest is read or any config
// file is touched — including the rollback branch below, which used to run
// first and silently overwrote rules during an incident.
if (killSwitch) { console.log(JSON.stringify({ status: 'kill-switch' })); process.exit(0); }
const dir = configDir;
fs.mkdirSync(dir, { recursive: true });
const statePath = path.join(dir, 'feed-state.json');

// Write through a sibling temp file and rename: a crash or ENOSPC mid-write
// must leave the previous rules intact rather than a truncated JSON file.
function atomicWrite(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function atomicCopy(from, to) {
  const tmp = `${to}.tmp`;
  fs.copyFileSync(from, tmp);
  fs.renameSync(tmp, to);
}

function readDelta(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

// Compare only the rules a feed can change, not version/source metadata: an
// identical republish must not rotate the last-good snapshot.
function feedRulesEqual(a, b) {
  const norm = (delta) => {
    const uniq = (list) => [...new Set(Array.isArray(list) ? list : [])].sort();
    const selectors = {};
    const raw = delta && delta.addSelectors && typeof delta.addSelectors === 'object' ? delta.addSelectors : {};
    for (const key of Object.keys(raw).sort()) selectors[key] = uniq(raw[key]);
    return JSON.stringify({ endpoints: uniq(delta && delta.addEndpoints), hosts: uniq(delta && delta.addHosts), selectors });
  };
  return norm(a) === norm(b);
}

// A promotion snapshots the whole effective registry (saved + shipped +
// generated + feed) into rules.json, so a feed rule also lives there after one
// promotion. Rewriting feed-rules.json alone can never retire it: drop the
// outgoing feed's rules from the snapshot too. The next boot re-applies
// whatever the new feed keeps, so only the rules the feed gave up are lost.
function forgetFeedRules(delta) {
  if (!delta) return;
  const drop = new Set(Array.isArray(delta.addEndpoints) ? delta.addEndpoints : []);
  const dropHosts = new Set(Array.isArray(delta.addHosts) ? delta.addHosts : []);
  const dropSelectors = delta.addSelectors && typeof delta.addSelectors === 'object' ? delta.addSelectors : {};
  for (const name of ['rules.json', 'rules.prev.json']) {
    const file = path.join(dir, name);
    const set = readDelta(file);
    if (!set || !Array.isArray(set.endpoints)) continue;
    const endpoints = set.endpoints.filter((endpoint) => !drop.has(endpoint));
    const hosts = Array.isArray(set.hosts) ? set.hosts.filter((host) => !dropHosts.has(host)) : [];
    const selectors = { ...(set.selectors ?? {}) };
    let changed = endpoints.length !== set.endpoints.length
      || hosts.length !== (Array.isArray(set.hosts) ? set.hosts.length : 0);
    for (const [key, values] of Object.entries(dropSelectors)) {
      const gone = new Set(Array.isArray(values) ? values : []);
      const before = Array.isArray(selectors[key]) ? selectors[key] : [];
      const kept = before.filter((value) => !gone.has(value));
      if (kept.length !== before.length) changed = true;
      selectors[key] = kept;
    }
    if (!changed) continue;
    set.endpoints = endpoints;
    set.hosts = hosts;
    set.selectors = selectors;
    set.hash = hashRuleSet(set);
    atomicWrite(file, JSON.stringify(set, null, 2));
  }
}

let state = {};
try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}

async function loadManifest() {
  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
    return res.json();
  }
  return JSON.parse(fs.readFileSync(source, 'utf8'));
}

const manifest = await loadManifest();
if (!verifyManifest(manifest, publicKey, previousPublicKey)) {
  console.error('feed manifest signature invalid');
  process.exit(1);
}
const version = Number(manifest.version ?? 0);
// The ledger gate enforces a 7-day freshness policy; apply it here too so a
// stale signed manifest cannot replace current rules on a fresh config.
// A future `generatedAt` is not "fresh forever": without the negative-age
// check a manifest stamped ahead would be applied by every client indefinitely.
const generatedAt = Date.parse(manifest.generatedAt ?? '');
const age = Date.now() - generatedAt;
if (!Number.isFinite(age) || age > RECEIPT_MAX_AGE_MS) {
  console.error('feed manifest stale or invalid generatedAt');
  process.exit(1);
}
if (age < -RECEIPT_MAX_FUTURE_MS) {
  console.error('feed manifest future-dated generatedAt');
  process.exit(1);
}
if (state.version && version <= state.version) {
  console.log(JSON.stringify({ status: 'up-to-date', version }));
  process.exit(0);
}
const feedRulesPath = path.join(dir, 'feed-rules.json');
if (manifest.rollbackTo) {
  const lastGood = path.join(dir, 'feed-rules.last-good.json');
  // Retire the outgoing feed from the promotion snapshot before restoring the
  // last-good delta; otherwise the killed rules survive in rules.json.
  forgetFeedRules(readDelta(feedRulesPath));
  if (fs.existsSync(lastGood)) {
    atomicCopy(lastGood, path.join(dir, 'feed-rules.json'));
  } else {
    try { fs.unlinkSync(path.join(dir, 'feed-rules.json')); } catch {}
  }
  atomicWrite(statePath, JSON.stringify({ version, rolledBack: true, at: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ status: 'rolled-back', to: manifest.rollbackTo }));
  process.exit(0);
}
const entries = Array.isArray(manifest.entries) ? manifest.entries : [];
// feed.maxRules is the only documented bound on how many rules a remote
// manifest may inject, so enforce it where the rules materialize. One budget
// covers endpoint, host and selector-string rules, in that order; a bad value
// falls back to the schema default instead of disabling the cap.
const maxRulesArg = Number(process.env.FREEBUFF_FEED_MAX_RULES ?? 25);
const maxRules = Number.isInteger(maxRulesArg) && maxRulesArg > 0 ? maxRulesArg : 25;
const allEndpoints = [...new Set(entries.flatMap((e) => e.rules?.addEndpoints ?? []))];
const allHosts = [...new Set(entries.flatMap((e) => e.rules?.addHosts ?? []))];
const allSelectors = Object.assign({}, ...entries.map((e) => e.rules?.addSelectors ?? {}));
let budget = maxRules;
const addEndpoints = allEndpoints.slice(0, budget);
budget -= addEndpoints.length;
const addHosts = allHosts.slice(0, budget);
budget -= addHosts.length;
const addSelectors = {};
for (const [selector, values] of Object.entries(allSelectors)) {
  if (budget <= 0) break;
  const kept = values.slice(0, budget);
  if (kept.length > 0) addSelectors[selector] = kept;
  budget -= kept.length;
}
const selectorCount = Object.values(allSelectors).reduce((n, values) => n + values.length, 0);
const keptCount = addEndpoints.length + addHosts.length
  + Object.values(addSelectors).reduce((n, values) => n + values.length, 0);
const truncated = allEndpoints.length + allHosts.length + selectorCount - keptCount;
const merged = {
  addEndpoints,
  ...(allHosts.length > 0 ? { addHosts } : {}),
  addSelectors,
  source: `feed:${entries.map((e) => e.healHash).join(',')}`,
  healHash: entries.map((e) => e.healHash).join(','),
};
// A valid signature proves who signed the manifest, not that the rules are
// safe to install. Mirror the publisher's delta gate so a compromised signer
// cannot make clients block Freebuff's own control routes or hosts.
if (hasProtectedCollision(addEndpoints)) {
  console.error('feed manifest protected-route-collision');
  process.exit(1);
}
const hostCollision = addHosts.some((h) => {
  const bare = h.trim().toLowerCase();
  return isFirstPartyHost(bare) || bare.includes('/') || bare.includes('?');
});
if (hostCollision) {
  console.error('feed manifest protected-host-collision');
  process.exit(1);
}
// The daily publisher re-emits identical rules under a fresh run number, so
// "applied" does not imply "changed". Rotating last-good on a no-op apply
// snapshots the current rules onto themselves; the next rollback then restores
// the bad feed it was meant to remove while reporting success.
const previous = readDelta(feedRulesPath);
const changed = !previous || !feedRulesEqual(previous, merged);
if (previous && changed) atomicCopy(feedRulesPath, path.join(dir, 'feed-rules.last-good.json'));
if (changed) {
  // A corrective feed can drop a rule too: forget the outgoing set before the
  // new delta replaces it.
  forgetFeedRules(previous);
}
atomicWrite(feedRulesPath, JSON.stringify(merged, null, 2));
atomicWrite(statePath, JSON.stringify({ version, at: new Date().toISOString() }, null, 2));
atomicWrite(path.join(dir, 'delivery-receipt.json'), JSON.stringify({ healHash: merged.healHash, version, appliedAt: new Date().toISOString() }, null, 2));
console.log(JSON.stringify({
  status: 'applied', version, entries: entries.length, ...(truncated > 0 ? { truncated } : {}),
}));

#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withStableSource, sameRules, baselineChanged, sameHealReceipt } from './lib/artifact-identity.mjs';

const args = process.argv.slice(2);
function get(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i+1] : null; }
const resources = get('--resources');
const out = get('--out');
const receiptPath = get('--receipt');
const markdownPath = get('--markdown');
const dryRun = args.includes('--dry-run');
const jsonMode = args.includes('--json');
const genRulesExisting = get('--existing') || (out && fs.existsSync(out) ? out : null);
const maxPromoted = parseInt(get('--max-promoted-rules') || '25', 10);
const controlRoutes = (get('--control-routes') || '/healthz,/api/account/usage').split(',').map((x) => x.trim()).filter(Boolean);
const payloadVersionOverride = get('--payload-version');
const candidatesPath = get('--candidates');
const provenance = get('--provenance') || (process.env.GITHUB_ACTIONS === 'true' ? 'machine' : 'manual');

if (!resources || !out) {
  console.error('usage: self-heal.mjs --resources <dir> --out <artifact> [--receipt <path>] [--existing <artifact>] [--dry-run] [--json]');
  process.exit(2);
}

// Candidates are an explicit input, not an optional extra: a path that was
// passed but cannot be read means the inbound loop is broken, and silently
// healing without it would hide that.
let candidates = null;
if (candidatesPath) {
  if (!fs.existsSync(candidatesPath)) {
    console.error('candidates file missing:', candidatesPath);
    process.exit(1);
  }
  try {
    candidates = JSON.parse(fs.readFileSync(candidatesPath, 'utf8'));
  } catch (e) {
    console.error('candidates file unreadable:', candidatesPath, e.message);
    process.exit(1);
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The corpus this run refreshes is the differential gate's baseline. Production
// heals the repo corpus; a test that heals a fixture passes its own temp dir so
// parallel test files cannot restore each other's mutations into the shared
// corpus.
const corpusDirArg = get('--corpus-dir');
const corpusDir = corpusDirArg ? path.resolve(corpusDirArg) : path.join(repoRoot, 'corpus');

// 1. Run the audit (shared heuristics).
let auditJson;
try {
  const cmd = ['scripts/audit-endpoints.mjs', resources, '--json'];
  if (genRulesExisting) cmd.push(`--generated-rules=${genRulesExisting}`);
  const raw = execFileSync(process.execPath, cmd, { cwd: repoRoot, encoding: 'utf8', stdio: ['pipe','pipe','pipe'] });
  auditJson = JSON.parse(raw);
} catch (e) {
  // audit exits 1 when gaps exist; parse stdout from error
  const raw = (e.stdout || '').toString();
  try { auditJson = JSON.parse(raw); } catch { console.error('audit failed:', e.message); process.exit(1); }
}

// Refresh corpus from the payload before healing (differential gate).
const corpusGolden = path.join(corpusDir, 'golden.jsonl');
const repoGolden = path.join(repoRoot, 'corpus', 'golden.jsonl');
const payloadVersion = payloadVersionOverride || auditJson.freebuffVersion || null;
if (payloadVersion) {
  try {
    fs.mkdirSync(corpusDir, { recursive: true });
    // Read the baseline from the corpus this run refreshes so a second heal into
    // the same directory keeps entries the first one added; a brand-new dir is
    // seeded from the repo corpus, which is the production baseline.
    const baseline = fs.existsSync(corpusGolden) ? corpusGolden : repoGolden;
    const updateArgs = [
      'scripts/update-corpus.mjs',
      '--resources', resources,
      '--version', String(payloadVersion),
      '--out', corpusGolden,
      '--manifest', path.join(corpusDir, 'manifest.json'),
    ];
    if (fs.existsSync(baseline)) updateArgs.push('--baseline', baseline);
    execFileSync(process.execPath, updateArgs, { cwd: repoRoot, stdio: 'pipe' });
  } catch (e) {
    console.error('corpus refresh failed:', e.message);
    process.exit(1);
  }
}

// A heal reads the corpus it refreshed. A versionless run has no payload to
// refresh from, so a custom dir with no baseline is seeded from the repo corpus
// (the production baseline) before the receipt hash reads it. If there is no
// baseline anywhere, fail closed with the missing path instead of crashing.
if (!fs.existsSync(corpusGolden)) {
  if (!payloadVersion && fs.existsSync(repoGolden)) {
    fs.mkdirSync(corpusDir, { recursive: true });
    fs.copyFileSync(repoGolden, corpusGolden);
    const repoManifest = path.join(repoRoot, 'corpus', 'manifest.json');
    if (fs.existsSync(repoManifest)) fs.copyFileSync(repoManifest, path.join(corpusDir, 'manifest.json'));
  } else {
    console.error('corpus baseline missing:', corpusGolden, '(pass --payload-version or seed the directory with a golden.jsonl)');
    process.exit(1);
  }
}

// Host candidates are origins (`https://ads.example.com/`) discovered by the
// audit. They are healed as host rules, not endpoints: an endpoint rule for an
// origin only prefix-matches that one URL and would leave the rest of the host
// unblocked. Filter every URL on a candidate host out of the endpoint gaps so
// the host rule subsumes them.
const hostCandidates = (auditJson.routes?.hostCandidates ?? [])
  .map((r) => (typeof r === 'string' ? r : r.route))
  .filter(Boolean);
const hostGaps = [...new Set(hostCandidates.map((origin) => {
  try { return new URL(origin).hostname.toLowerCase().replace(/\.$/, ''); } catch { return origin.toLowerCase().replace(/\.$/, ''); }
}))].filter(Boolean);
const hostPrefix = (route) => hostCandidates.some((origin) => route === origin || route.startsWith(origin));
const missing = (auditJson.routes?.missing ?? [])
  .map((r) => (typeof r === 'string' ? r : r.route))
  .filter((r) => Boolean(r) && !hostPrefix(r));
if (candidates) {
  for (const cand of (candidates.candidates ?? [])) { if (cand.route && !missing.includes(cand.route)) missing.push(cand.route); }
}

// 2. Load existing artifact for cumulative merge.
let existing = null;
if (genRulesExisting && fs.existsSync(genRulesExisting)) {
  try {
    existing = JSON.parse(fs.readFileSync(genRulesExisting, 'utf8'));
  } catch (e) {
    console.error('existing artifact unreadable:', genRulesExisting, e.message);
    process.exit(1);
  }
}

// 3. Synthesize + gate via autopilot (load existing into registry first).
const { runAutopilot } = await import(pathToFileURL(path.join(repoRoot, 'dist', 'autopilot.js')).href);
const configDir = path.join(repoRoot, '.heal-tmp');
// A killed or failed previous run can leave seeded rules behind. Clear them
// before use, and register cleanup so every exit path removes the temp dir.
try { fs.rmSync(configDir, { recursive: true, force: true }); } catch {}
fs.mkdirSync(configDir, { recursive: true });
process.on('exit', () => {
  try { fs.rmSync(configDir, { recursive: true, force: true }); } catch {}
});
// seed registry with existing artifact
if (existing) {
  const { RuleRegistry } = await import(pathToFileURL(path.join(repoRoot, 'dist', 'rule-registry.js')).href);
  const r = new RuleRegistry();
  r.apply(existing);
  fs.writeFileSync(path.join(configDir, 'rules.json'), JSON.stringify(r.current(), null, 2));
}

const result = runAutopilot({ routes: { missing, hosts: hostGaps } }, corpusDir, true, configDir);

// 4. Build cumulative delta.
const newDelta = result.delta || { addEndpoints: [], addSelectors: {}, source: 'ci-healed' };
const mergedHosts = [...new Set([...(existing?.addHosts ?? []), ...(newDelta.addHosts ?? [])])];
const merged = {
  addEndpoints: [...new Set([...(existing?.addEndpoints ?? []), ...(newDelta.addEndpoints ?? [])])],
  ...(mergedHosts.length > 0 ? { addHosts: mergedHosts } : {}),
  addSelectors: { ...(existing?.addSelectors ?? {}), ...(newDelta.addSelectors ?? {}) },
  source: `ci-healed:${auditJson.freebuffVersion ?? 'unknown'}`,
};

// 4b. control-route rejection.
for (const r of merged.addEndpoints) {
  if (controlRoutes.includes(r)) { console.error('control route in delta:', r); process.exit(1); }
  const segs = r.toLowerCase().split('/').map((seg) => seg.split('?')[0]).filter(Boolean);
  if (segs.some((seg) => ['admission','threads','thread','reload','profile','survey-events'].includes(seg))) { console.error('protected segment in delta:', r); process.exit(1); }
}
// 4c. host rules must never target Freebuff itself.
try {
  const { isFirstPartyHost } = await import(pathToFileURL(path.join(repoRoot, 'dist', 'candidates.js')).href);
  for (const h of mergedHosts) {
    if (isFirstPartyHost(h)) { console.error('first-party host in delta:', h); process.exit(1); }
  }
} catch { /* candidates module unavailable: delta-gate still guards this */ }
// 5. maxPromotedRules guard.
if (merged.addEndpoints.length > maxPromoted) {
  console.error(`maxPromotedRules exceeded: ${merged.addEndpoints.length} > ${maxPromoted}`);
  process.exit(1);
}

// 6. Write artifact + receipt only on pass.
const gate = result.gate;
const pass = gate.pass && (gate.recall ?? 1) >= 0.99 && (gate.precision ?? 1) === 1;

const corpusHash = 'sha256:' + createHash('sha256').update(fs.readFileSync(path.join(corpusDir, 'golden.jsonl'))).digest('hex');
// A zero-delta heal must leave the shipped artifact byte-identical: its hash is
// pinned by the live receipt, the release marker and the live-proof page.
const rulesChanged = !sameRules(existing, merged);
const artifact = withStableSource(existing, merged);
const artifactText = JSON.stringify(artifact, null, 2);
const artifactBytes = rulesChanged || !genRulesExisting || !fs.existsSync(out)
  ? Buffer.from(artifactText)
  : fs.readFileSync(out);
const artifactHash = 'sha256:' + createHash('sha256').update(artifactBytes).digest('hex');

const receipt = {
  version: JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version,
  payloadVersion: payloadVersionOverride || auditJson.freebuffVersion || null,
  corpusHash,
  artifactHash,
  addedEndpoints: newDelta.addEndpoints ?? [],
  addedHosts: newDelta.addHosts ?? [],
  addedSelectors: newDelta.addSelectors ?? {},
  gate: { pass, recall: gate.recall, precision: gate.precision, missed: gate.missed ?? [], fps: gate.fps ?? [] },
  domGaps: auditJson.dom?.gaps ?? [],
  provenance,
  at: new Date().toISOString(),
};

if (jsonMode) console.log(JSON.stringify({ pass, ...receipt }, null, 2));

if (!pass) {
  console.error('self-heal gate failed:', JSON.stringify(receipt.gate));
  if (receiptPath) { fs.mkdirSync(path.dirname(receiptPath), { recursive: true }); fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2)); }
  process.exit(1);
}

const markdown = `# Heal receipt

- **version:** ${receipt.version}
- **payloadVersion:** ${receipt.payloadVersion}
- **corpusHash:** ${receipt.corpusHash}
- **artifactHash:** ${receipt.artifactHash}
- **gate:** pass=${receipt.gate.pass} recall=${receipt.gate.recall} precision=${receipt.gate.precision} missed=${receipt.gate.missed.length} fps=${receipt.gate.fps.length}
- **addedEndpoints:** ${receipt.addedEndpoints.join(', ') || '(none)'}
- **addedHosts:** ${receipt.addedHosts.join(', ') || '(none)'}
- **addedSelectors:** ${Object.keys(receipt.addedSelectors).length}
- **domGaps:** ${receipt.domGaps.join(', ') || '(none)'}
- **at:** ${receipt.at}
`;
if (!dryRun) {
  let wroteBaseline = false;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // `--existing` can name a seed that already matches the merged rules while
  // `--out` is absent; the hash must describe bytes that are actually on disk.
  if (rulesChanged || !fs.existsSync(out)) fs.writeFileSync(out, artifactText);
  // update payload-drift baseline, but keep `generatedAt` stable when the
  // routes and classifications did not change: timestamp churn alone must not
  // open a heal PR.
  try {
    const baselinePath = path.join(path.dirname(out), 'endpoint-baseline.json');
    let existingBaseline = null;
    try {
      existingBaseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    } catch { /* first run or unreadable: treat as changed */ }
    const classifications = auditJson.routes?.classifications ?? {};
    const baseline = {
      version: 1,
      generatedAt: new Date().toISOString(),
      payloadVersion: receipt.payloadVersion,
      routes: Object.keys(classifications),
      classifications,
    };
    if (baselineChanged(existingBaseline, baseline)) {
      fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
      wroteBaseline = true;
    }
  } catch { /* fail open */ }
  // A receipt write can fail after the artifact landed; a rerun with the same
  // inputs then has nothing changed and would skip the repair. Bind the receipt
  // to the verified state instead of to this run's delta. Artifact identity
  // alone is not enough: a corpus refresh can leave the artifact unchanged
  // while the receipt's corpusHash goes stale.
  let receiptBound = false;
  if (receiptPath) {
    try {
      receiptBound = sameHealReceipt(JSON.parse(fs.readFileSync(receiptPath, 'utf8')), receipt);
    } catch { /* missing or unreadable receipt: rewrite it */ }
  }
  if (receiptPath && (rulesChanged || wroteBaseline || !receiptBound)) {
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2));
  }
  if (markdownPath) {
    fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
    fs.writeFileSync(markdownPath, markdown);
  }
}
// always write markdown if requested (even dry-run) for CI body
if (dryRun && markdownPath) {
  fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
  fs.writeFileSync(markdownPath, markdown);
}


process.exit(0);

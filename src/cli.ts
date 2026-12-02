/* v8 ignore file */
/**
 * farbuff CLI — thin wrapper over library functions.
 * No reimplemented logic: every command delegates to src/*.
 */
import { loadConfig, getConfigDir, getConfigPath, resolveConfigValues } from './config.js';
import { AdInterceptor } from './interceptor.js';
import { Logger } from './logger.js';
import { replay } from './replay.js';
import { readCaptureLines } from './shadow-capture.js';
import { discover } from './discovery.js';
import { runGate } from './gate.js';
import { loadCorpus, verifyCorpus } from './corpus.js';
import { BlockLog } from './block-log.js';
import { readOutcomeLogLines } from './outcome-log.js';
import { submitMisses } from './miss-report.js';
import { submitOutcomes } from './outcome-report.js';
import { synthesizeDelta } from './rule-synthesis.js';
import { buildTrustReport } from './trust-report.js';
import { loadEffectiveRegistry } from './rule-registry.js';
import { runAutopilot } from './autopilot.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Flags that mean "on" when present and "off" when given an explicit falsey
// value. Other flags keep their raw string, so `--url=x` and `--url x` behave
// exactly as before.
const BOOLEAN_FLAGS = new Set(['dry-run']);

function flagValue(key: string, raw: string): string | boolean {
  if (!BOOLEAN_FLAGS.has(key)) return raw;
  const value = raw.trim().toLowerCase();
  return !(value === 'false' || value === '0' || value === 'no' || value === 'off' || value === '');
}

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | boolean>; positional: string[] } {
  const cmd = argv[0] || 'help';
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a.startsWith('--')) {
      // Support the common --flag=value form; the next-token form stays as-is.
      const eq = a.indexOf('=');
      if (eq !== -1) {
        const key = a.slice(2, eq);
        flags[key] = flagValue(key, a.slice(eq + 1));
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { flags[key] = flagValue(key, next); i++; }
      else flags[key] = true;
    } else {
      positional.push(a);
    }
  }
  return { cmd, flags, positional };
}

function cmdInspect(): number {
  const config = loadConfig();
  const logger = new Logger('error', false);
  const interceptor = new AdInterceptor(config, logger);
  console.log('Config dir:', getConfigDir());
  console.log('Enabled:', config.enabled);
  console.log('Preset:', config.preset);
  console.log('Block tracking:', config.blockTracking);
  console.log('DOM removal:', config.domRemoval);
  console.log('Shadow capture:', config.shadow.enabled, config.shadow.dryRun ? '(dry-run)' : '');
  console.log('Patterns:', (interceptor as unknown as { patterns?: unknown[] }).patterns?.length ?? 'n/a');
  console.log('Surfaces:', Object.entries(config.surfaces).filter(([, v]) => v).map(([k]) => k).join(', '));
  return 0;
}

function cmdStatus(): number {
  const dir = getConfigDir();
  console.log('Config dir:', dir);
  const shieldPath = path.join(dir, 'shield-state.json');
  if (fs.existsSync(shieldPath)) {
    try { console.log('Shield state:', JSON.stringify(JSON.parse(fs.readFileSync(shieldPath, 'utf8')))); } catch { console.log('Shield state: unreadable'); }
  } else console.log('Shield state: none');
  for (const f of ['miss-log.jsonl', 'outcomes.jsonl', 'feed-state.json', 'feed-rules.json']) {
    const pth = path.join(dir, f);
    if (fs.existsSync(pth)) {
      const st = fs.statSync(pth);
      console.log(f + ':', st.size, 'bytes');
    } else {
      console.log(f + ': absent');
    }
  }
  return 0;
}

function cmdUpdate(): number {
  // cli.js is compiled into dist/, so the package root is one level up.
  // Resolving against cwd made `farbuff update` fail from any other directory.
  const script = path.join(__dirname, '..', 'scripts', 'update.mjs');
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
  // A signal-killed child has status null; defaulting that to 0 would report a
  // failed/half-applied update as success.
  return r.status ?? 1;
}

function cmdDoctor(): number {
  const dir = getConfigDir();
  console.log('Config dir:', dir);
  console.log('Config exists:', fs.existsSync(path.join(dir, 'config.json')));
  console.log('Node:', process.version);
  console.log('Platform:', process.platform, process.arch);
  // cli.js is compiled into dist/, so resolve from the package root, not cwd.
  const distIndex = path.join(__dirname, '..', 'dist', 'bootstrap.js');
  console.log('dist/bootstrap.js exists:', fs.existsSync(distIndex));
  return 0;
}

function cmdCaptureStatus(): number {
  const config = loadConfig();
  const dir = config.shadow.captureDir || path.join(getConfigDir(), 'captures');
  console.log('Capture dir:', dir);
  if (!fs.existsSync(dir)) { console.log('No captures yet.'); return 0; }
  for (const f of fs.readdirSync(dir)) {
    const st = fs.statSync(path.join(dir, f));
    console.log(`  ${f}: ${String(st.size)} bytes`);
  }
  return 0;
}

function cmdReplay(flags: Record<string, string | boolean>): number {
  const capturePath = flags['capture'] as string;
  /* v8 ignore next 3 */
  if (!capturePath || !fs.existsSync(capturePath)) {
    console.error('Usage: farbuff replay --capture <file>');
    return 2;
  }
  const lines = readCaptureLines(capturePath);
  const entries = lines.map((l) => JSON.parse(l) as unknown);
  const config = loadConfig();
  const logger = new Logger('error', false);
  // The capture was written by production, which matches against the saved,
  // user and feed deltas — not the static baseline. Replaying against baseline
  // only reported the healer's own blocks as missed ads and failed the gate.
  const interceptor = new AdInterceptor(
    config, logger, undefined, undefined, loadEffectiveRegistry(getConfigDir()),
  );
  // Captured endpoints come in three shapes: a '/'-prefixed path rule, a bare
  // hostname (host rules), and an absolute URL (origin-scoped rules such as
  // blockUpdates). Only the last two may contribute an origin; treating an
  // absolute URL as a hostname built `https://https://…` and reported a block
  // the interceptor really makes as a missed ad.
  const originFor = (endpoint?: string): string => {
    if (!endpoint || endpoint.startsWith('/')) return 'https://x';
    if (!endpoint.includes('://')) return `https://${endpoint}`;
    try { return new URL(endpoint).origin; } catch { return 'https://x'; }
  };
  const matcher = {
    isBlocked: (p: string, endpoint?: string) =>
      interceptor.intercept(`${originFor(endpoint)}${p}`).blocked,
    endpoints: ((interceptor as unknown as { patterns?: unknown[] }).patterns?.length) ?? 0,
  };
  const report = replay(entries as never, matcher, { recallFloor: config.shadow.recallFloor, precisionFloor: config.shadow.precisionFloor });
  console.log(JSON.stringify(report, null, 2));
  return report.pass ? 0 : 1;
}

function cmdDiscover(flags: Record<string, string | boolean>): number {
  const capturePath = flags['capture'] as string;
  /* v8 ignore next 3 */
  if (!capturePath || !fs.existsSync(capturePath)) {
    console.error('Usage: farbuff discover --capture <file>');
    return 2;
  }
  const lines = readCaptureLines(capturePath);
  const entries = lines.map((l) => JSON.parse(l) as unknown);
  const minCount = Number(flags['min-count'] ?? 3);
  const cands = discover(entries as never, minCount);
  console.log(JSON.stringify(cands, null, 2));
  return 0;
}

function cmdExportOutcomes(flags: Record<string, string | boolean>): number {
  const dir = getConfigDir();
  const out = (flags['out'] as string) || path.join(process.cwd(), 'outcomes.json');
  // Use the same reader the relay drains with: it merges a legacy rotated
  // segment and skips a crash-truncated tail instead of throwing.
  const logPath = path.join(dir, 'outcomes.jsonl');
  const rows: unknown[] = readOutcomeLogLines(logPath).map((l) => JSON.parse(l) as unknown);
  fs.writeFileSync(out, JSON.stringify(rows, null, 2));
  console.log('exported', rows.length, 'outcomes to', out);
  return 0;
}

function cmdFeedSync(flags: Record<string, string | boolean>): number {
  const url = (flags['url'] as string) || '';
  if (!url) { console.error('Usage: farbuff feed-sync --url <manifest-url>'); return 2; }
  const dir = (flags['dir'] as string) || getConfigDir();
  // `dir` is where feed-sync writes state, so it is also the config that
  // supplies the trust root and caps. loadConfig() only knows the ambient
  // profile, and feed.publicKey was never forwarded at all.
  let feedConfig = loadConfig().feed;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as Parameters<typeof resolveConfigValues>[0];
    feedConfig = resolveConfigValues(raw).feed;
  } catch { /* no config in --dir: fall back to the ambient profile */ }
  const key = (flags['key'] as string) || process.env.FEED_PUBLIC_KEY || feedConfig.publicKey;
  const killSwitch = feedConfig.killSwitch;
  const script = path.join(__dirname, '..', 'scripts', 'feed-sync.mjs');
  const r = spawnSync(process.execPath, [script, '--manifest', url, '--config-dir', dir], {
    env: {
      ...process.env,
      FEED_PUBLIC_KEY: key,
      // The launcher already does this; the CLI must accept rollover-signed
      // manifests too instead of reporting "signature invalid".
      FEED_PREVIOUS_PUBLIC_KEY: feedConfig.previousPublicKey || '',
      FREEBUFF_FEED_KILL_SWITCH: killSwitch ? 'true' : 'false',
      // The only bound on how many rules a manifest may inject; the applier
      // enforces it, so it must receive the user's configured value.
      FREEBUFF_FEED_MAX_RULES: String(feedConfig.maxRules),
    },
    encoding: 'utf8',
    stdio: 'inherit',
  });
  // A signal-killed or spawn-failed child has status null; that is not success.
  return r.status ?? 1;
}

// A relay batch size must be a positive integer. `Number('abc')` is NaN and
// `lines.slice(-0)` is `slice(0)`, so a bad flag used to upload the whole log
// instead of failing shut; fall back to the configured cap in that case.
function relayBatch(flags: Record<string, string | boolean>, fallback: number): number {
  const raw = flags['max-batch'];
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function cmdSubmitOutcomes(flags: Record<string, string | boolean>): number {
  const url = flags['url'] as string;
  if (!url) { console.error('Usage: farbuff submit-outcomes --url <endpoint>'); return 2; }
  const maxBatch = relayBatch(flags, loadConfig().outbound.maxBatch);
  submitOutcomes(url, maxBatch).then((r) => {
    console.log(JSON.stringify(r));
    // A rejected batch is not a success: let the launcher's fail-open warning
    // fire instead of reporting a zero exit for a 4xx/5xx response.
    if (r.status >= 400) process.exitCode = 1;
  }).catch((e: unknown) => { console.error(e); process.exit(1); });
  return 0;
}

function cmdSubmitMisses(flags: Record<string, string | boolean>): number {
  const url = flags['url'] as string;
  if (!url) { console.error('Usage: farbuff submit-misses --url <endpoint>'); return 2; }
  const maxBatch = relayBatch(flags, loadConfig().inbound.maxBatch);
  submitMisses(url, maxBatch).then((r) => {
    console.log(JSON.stringify(r));
    // A rejected batch is not a success: let the launcher's fail-open warning
    // fire instead of reporting a zero exit for a 4xx/5xx response.
    if (r.status >= 400) process.exitCode = 1;
  }).catch((e: unknown) => { console.error(e); process.exit(1); });
  return 0;
}

function dotted(source: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((acc, part) => {
    if (!acc || typeof acc !== 'object') return undefined;
    return (acc as Record<string, unknown>)[part];
  }, source);
}

function cmdConfigGet(flags: Record<string, string | boolean>, positional: string[]): number {
  const key = positional[0] ?? '';
  const explicit = flags['dir'];
  let value: unknown;
  if (typeof explicit === 'string' && explicit) {
    // The launcher passes the config *file* path here; older callers pass a
    // directory. An explicit source is authoritative: never fall back to the
    // ambient config when it is missing, or the launcher silently reads the
    // wrong profile.
    try {
      const isFile = fs.existsSync(explicit) && fs.statSync(explicit).isFile();
      const file = isFile ? explicit : path.join(explicit, 'config.json');
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      // The launcher asks for keys that have schema defaults (e.g.
      // feed.enabled). Apply them to the explicit file rather than printing
      // "undefined" for a stock config that omits the section.
      value = dotted(resolveConfigValues(raw), key);
    } catch {
      value = undefined;
    }
  } else {
    value = dotted(loadConfig(), key);
  }
  console.log(typeof value === 'string' ? value : JSON.stringify(value));
  return 0;
}

const CONFIG_EXPORT_USAGE = 'Usage: farbuff config-export --out FILE [--profile ID]';

/**
 * True when two paths name the same file. A backup destination can be a
 * symlink or a hard link to the live config, so its resolved path string
 * matches nothing in `protectedPaths`; dev/ino identity catches both.
 */
function sameFile(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

/**
 * Exports the effective config without the signed-feed verification keys.
 * Read-only with respect to the live config: it never imports or writes back.
 */
function cmdConfigExport(flags: Record<string, string | boolean>): number {
  const destination = flags['out'];
  if (typeof destination !== 'string' || !destination) {
    console.error(CONFIG_EXPORT_USAGE);
    return 2;
  }
  const flag = flags['profile'];
  if (flag !== undefined && typeof flag !== 'string') {
    console.error(CONFIG_EXPORT_USAGE);
    return 2;
  }
  const profile = typeof flag === 'string' ? flag : process.env.FREEBUFF_PROFILE || 'default';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile) || profile.includes('..')) {
    console.error(CONFIG_EXPORT_USAGE);
    return 2;
  }
  const live = getConfigPath(profile);
  // A backup path is often another profile's config.json. Overwriting it
  // would destroy that profile's settings (and its feed trust-root keys), so
  // protect the default config and every enumerable profile config.
  const protectedPaths = new Set([path.resolve(getConfigPath()), path.resolve(getConfigPath('default')), path.resolve(live)]);
  try {
    const profilesDir = path.join(getConfigDir('default'), 'profiles');
    for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) protectedPaths.add(path.resolve(profilesDir, entry.name, 'config.json'));
    }
  } catch { /* no profiles directory */ }
  if (!fs.existsSync(live)) {
    console.error(CONFIG_EXPORT_USAGE);
    return 2;
  }
  if (protectedPaths.has(path.resolve(destination))
      || [...protectedPaths].some((p) => sameFile(destination, p))) {
    console.error(CONFIG_EXPORT_USAGE);
    return 2;
  }
  const copy = JSON.parse(JSON.stringify(loadConfig(profile))) as Record<string, unknown>;
  const feed = copy.feed as Record<string, unknown>;
  delete feed.publicKey;
  delete feed.previousPublicKey;
  fs.writeFileSync(destination, JSON.stringify(copy, null, 2));
  console.log('exported config to', destination);
  return 0;
}

function cmdAudit(positional: string[]): number {
  const resources = positional[0];
  /* v8 ignore next */ if (!resources) { console.error('Usage: farbuff audit <resources-dir>'); return 2; }
  // cli.js is compiled into dist/, so resolve the helper from the package
  // root like update/feed-sync do; cwd made audits fail for installed users.
  const script = path.join(__dirname, '..', 'scripts', 'audit-endpoints.mjs');
  const r = spawnSync(process.execPath, [script, resources], { stdio: 'inherit' });
  return r.status ?? 1;
}

function cmdGate(flags: Record<string, string | boolean>): number {
  const dir = (flags['corpus'] as string) || path.join(process.cwd(), 'corpus');
  const r = runGate(dir);
  console.log(JSON.stringify(r, null, 2));
  return r.pass ? 0 : 1;
}

function cmdCorpusVerify(flags: Record<string, string | boolean>): number {
  const dir = (flags['dir'] as string) || path.join(process.cwd(), 'corpus');
  console.log('corpus valid:', verifyCorpus(dir));
  return verifyCorpus(dir) ? 0 : 1;
}

function cmdSynthesize(flags: Record<string, string | boolean>): number {
  const auditPath = flags['audit'] as string;
  if (!auditPath) { console.error('Usage: farbuff synthesize --audit <file>'); return 2; }
  const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8')) as { routes?: { missing?: string[] } };
  const gaps = (audit.routes?.missing ?? []).map((r: string) => ({ route: r }));
  const delta = synthesizeDelta(gaps, 'audit');
  console.log(JSON.stringify(delta, null, 2));
  return delta ? 0 : 1;
}

function cmdTrust(flags: Record<string, string | boolean>): number {
  const dir = (flags['dir'] as string) || path.join(process.cwd(), 'corpus');
  let corpusEntries = 0;
  try { corpusEntries = loadCorpus(dir).entries.length; } catch { /* off-repo: report zero */ }
  // Attest the rule set production actually applies, not a static baseline:
  // saved, shipped and feed deltas must be reflected in the trust hash.
  const report = buildTrustReport(loadEffectiveRegistry(getConfigDir()), corpusEntries);
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

function cmdAutopilot(flags: Record<string, string | boolean>): number {
  const auditPath = flags['audit'] as string;
  if (!auditPath) { console.error('Usage: farbuff autopilot --audit <file> [--dry-run]'); return 2; }
  const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8')) as {
    routes?: { missing?: string[]; hosts?: string[]; hostCandidates?: (string | { route?: string })[] };
  };
  // audit-endpoints emits third-party hosts as origin URLs in hostCandidates,
  // while runAutopilot consumes bare hostnames in routes.hosts. Normalize both
  // shapes so a host-only gap cannot report a clean gate with no delta.
  const candidates = (audit.routes?.hostCandidates ?? [])
    .map((candidate) => (typeof candidate === 'string' ? candidate : candidate.route ?? ''))
    .filter(Boolean);
  const hosts = [...new Set([
    ...(audit.routes?.hosts ?? []),
    ...candidates.map((origin) => {
      try { return new URL(origin).hostname.toLowerCase().replace(/\.$/, ''); }
      catch { return origin.toLowerCase().replace(/\.$/, ''); }
    }),
  ])];
  const normalized = { ...audit, routes: { ...audit.routes, hosts } };
  const corpusDir = (flags['corpus'] as string) || (process.cwd() + '/corpus');
  const dryRun = Boolean(flags['dry-run']);
  const r = runAutopilot(normalized, corpusDir, dryRun);
  console.log(JSON.stringify(r, null, 2));
  return r.gate.pass ? 0 : 1;
}

function cmdExport(flags: Record<string, string | boolean>): number {
  const format = (flags['format'] as string) || 'json';
  const log = new BlockLog(path.join(getConfigDir(), 'block-log.jsonl'));
  if (format === 'csv') console.log(log.toCsv());
  else console.log(log.toJson());
  return 0;
}

function cmdHelp(): number {
  console.log(`farbuff — Freebuff Ads Remover CLI

Commands:
  inspect              Show config, patterns, surfaces
  doctor               Diagnose installation
  capture status       Show capture files
  replay --capture F   Replay capture against current blocklist
  discover --capture F Discover new ad-endpoint candidates
  audit <resources>    Run endpoint audit
  gate [--corpus DIR]  Run replay gate against golden corpus
  corpus [--dir DIR]   Verify golden corpus integrity
  config-export --out FILE [--profile ID]
                       Export effective config (feed keys omitted)
  help                 This help
`);
  return 0;
}

export function runCli(argv: string[]): number {
  const { cmd, flags, positional } = parseArgs(argv);
  switch (cmd) {
    case 'inspect': return cmdInspect();
    case 'doctor': return cmdDoctor();
    case 'update': return cmdUpdate();
    case 'status': return cmdStatus();
    case 'capture': return cmdCaptureStatus();
    case 'replay': return cmdReplay(flags);
    case 'discover': return cmdDiscover(flags);
    case 'audit': return cmdAudit(positional);
    case 'config-get': return cmdConfigGet(flags, positional);
    case 'config-export': return cmdConfigExport(flags);
    case 'submit-misses': return cmdSubmitMisses(flags);
    case 'submit-outcomes': return cmdSubmitOutcomes(flags);
    case 'feed-sync': return cmdFeedSync(flags);
    case 'gate': return cmdGate(flags);
    case 'corpus': return cmdCorpusVerify(flags);
    case 'synthesize': return cmdSynthesize(flags);
    case 'trust': return cmdTrust(flags);
    case 'export': return cmdExport(flags);
    case 'export-outcomes': return cmdExportOutcomes(flags);
    case 'autopilot': return cmdAutopilot(flags);
    case 'help': return cmdHelp();
    default:
      if (cmd) {
        console.error(`Unknown command: ${cmd}`);
        return 2;
      }
      return cmdHelp();
  }
}


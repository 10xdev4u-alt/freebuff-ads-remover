/* v8 ignore file */
/**
 * Replay Gate: evidence-driven blocking.
 * Runs candidate rule set against golden corpus; fails on missed golden ad or control FP.
 */
import { loadCorpus } from './corpus.js';
import { AdInterceptor } from './interceptor.js';
import { getConfigDir } from './config.js';
import { DEFAULT_CONFIG } from './types.js';
import { Logger } from './logger.js';
import { loadEffectiveRegistry, type RuleRegistry } from './rule-registry.js';
import { hasProtectedCollision } from './protected-routes.js';

export interface GateReport {
  corpus: { entries: number; ads: number; controls: number; version: string };
  candidate: { endpoints: number };
  recall: number;
  precision: number;
  missedAds: string[];
  falsePositives: string[];
  pass: boolean;
  reason?: string;
}

export function runGate(corpusDir: string, registry?: RuleRegistry): GateReport {
  const { entries, manifest } = loadCorpus(corpusDir);
  const logger = new Logger('error', false);
  // The gate verifies rules, not the local user's toggles: a preset or an
  // enabled:false in config.json must not turn shipped rules into false misses.
  // Only the rule registry is profile-dependent, not the interception config.
  const effective = registry ?? loadEffectiveRegistry(getConfigDir());
  // The golden corpus only carries a subset of the known first-party controls,
  // so corpus recall/precision alone can green-light a rule that blocks login
  // or profile routes. Use the same guard as verifyDelta.
  if (hasProtectedCollision(effective.current().endpoints)) {
    return { corpus: { entries: entries.length, ads: 0, controls: 0, version: String(manifest.version) }, candidate: { endpoints: 0 }, recall: 0, precision: 0, missedAds: [], falsePositives: [], pass: false, reason: 'protected-route-collision' };
  }
  const interceptor = new AdInterceptor(
    DEFAULT_CONFIG, logger, undefined, undefined, effective,
  );

  const goldenAds = entries.filter((e) => e.label === 'ad');
  const goldenControls = entries.filter((e) => e.label === 'control');

  let adsBlocked = 0;
  const missed: string[] = [];
  for (const e of goldenAds) {
    if (interceptor.intercept(`https://x${e.path}`).blocked) adsBlocked++;
    else missed.push(e.path);
  }
  let controlsAllowed = 0;
  const fps: string[] = [];
  for (const e of goldenControls) {
    /* v8 ignore next */
    if (interceptor.intercept(`https://x${e.path}`).blocked) fps.push(e.path);
    else controlsAllowed++;
  }

  const recall = goldenAds.length > 0 ? adsBlocked / goldenAds.length : 1;
  const precision = goldenControls.length > 0 ? controlsAllowed / goldenControls.length : 1;
  const pass = recall >= 0.99 && precision >= 1.0 && missed.length === 0 && fps.length === 0;

  let reason: string | undefined;
  if (missed.length > 0) reason = 'missed-golden-ads';
  else if (fps.length > 0) reason = 'control-false-positive';

  return {
    corpus: { entries: entries.length, ads: goldenAds.length, controls: goldenControls.length, version: manifest.freebuffVersion },
    candidate: { endpoints: (interceptor as unknown as { patterns?: unknown[] }).patterns?.length ?? 0 },
    recall,
    precision,
    missedAds: missed,
    falsePositives: fps,
    pass,
    ...(reason ? { reason } : {}),
  };
}

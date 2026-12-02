import type { InterceptResult, AdSurface, AdPattern, AdStage } from './types.js';
import { AD_ENDPOINTS, DESKTOP_UPDATES_PATH, PLACEMENT_IDS, TRACKING_ENDPOINTS, stageForEndpoint } from './types.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import type { StatsStore } from './stats-store.js';
import { ShadowCapture } from './shadow-capture.js';
import type { BlockLog } from './block-log.js';
import { matchRoute } from './url-match.js';
import { isAdRoute, normalizeRoute } from './ad-heuristics.js';
import { classifyRoute, isFirstPartyHost, normalizeHost } from './candidates.js';
import { classifyEndpoint } from './surface.js';
import { hashedInstallId } from './install-id.js';
import type { MissLog } from './miss-log.js';
import type { OutcomeLog } from './outcome-log.js';
import type { RuleRegistry } from './rule-registry.js';

/** Canonical `/api/ad/*` twin of a v1 URL (v1 spells proposal-prefs `prefs`). */
function canonicalV1Path(url: string): string {
  let path = url;
  try { path = new URL(url).pathname; } catch { /* path-only input */ }
  try { path = decodeURIComponent(path); } catch { /* keep the raw path */ }
  const marker = '/api/v1/ads/';
  const at = path.toLowerCase().indexOf(marker);
  if (at < 0) return path;
  const rest = path.slice(at + marker.length);
  if (!rest) return path;
  const canonical = /^prefs(?:\/|$)/i.test(rest) ? 'proposal-prefs' + rest.slice(5) : rest;
  return path.slice(0, at) + '/api/ad/' + canonical;
}

/** The v1 content route behind a generic prefix match, or the matched pattern. */
function endpointForV1(pattern: string, url: string): string {
  if (pattern !== '/api/v1/ads') return pattern;
  const canonical = canonicalV1Path(url);
  return canonical.includes('/api/ad/') ? canonical : pattern;
}

export class AdInterceptor {
  private config: Config;
  private logger: Logger;
  private patterns: AdPattern[];
  private stats: StatsStore | null;
  private shadow: ShadowCapture | null;
  private blockLog: BlockLog | null;
  private missLog: MissLog | null;
  private onMiss: ((route: string) => void) | null;
  private onActivity: (() => void) | null;
  private outcomeLog: OutcomeLog | null;
  private registry: RuleRegistry | null;
  private active: boolean;
  private requestCount: number;
  private blockCount: number;

  constructor(config: Config, logger: Logger, stats?: StatsStore, shadow?: ShadowCapture | null, registry?: RuleRegistry | null, blockLog?: BlockLog | null, missLog?: MissLog | null, onMiss?: ((route: string) => void) | null, outcomeLog?: OutcomeLog | null, onActivity?: (() => void) | null) {
    this.config = config;
    this.logger = logger;
    this.stats = stats ?? null;
    this.shadow = shadow ?? null;
    this.registry = registry ?? null;
    this.blockLog = blockLog ?? null;
    this.missLog = missLog ?? null;
    this.onMiss = onMiss ?? null;
    this.outcomeLog = outcomeLog ?? null;
    this.onActivity = onActivity ?? null;
    this.active = false;
    this.requestCount = 0;
    this.blockCount = 0;
    this.patterns = this.buildPatterns();
  }

  private buildPatterns(): AdPattern[] {
    const patterns: AdPattern[] = [];
    const anySurface = Object.values(this.config.surfaces).some(Boolean);

    const endpoints = this.registry ? this.registry.current().endpoints : AD_ENDPOINTS;
    for (const endpoint of endpoints) {
      const surface = classifyEndpoint(endpoint);
      // The broad v1 prefix is a catch-all: keep it whenever any surface is on
      // and resolve the real surface/stage per request.
      const enabled = endpoint === '/api/v1/ads' ? anySurface : this.config.surfaces[surface];
      if (enabled) {
        patterns.push({
          pattern: endpoint,
          surface,
          stage: stageForEndpoint(endpoint),
          priority: this.getPriority(surface),
        });
      }
    }

    // The single /api/v1/ads prefix covers every v1 ad call, but stageForEndpoint
    // can only see that generic pattern and reports inventory for all of them.
    // Add the v1 tracking bookkeeping routes explicitly with their canonical
    // stage; the specificity sort puts them ahead of the broad prefix.
    for (const endpoint of TRACKING_ENDPOINTS) {
      if (!endpoint.startsWith('/api/v1/ads/')) continue;
      const surface = classifyEndpoint(endpoint);
      if (!this.config.surfaces[surface]) continue;
      patterns.push({
        pattern: endpoint,
        surface,
        stage: stageForEndpoint(endpoint.replace('/api/v1/ads/', '/api/ad/')),
        priority: this.getPriority(surface),
      });
    }

    // Specificity first (longest pattern first) so /api/ad/break-event is not
    // shadowed by the shorter /api/ad/break prefix; then by priority.
    return patterns.sort((a, b) => b.pattern.length - a.pattern.length || b.priority - a.priority);
  }

  private getPriority(surface: AdSurface): number {
    const priorities: Record<AdSurface, number> = {
      sponsorBreak: 100,
      sponsoredCard: 95,
      billboard: 90,
      intermission: 80,
      spotlight: 70,
      showcase: 60,
      sponsoredTask: 50,
      sponsoredRun: 40,
      partner: 30,
      invitation: 20,
    };
    return priorities[surface];
  }

  updateConfig(config: Config): void {
    this.config = config;
    if (this.shadow) this.shadow.updateConfig(config.shadow);
    this.patterns = this.buildPatterns();
    this.logger.debug('Interceptor config updated', { surfaces: config.surfaces });
  }

  syncPatterns(): void {
    this.patterns = this.buildPatterns();
  }

  intercept(url: string, method: string = 'GET'): InterceptResult {
    this.requestCount++;

    const shadow = this.shadow;
    const captureEnabled = shadow?.isEnabled() ?? false;
    const captureStart = captureEnabled ? Date.now() : 0;
    const dryRun = captureEnabled && (shadow?.isDryRun() ?? false);

    if (!this.config.enabled) {
      if (captureEnabled && this.config.shadow.captureControls && (shadow as ShadowCapture).shouldCapture()) {
        const { path: p, origin } = ShadowCapture.scrubPath(url, this.config.shadow.scrubQuery);
        (shadow as ShadowCapture).record({
          at: Date.now(),
          method,
          path: p,
          originHash: ShadowCapture.hashOrigin(origin),
          session: 'default',
          decision: { blocked: false },
          ms: 0,
        });
      }
      return { blocked: false };
    }

    // Tracking-only calls may be allowed through, but host rules win: a
    // configured ad host is blocked even when its path is tracking-shaped.
    if (!this.config.blockTracking && !this.hostMatch(url) && this.isTracking(url)) {
      this.logger.debug(`Allowed tracking request: ${url}`);
      if (captureEnabled && this.config.shadow.captureControls && (shadow as ShadowCapture).shouldCapture()) {
        const { path: p, origin } = ShadowCapture.scrubPath(url, this.config.shadow.scrubQuery);
        (shadow as ShadowCapture).record({ at: Date.now(), method, path: p, originHash: ShadowCapture.hashOrigin(origin), session: 'default', decision: { blocked: false, stage: 'tracking' }, ms: Date.now() - captureStart });
      }
      return { blocked: false };
    }

    // Host allowlist: a configured ad host is blocked regardless of path. This
    // is the only way to stop ad assets whose paths are not ad-shaped. First
    // party hosts are exempt, so a misconfigured entry cannot break the app.
    const hostBlock = this.hostMatch(url);
    if (hostBlock) {
      const canonical = canonicalV1Path(url);
      const surface = classifyEndpoint(canonical);
      const stage = stageForEndpoint(canonical);
      const result: InterceptResult = {
        blocked: true,
        reason: `Ad host: ${hostBlock}`,
        surface,
        endpoint: hostBlock,
        stage,
      };
      const source = this.registry?.current().source ?? '';
      const fromFeed = source.startsWith('feed')
        && (this.registry?.current().hosts ?? []).some((host) => normalizeHost(host) === hostBlock);
      this.recordBlock(url, method, surface, stage, hostBlock, captureStart, dryRun, fromFeed ? source : null);
      if (dryRun) return { blocked: false };
      return result;
    }

    // Opt-in first-party update blocking. Host rules deliberately exempt
    // freebuff.com, so this is an origin-scoped path rule instead.
    if (this.blockUpdates(url)) {
      const result: InterceptResult = {
        blocked: true,
        reason: 'Desktop updates blocked (blockUpdates)',
        surface: 'sponsorBreak',
        endpoint: DESKTOP_UPDATES_PATH,
        stage: 'inventory',
      };
      // Opt-in config rule, never a feed heal, regardless of the active source.
      this.recordBlock(url, method, 'sponsorBreak', 'inventory', DESKTOP_UPDATES_PATH, captureStart, dryRun, null);
      if (dryRun) return { blocked: false };
      return result;
    }

    for (const pattern of this.patterns) {
      if (this.matches(url, pattern.pattern)) {
        // The v1 prefix catches every remote ad call; label and gate it by the
        // canonical twin of the actual route instead of the generic bucket.
        const v1 = pattern.pattern.toLowerCase().includes('/api/v1/ads');
        const surface = v1 ? classifyEndpoint(canonicalV1Path(url)) : pattern.surface;
        if (v1 && !this.config.surfaces[surface]) continue;
        const stage = v1 ? stageForEndpoint(canonicalV1Path(url)) : pattern.stage;
        // The generic prefix must not collapse every content route into one
        // dashboard/export bucket: record the resolved route, not the matcher.
        const endpoint = endpointForV1(pattern.pattern, url);
        const result: InterceptResult = {
          blocked: true,
          reason: `Ad surface: ${surface}`,
          surface,
          endpoint,
          stage,
        };
        const source = this.registry?.current().source ?? '';
        // The registry is always seeded with the shipped endpoints, so
        // `endpoints.includes(pattern)` alone is true for every static rule.
        // Only a pattern the static sets do not already contain can be a feed
        // suppression; otherwise every shipped block is credited to the feed.
        const staticPattern = (AD_ENDPOINTS as readonly string[]).includes(pattern.pattern)
          || (TRACKING_ENDPOINTS as readonly string[]).includes(pattern.pattern);
        const fromFeed = source.startsWith('feed') && !staticPattern
          && (this.registry?.current().endpoints ?? []).includes(pattern.pattern);
        this.recordBlock(url, method, surface, stage, endpoint, captureStart, dryRun, fromFeed ? source : null);
        if (dryRun) return { blocked: false };
        return result;
      }
    }

    // Observe misses: ad-shaped routes that slipped through (candidate only).
    try {
      const u = new URL(url);
      const path = normalizeRoute(u.pathname);
      const classification = classifyRoute(path);
      const adShape = classification.candidate || isAdRoute(path);
      const surfaceEnabled = this.config.surfaces[classifyEndpoint(canonicalV1Path(path))];
      // Any ad-shaped traffic wakes the promotion engine so a rolled-back rule
      // gets retried. A surface the user disabled is not a miss:
      // buildPatterns() refuses to install rules for it, so promoting one
      // would burn the heal quota on a rule that can never block.
      if (adShape) this.onActivity?.();
      if (adShape && surfaceEnabled && this.missLog) {
        let host: string | undefined;
        try { host = new URL(url).hostname; } catch { host = undefined; }
        this.missLog.append({
          v: 1,
          at: Date.now(),
          route: path,
          host,
          method,
          installIdHash: hashedInstallId('miss'),
          signals: classification.signals,
        } as never);
        this.onMiss?.(path);
      }
    } catch { /* ignore */ }
    if (captureEnabled && this.config.shadow.captureControls && (shadow as ShadowCapture).shouldCapture()) {
      const { path: p, origin } = ShadowCapture.scrubPath(url, this.config.shadow.scrubQuery);
      (shadow as ShadowCapture).record({ at: Date.now(), method, path: p, originHash: ShadowCapture.hashOrigin(origin), session: 'default', decision: { blocked: false }, ms: Date.now() - captureStart });
    }
    return { blocked: false };
  }

  private matches(url: string, pattern: string): boolean {
    return matchRoute(url, pattern);
  }

  /** True when the opt-in rule matches a URL, including percent-encoded paths. */
  private blockUpdates(url: string): boolean {
    if (!this.config.blockUpdates) return false;
    if (this.matches(url, DESKTOP_UPDATES_PATH)) return true;
    try {
      const decoded = decodeURI(url);
      return decoded !== url && this.matches(decoded, DESKTOP_UPDATES_PATH);
    } catch {
      return false;
    }
  }

  /**
   * The configured ad host a URL belongs to, or null. Accepts a bare hostname
   * (`ads.example.com`) or an origin (`https://ads.example.com/`). First-party
   * hosts never match, even if configured. Healed host rules carried by the
   * rule registry count as configured, so a host promoted by the loop blocks
   * without a manual config edit.
   */
  private hostMatch(url: string): string | null {
    let host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
    if (!host || isFirstPartyHost(host)) return null;
    const norm = normalizeHost(host);
    if (!norm) return null;
    const targets = new Set<string>();
    for (const raw of this.config.adHosts) {
      const n = normalizeHost(raw);
      if (n) targets.add(n);
    }
    for (const raw of this.registry?.current().hosts ?? []) {
      const n = normalizeHost(raw);
      if (n) targets.add(n);
    }
    return targets.has(norm) ? norm : null;
  }

  private recordBlock(url: string, method: string, surface: AdSurface, stage: AdStage, endpoint: string, captureStart: number, dryRun: boolean, feedSource: string | null = null): void {
    const shadow = this.shadow;
    if (shadow && shadow.isEnabled() && shadow.shouldCapture()) {
      const { path: p, origin } = ShadowCapture.scrubPath(url, this.config.shadow.scrubQuery);
      shadow.record({ at: Date.now(), method, path: p, originHash: ShadowCapture.hashOrigin(origin), session: 'default', decision: { blocked: !dryRun, surface, stage, endpoint }, ms: Date.now() - captureStart });
    }
    // Dry run observes only: no counters, block log or outcome receipts for a
    // request that was deliberately allowed through.
    if (dryRun) return;
    this.blockCount++;
    this.stats?.record({ stage, surface, endpoint });
    this.logger.debug(`Blocked ad request: ${url}`, { surface, endpoint, stage });
    if (this.blockLog) {
      this.blockLog.append({ v: 1, at: Date.now(), stage, surface, endpoint, session: 'default' });
    }
    // Only a block caused by a feed-supplied rule is a feed suppression: the
    // active registry source alone would also credit config host/update rules.
    if (this.outcomeLog && feedSource) {
      // Same unit as the miss envelope: `route` is a normalized pathname,
      // never the raw URL. The query string is user data and must not reach
      // outcomes.jsonl or the outbound relay.
      let route = url;
      try { route = normalizeRoute(new URL(url).pathname); } catch { /* keep raw */ }
      this.outcomeLog.append({ v: 1, at: Date.now(), healHash: feedSource, route, suppressed: true });
    }
  }

  isAdUrl(url: string): boolean {
    if (!this.config.enabled) return false;
    // Dry-run shadow capture deliberately allows every request; the shared
    // predicate must agree, including redirect chains and 3xx redirects.
    if (this.shadow && this.shadow.isEnabled() && this.shadow.isDryRun()) return false;
    if (!this.config.blockTracking && !this.hostMatch(url) && this.isTracking(url)) return false;
    return this.blockUpdates(url) || this.hostMatch(url) !== null
      || this.patterns.some((p) => this.matches(url, p.pattern)
        && (!p.pattern.toLowerCase().includes('/api/v1/ads')
          || this.config.surfaces[classifyEndpoint(canonicalV1Path(url))]));
  }

  private isTracking(url: string): boolean {
    return TRACKING_ENDPOINTS.some((endpoint) => this.matches(url, endpoint));
  }

  activate(): void {
    this.active = true;
    this.logger.info('Ad interceptor activated', {
      patterns: this.patterns.length,
      surfaces: Object.entries(this.config.surfaces)
        .filter(([, v]) => v)
        .map(([k]) => k),
    });
  }

  deactivate(): void {
    this.active = false;
    this.logger.info('Ad interceptor deactivated', {
      totalRequests: this.requestCount,
      blockedRequests: this.blockCount,
    });
  }

  isActive(): boolean {
    return this.active;
  }

  getStats(): { requestCount: number; blockCount: number; patterns: number } {
    return {
      requestCount: this.requestCount,
      blockCount: this.blockCount,
      patterns: this.patterns.length,
    };
  }

  getPlacementIds(): typeof PLACEMENT_IDS {
    return PLACEMENT_IDS;
  }
}

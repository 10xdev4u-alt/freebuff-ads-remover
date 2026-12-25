// Multi-signal candidate classifier for ad-shaped upstream routes.
//
// The runtime observer and the audit tool used to share one narrow heuristic
// (`isAdRoute`): a route was either ad-shaped or invisible. That made a
// renamed or non-ad-prefixed route disappear entirely. This module ranks a
// route by several independent signals and returns a confidence instead of a
// boolean. The corpus gate remains the final authority.

export interface RouteContext {
  host?: string;
  module?: string;
  params?: string[];
}

export interface CandidateResult {
  candidate: boolean;
  confidence: number;
  signals: string[];
}

const AD_TOKENS = [
  'ad', 'ads', 'advert', 'advertising', 'monetize', 'monetization', 'reward',
  'rewarded', 'promo', 'promotion', 'offer', 'offers', 'impression',
  'impressions', 'click', 'clicks', 'break', 'breaks', 'billboard',
  'intermission', 'spotlight', 'showcase', 'partner', 'partners', 'invitation',
  'invitations', 'survey', 'surveys', 'proposal', 'proposals', 'slot', 'slots',
  'intent', 'report', 'reports', 'engagement', 'density', 'display', 'campaign',
  'campaigns', 'creative', 'creatives', 'placement', 'placements', 'sponsor',
  'sponsored', 'sponsorship',
];

const AD_PARAM_NAMES = new Set([
  'placement', 'placementid', 'campaign', 'campaignid', 'creative', 'creativeid',
  'sponsor', 'sponsorid', 'adid', 'adunit', 'adunitid',
]);

// Known-good endpoints that must never be synthesized into blocking rules, even
// if a signal fires. This replaces the previous dead `!isAdRoute` no-op.
export const CONTROL_ROUTES = new Set<string>([
  '/healthz',
  '/api/account/usage',
  '/api/user/me',
  '/api/auth/session',
  '/api/config',
  // Bundled PostHog analytics calls `${host}/api/surveys/`. It is a product
  // survey, not an ad surface; blocking it would break the app without
  // removing an ad. Sponsored surveys use `/api/sponsored-survey` and remain
  // ad-shaped.
  '/api/surveys',
]);

// Segments that, when present, indicate a non-ad route even if an ad token
// appears elsewhere (e.g. "admission" contains "ad" but is not an ad route).
export const NOT_AD_SEGMENTS = new Set<string>([
  'admission', 'adapter', 'address', 'admin', 'threads', 'thread', 'reload', 'profile',
  'survey-events',
]);

export const CORE_ROUTES = CONTROL_ROUTES;

// First-party routes that carry a NOT_AD_SEGMENT. The interceptor matches a
// rule by substring, so a shorter endpoint such as `/api/survey` or `/api/thr`
// blocks these without ever equalling a protected segment. Listed in full so
// the gate can substring-check them the same way the interceptor does.
export const PROTECTED_ROUTES = [
  '/api/v1/freebuff/session/admission',
  '/api/v1/project-profile',
  '/api/threads',
  '/api/profile-survey',
  '/api/profile-survey/answers',
  '/api/survey-events',
];

export const FIRST_PARTY_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', 'freebuff.com', 'www.freebuff.com', 'codebuff.com', 'www.codebuff.com']);

/**
 * Normalize a host entry to a bare, lowercase hostname. Accepts a hostname, an
 * origin, or a URL, and strips brackets, ports, trailing dots, and any path.
 * A trailing dot is a valid FQDN spelling (`ads.example.com.` is the same host
 * as `ads.example.com`), so leaving it in place would let a block be evaded by
 * writing the host with a dot.
 */
export function normalizeHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : 'http://' + trimmed;
  try {
    const u = new URL(withScheme);
    let h = u.hostname.toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    return h.replace(/\.$/, '');
  } catch {
    const first = trimmed.split(/[/?#]/)[0] ?? '';
    return first.replace(/\.$/, '');
  }
}

/**
 * Whether a host belongs to Freebuff itself. Subdomains count (`api.freebuff.com`
 * is first-party), but lookalikes do not (`freebuff.com.evil.example` is not).
 * Host blocking must never swallow the app's own traffic, so this is the guard
 * that keeps a misconfigured ad-host entry from breaking the app.
 */
export function isFirstPartyHost(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (FIRST_PARTY_HOSTS.has(h)) return true;
  for (const base of FIRST_PARTY_HOSTS) {
    if (base.includes('.') && (h === base || h.endsWith('.' + base))) return true;
  }
  return false;
}

function tokensOf(route: string): string[] {
  return route.toLowerCase().split(/[^a-z0-9]+/).filter((seg): seg is string => Boolean(seg));
}

function hostOf(context: RouteContext | undefined, route: string): string | undefined {
  if (context?.host) return context.host.toLowerCase();
  try {
    const u = new URL(route, 'http://127.0.0.1');
    return u.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function classifyRoute(route: string, context: RouteContext = {}): CandidateResult {
  // Query/hash values are ordinary user data (utm_campaign=promo, ref=sponsor).
  // Strip them so ad tokens there cannot turn a control route into an ad.
  route = route.split(/[?#]/)[0] ?? route;
  // matchRoute() decodes before matching; without the same decode here an
  // encoded ad route is blocked but classified as a non-ad, blinding the
  // miss-log/promotion and audit loops. Malformed escapes keep the raw path.
  try { route = decodeURIComponent(route); } catch { /* score raw path */ }
  const signals: string[] = [];
  let score = 0;

  // Bare base paths are navigation prefixes, not ad endpoints. Normalize
  // case, duplicate slashes and trailing slashes before comparing.
  const basePath = route.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (basePath === '/api/ad') {
    return { candidate: false, confidence: 0, signals: ['ignore-base-path'] };
  }

  const toksCheck = tokensOf(route);
  const pathSegments = route.toLowerCase().split('/').map((seg) => seg.split('?')[0]).filter((seg): seg is string => Boolean(seg));
  if (toksCheck.some((t) => NOT_AD_SEGMENTS.has(t)) || pathSegments.some((seg) => NOT_AD_SEGMENTS.has(seg))) {
    return { candidate: false, confidence: 0, signals: ['not-ad-segment'] };
  }
  if (CONTROL_ROUTES.has(basePath)) {
    return { candidate: false, confidence: 0, signals: ['control-list'] };
  }

  const toks = tokensOf(route);
  const pathHits = AD_TOKENS.filter((t) => toks.some((x) => x === t));
  if (pathHits.length > 0) {
    signals.push(`path:${pathHits.join(',')}`);
    score += Math.min(0.9, 0.7 + 0.1 * (pathHits.length - 1));
  }

  const host = hostOf(context, route);
  if (host && !isFirstPartyHost(host)) {
    signals.push(`host:${host}`);
    score += 0.25;
  }

  if (context.module) {
    const mod = context.module.toLowerCase();
    if (/ad|monet|sponsor|promo|creative/.test(mod)) {
      signals.push(`module:${context.module}`);
      score += 0.15;
    }
  }

  const params = context.params ?? [];
  const paramHits = params.filter((p) => AD_PARAM_NAMES.has(p.toLowerCase()));
  if (paramHits.length > 0) {
    signals.push(`params:${paramHits.join(',')}`);
    score += Math.min(0.2, 0.1 * paramHits.length);
  }

  const confidence = Math.min(1, Number(score.toFixed(3)));
  const candidate = confidence >= 0.35;
  if (!candidate) signals.push('below-threshold');
  return { candidate, confidence, signals };
}

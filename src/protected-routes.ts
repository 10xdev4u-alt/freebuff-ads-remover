import { CORE_ROUTES, NOT_AD_SEGMENTS, PROTECTED_ROUTES } from './candidates.js';
import { matchRoute } from './url-match.js';

/**
 * True when any endpoint could block a known first-party route. Shared by the
 * delta gate and the replay gate so one rule set cannot get opposite verdicts
 * from two release checks just because the corpus carries fewer controls.
 */
export function hasProtectedCollision(endpoints: readonly string[]): boolean {
  return endpoints.some((endpoint) => {
    const tokens = endpoint.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const pathSegments = endpoint.toLowerCase().split(/[/?#]/).filter(Boolean);
    return tokens.some((token) => NOT_AD_SEGMENTS.has(token))
      || pathSegments.some((segment) => NOT_AD_SEGMENTS.has(segment))
      || [...CORE_ROUTES, ...PROTECTED_ROUTES].some((route) =>
        matchRoute('https://freebuff.com' + route, endpoint));
  });
}

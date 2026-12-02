import type { RuleDelta } from './rule-registry.js';

export interface AuditGap { route?: string; host?: string; selector?: string; surface?: string }

/**
 * Decode a path gap so the minted pattern matches the decoded pathname that
 * matchRoute compares it against. Absolute URLs stay verbatim because
 * canonicalize() re-encodes both sides for them.
 */
export function matchableRoute(route: string): string {
  if (route.includes('://')) return route;
  try { return decodeURIComponent(route); } catch { return route; }
}

export function synthesizeDelta(gaps: AuditGap[], source: string): RuleDelta | null {
  const addEndpoints: string[] = [];
  const addHosts: string[] = [];
  const addSelectors: Record<string, string[]> = {};
  for (const g of gaps) {
    const route = g.route ? matchableRoute(g.route) : '';
    if (route && !addEndpoints.includes(route)) addEndpoints.push(route);
    if (g.host && !addHosts.includes(g.host)) addHosts.push(g.host);
    if (g.selector && g.surface) {
      const arr = (addSelectors[g.surface] = addSelectors[g.surface] ?? []);
      if (!arr.includes(g.selector)) arr.push(g.selector);
    }
  }
  if (addEndpoints.length === 0 && addHosts.length === 0 && Object.keys(addSelectors).length === 0) return null;
  return addHosts.length > 0
    ? { addEndpoints, addHosts, addSelectors, source }
    : { addEndpoints, addSelectors, source };
}

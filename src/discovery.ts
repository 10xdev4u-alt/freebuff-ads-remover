/**
 * Discovery heuristics: propose new ad-endpoint candidates from a capture.
 * Never auto-applies. Uses the shared classifier so discovery, the live
 * observer, and the audit agree on what is ad-shaped.
 */
import type { ShadowEntry } from './shadow-capture.js';
import { classifyRoute } from './candidates.js';

export interface DiscoveredCandidate {
  path: string;
  count: number;
  suggestedSurface: string;
}

export function discover(entries: ShadowEntry[], minCount = 3): DiscoveredCandidate[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    // Dry-run captures store blocked:false for a matched ad but keep the
    // matched rule in decision.endpoint (see replay.ts); it is already covered.
    if (e.decision.blocked || e.decision.endpoint) continue;
    // One source of truth: a path the classifier does not consider ad-shaped
    // is not a candidate. A private token regex proposed "read" (contains
    // "ad") and "telemetry", which the classifier and audit reject.
    if (!classifyRoute(e.path).candidate) continue;
    counts.set(e.path, (counts.get(e.path) || 0) + 1);
  }
  const out: DiscoveredCandidate[] = [];
  for (const [path, count] of counts) {
    if (count < minCount) continue;
    out.push({ path, count, suggestedSurface: 'sponsorBreak' });
  }
  return out.sort((a, b) => b.count - a.count);
}

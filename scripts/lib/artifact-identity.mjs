// Content-addressed identity for the generated-rules artifact.
//
// The artifact is shipped bytes: its sha256 is pinned by the live receipt, the
// release marker and the live-proof page. `source` is a human breadcrumb, not
// a rule, so a zero-delta heal must not rewrite it and re-hash the artifact.

/** Stable identity of an artifact's rules, ignoring `source`/`version`. */
export function ruleFingerprint(artifact) {
  const endpoints = [...new Set(artifact?.addEndpoints ?? [])].sort();
  const hosts = [...new Set(artifact?.addHosts ?? [])].sort();
  const selectors = artifact?.addSelectors ?? {};
  const selectorPairs = Object.keys(selectors)
    .sort()
    .map((key) => [key, [...new Set(selectors[key] ?? [])].sort()]);
  return JSON.stringify({ endpoints, hosts, selectors: selectorPairs });
}

/** True when `next` carries the same rules as `existing` (metadata aside). */
export function sameRules(existing, next) {
  if (!existing) return false;
  return ruleFingerprint(existing) === ruleFingerprint(next);
}

/**
 * Keep the previous `source` stamp when the rules did not change, so a
 * zero-delta heal leaves the shipped artifact byte-identical.
 */
export function withStableSource(existing, next) {
  if (!sameRules(existing, next)) return next;
  const source = existing?.source;
  return typeof source === 'string' ? { ...next, source } : next;
}

/** True when the baseline differs in anything other than `generatedAt`. */
export function baselineChanged(existing, next) {
  if (!existing) return true;
  return (
    existing.payloadVersion !== next.payloadVersion ||
    JSON.stringify(existing.routes ?? []) !== JSON.stringify(next.routes ?? []) ||
    JSON.stringify(existing.classifications ?? {}) !== JSON.stringify(next.classifications ?? {})
  );
}

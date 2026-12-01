import type { AdSurface } from './types.js';

/**
 * The part of an endpoint that classification may look at: the pathname, with
 * the host, query and fragment removed, percent-decoded and lowercased.
 * Endpoint patterns and full request URLs both flow through here, so a query
 * string cannot smuggle in a more specific route (`?x=/api/ad/billboard`) and
 * an encoded path cannot dodge a canonical match (`%70roposal`).
 */
function endpointPath(endpoint: string): string {
  let path = endpoint;
  try {
    path = new URL(endpoint, 'http://localhost').pathname;
  } catch {
    // Not URL-parseable (a bare pattern); fall back to the raw string.
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw path when it is not valid percent-encoding.
  }
  return path.toLowerCase();
}

/**
 * Which ad surface an endpoint belongs to. Shared by the interceptor (blocking
 * priority) and the corpus/audit tooling (classification), so a route cannot be
 * labelled one surface at runtime and another in the corpus.
 */
export function classifyEndpoint(endpoint: string): AdSurface {
  const lower = endpointPath(endpoint);
  if (lower.includes('/api/ad/break-event')) return 'sponsorBreak';
  if (lower.includes('/api/ad/break')) return 'sponsorBreak';
  if (lower.includes('/api/ad/billboard')) return 'billboard';
  if (lower.includes('/api/ad/intermission')) return 'intermission';
  if (lower.includes('/api/ad/intent')) return 'sponsorBreak';
  if (lower.includes('/api/ad/report')) return 'sponsorBreak';
  if (lower.includes('/api/ad/impression')) return 'sponsorBreak';
  if (lower.includes('/api/ad/click')) return 'sponsorBreak';
  if (lower.includes('/api/ad/engagement')) return 'sponsorBreak';
  if (lower.includes('/api/ad/partner')) return 'partner';
  if (lower.includes('/api/ad/invitation')) return 'invitation';
  if (lower.includes('/api/ad/proposal')) return 'showcase';
  if (lower.includes('/api/ad/policy')) return 'sponsorBreak';
  if (lower.includes('/api/ad/slot')) return 'sponsorBreak';
  if (lower.includes('/api/ads')) return 'sponsorBreak';
  if (lower.includes('/api/v1/ads')) return 'sponsorBreak';
  if (lower.includes('/api/sponsored-survey')) return 'invitation';
  if (lower.includes('/api/telemetry/ad-density')) return 'sponsorBreak';
  if (lower.includes('/api/telemetry/display-ad')) return 'sponsorBreak';
  if (lower.includes('/api/ad/display')) return 'sponsorBreak';
  // Token fallback for synthesized/healed routes.
  if (lower.includes('billboard')) return 'billboard';
  if (lower.includes('intermission')) return 'intermission';
  if (lower.includes('spotlight')) return 'spotlight';
  if (lower.includes('showcase') || lower.includes('proposal')) return 'showcase';
  if (lower.includes('partner')) return 'partner';
  if (lower.includes('invitation') || lower.includes('survey')) return 'invitation';
  if (lower.includes('sponsored-task') || lower.includes('sponsoredtask')) return 'sponsoredTask';
  if (lower.includes('sponsored-run') || lower.includes('sponsoredrun')) return 'sponsoredRun';
  if (lower.includes('sponsored-card') || lower.includes('sponsoredcard')) return 'sponsoredCard';
  return 'sponsorBreak';
}

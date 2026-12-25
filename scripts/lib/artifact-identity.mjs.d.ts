export function ruleFingerprint(artifact: {
  addEndpoints?: string[];
  addHosts?: string[];
  addSelectors?: Record<string, string[]>;
  source?: string;
  version?: number;
} | null | undefined): string;

export function sameRules(
  existing: Parameters<typeof ruleFingerprint>[0],
  next: Parameters<typeof ruleFingerprint>[0],
): boolean;

export function withStableSource<T extends Record<string, unknown>>(
  existing: Record<string, unknown> | null | undefined,
  next: T,
): T;

export function sameHealReceipt(
  existing: {
    payloadVersion?: string | null;
    corpusHash?: string;
    artifactHash?: string;
    gate?: Record<string, unknown>;
    domGaps?: string[];
    provenance?: string;
  } | null,
  next: {
    payloadVersion?: string | null;
    corpusHash?: string;
    artifactHash?: string;
    gate?: Record<string, unknown>;
    domGaps?: string[];
    provenance?: string;
  } | null,
): boolean;

export function baselineChanged(
  existing: {
    payloadVersion?: string;
    routes?: string[];
    classifications?: Record<string, unknown>;
    generatedAt?: string;
  } | null,
  next: {
    payloadVersion?: string;
    routes?: string[];
    classifications?: Record<string, unknown>;
    generatedAt?: string;
  },
): boolean;

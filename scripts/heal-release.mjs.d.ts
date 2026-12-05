export interface HealReleaseOptions {
  /** Path to a live-e2e receipt produced against the healed artifact. */
  receipt: string;
  /** Release date, YYYY-MM-DD. Defaults to today. */
  date?: string;
  /** CHANGELOG entry body. A deterministic default is used when omitted. */
  notes?: string;
  /** Injectable clock (ms since epoch) for tests. */
  now?: number;
}

export interface HealReleaseResult {
  status: 'cut' | 'none';
  /** Why nothing was written, when status is 'none'. */
  reason?: string;
  version?: string;
  bump?: 'minor' | 'patch';
  payloadVersion?: string;
  artifactHash?: string;
  receiptFile?: string;
  receiptAt?: string;
  files?: string[];
}

/**
 * Applies the version bump, live receipt, release marker and live-proof page in
 * one converging commit. Fails closed unless the receipt proves the exact
 * artifact and corpus about to ship, and throws if the release gate would not
 * then report a no-op.
 */
export function healRelease(root: string, options: HealReleaseOptions): HealReleaseResult;

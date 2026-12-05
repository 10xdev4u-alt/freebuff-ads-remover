export interface PickLiveReceiptOptions {
  /** Receipts directory, relative to root. Defaults to 'receipts'. */
  receipts?: string;
  /** Output page, relative to root. Defaults to 'live-proof/index.html'. */
  out?: string;
}

export interface PickLiveReceiptResult {
  /** Absolute path of the written page. */
  out: string;
  /** Filename of the selected receipt. */
  file: string;
  /** The receipt object embedded in the page. */
  receipt: Record<string, unknown>;
}

/**
 * Publishes the newest passing, fresh live-e2e receipt to the live-proof page.
 * Throws when no receipt qualifies.
 */
export function pickLiveReceipt(root: string, options?: PickLiveReceiptOptions): PickLiveReceiptResult;

export type ReceiptTimestamp = string | null | undefined;

export const RECEIPT_MAX_AGE_MS: number;
export const RECEIPT_MAX_FUTURE_MS: number;

export function receiptAgeMs(at: ReceiptTimestamp, now?: number): number;
export function isFreshReceipt(at: ReceiptTimestamp, now?: number): boolean;

/**
 * Pass `at` for wrapper-shaped items (the ledger reads `{ file, ok, value }`);
 * the default reads `item.at`.
 */
export function orderByReceiptTime<T>(
  items: readonly T[],
  at?: (item: T) => ReceiptTimestamp,
): Array<{ item: T; t: number }>;

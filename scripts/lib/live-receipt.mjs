// Receipt freshness rules shared by the live-proof publisher and the ledger
// gate, so a stale receipt cannot be published as proof and then rejected by
// the very gate that is supposed to trust the page.
export const RECEIPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// NaN for a missing or unparseable timestamp, so a freshness check cannot be
// skipped by omitting or garbling the field.
export function receiptAgeMs(at, now = Date.now()) {
  const t = Date.parse(at);
  return Number.isFinite(t) ? now - t : NaN;
}

export function isFreshReceipt(at, now = Date.now()) {
  const age = receiptAgeMs(at, now);
  return Number.isFinite(age) && age <= RECEIPT_MAX_AGE_MS;
}

// Receipt freshness rules shared by the live-proof publisher and the ledger
// gate, so a stale receipt cannot be published as proof and then rejected by
// the very gate that is supposed to trust the page.
export const RECEIPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Clock-skew allowance shared with release-gate and check-runtime-load: a
// receipt a few minutes ahead is drift, not forgery. Without a lower bound a
// negative age satisfies the upper bound forever, so a future timestamp would
// publish as proof while the gate rejects the same file.
export const RECEIPT_MAX_FUTURE_MS = 5 * 60 * 1000;

// NaN for a missing or unparseable timestamp, so a freshness check cannot be
// skipped by omitting or garbling the field.
export function receiptAgeMs(at, now = Date.now()) {
  const t = Date.parse(at);
  return Number.isFinite(t) ? now - t : NaN;
}

export function isFreshReceipt(at, now = Date.now()) {
  const age = receiptAgeMs(at, now);
  return Number.isFinite(age) && age <= RECEIPT_MAX_AGE_MS && age >= -RECEIPT_MAX_FUTURE_MS;
}

/**
 * Orders receipt-like items newest-first by the parsed instant.
 *
 * ISO-8601 strings do not compare lexically once a file carries a UTC offset
 * (`10:00+02:00` is 08:00Z) or a different fractional-second precision
 * (`…00Z` sorts after `…00.500Z`). Every "newest receipt" choice must therefore
 * parse the field instead of sorting the string. Items whose timestamp does not
 * parse sort last: they are invalid, and the callers reject them rather than
 * trusting the order.
 */
export function orderByReceiptTime(items, at = (item) => item?.at) {
  return items
    .map((item) => ({ item, t: Date.parse(at(item)) }))
    .sort((a, b) => {
      const aValid = Number.isFinite(a.t);
      const bValid = Number.isFinite(b.t);
      if (!aValid || !bValid) return aValid ? -1 : bValid ? 1 : 0;
      return b.t - a.t;
    });
}

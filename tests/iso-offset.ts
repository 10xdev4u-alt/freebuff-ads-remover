/**
 * Formats an instant with a fixed UTC offset, e.g. `2026-12-06T10:00:00+02:00`.
 *
 * Receipts written by the E2E harness always use `toISOString()` (Z), but the
 * `at` field is ISO-8601 and a hand-edited or differently-produced file can
 * carry an offset. Those strings do not compare lexically against a Z string,
 * which is the case the newest-receipt selector has to survive. Shared so every
 * test plants the same shape instead of re-deriving it.
 */
export function isoWithOffset(ms: number, offsetHours: number): string {
  const sign = offsetHours < 0 ? '-' : '+';
  const hours = String(Math.abs(offsetHours)).padStart(2, '0');
  const wall = new Date(ms + offsetHours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, '');
  return `${wall}${sign}${hours}:00`;
}

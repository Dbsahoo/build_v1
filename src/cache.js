// Shared cache rule for daily candles: a file is usable if it was written today (IST) and, once the NSE session has
// finished (15:45 IST), only if it was written after that. Otherwise an after-close scan would reuse a half-finished bar.

const IST = 19800000, day = (t) => new Date(t + IST).toISOString().slice(0, 10);
// fetchedAt: when the data was stored (ms). null/undefined means nothing is stored.
export function cacheFresh(fetchedAt, now = Date.now()) {
  if (!Number.isFinite(fetchedAt)) return false;
  const m = fetchedAt;
  if (day(m) !== day(now)) return false;
  const close = Date.parse(day(now) + "T15:45:00Z") - IST; // 15:45 IST today, as an instant
  return !(now >= close && m < close);
}

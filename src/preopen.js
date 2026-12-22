// Pre-open panel: what Asia and the US did, and a plain read of where NSE is likely to open.
// Informational only. Nothing here feeds the scanner, the strategies or paper trading.
//
// Evidence (490 sessions, Dec 2024 - Dec 2026): a blend of the S&P 500's last night change and the
// Asian opening gaps matched the direction of Nifty's opening gap about 67% of the time (correlation +0.53),
// but it did NOT predict the direction of the day after the open (correlation -0.17).
const HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

export const ASIA = [["^N225", "Nikkei 225", "Japan"], ["^HSI", "Hang Seng", "Hong Kong"], ["^KS11", "KOSPI", "South Korea"]];
export const US = [["^GSPC", "S&P 500", "US"], ["^IXIC", "Nasdaq", "US"], ["^VIX", "US VIX", "US fear gauge"]];
export const CONTEXT = [["CL=F", "Crude oil", "futures"], ["GC=F", "Gold", "futures"], ["INR=X", "USD/INR", "rupee"], ["DX-Y.NYB", "Dollar index", "DXY"]];
export const THRESHOLD = 0.3; // % - below this the blend is too small to call a direction

const pct = (a, b) => (a && b ? +((a / b - 1) * 100).toFixed(2) : null);

// Turn a Yahoo daily chart response into the numbers the panel needs. `now` is unix seconds.
export function summarise(json, now = Date.now() / 1000) {
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error(json?.chart?.error?.description ?? "no data");
  const q = r.indicators.quote[0], meta = r.meta ?? {}, per = meta.currentTradingPeriod?.regular;
  const bars = (r.timestamp ?? []).map((t, i) => ({ t, open: q.open[i], close: q.close[i] })).filter((b) => b.close != null);
  if (bars.length < 2) throw new Error("not enough bars");
  const last = bars.at(-1), prev = bars.at(-2);
  const live = per ? now >= per.start && now < per.end : false;           // exchange is trading right now
  const today = per ? last.t >= per.start - 3600 && last.t <= per.end : false; // last bar belongs to the current session
  const out = { price: +last.close.toFixed(2), live, asOf: new Date(last.t * 1000).toISOString() };
  if (today && last.open != null) out.gap = pct(last.open, prev.close);     // opening gap vs previous close
  out.change = pct(last.close, prev.close);                                 // latest vs previous close
  out.today = today;
  // The last COMPLETE session's move (for US markets that is last night, even if today's bar has begun).
  const done = today && live ? [bars.at(-2), bars.at(-3)] : [last, prev];
  out.lastClose = done[1] ? pct(done[0].close, done[1].close) : null;
  return out;
}

async function chart(sym, fetchFn = fetch) {
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetchFn(`https://${HOSTS[i % 2]}/v8/finance/chart/${encodeURIComponent(sym)}?range=7d&interval=1d`, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) { err = e; await new Promise((ok) => setTimeout(ok, 300 * (i + 1))); }
  }
  throw err;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// Blend: half the S&P 500's last completed session, half the average Asian opening gap.
export function signal({ sp, asia }) {
  const gaps = asia.filter((g) => g != null);
  const parts = [];
  if (sp != null) parts.push([0.5, sp]);
  if (gaps.length) parts.push([0.5, mean(gaps)]);
  if (!parts.length) return null;
  const w = parts.reduce((s, [x]) => s + x, 0);
  return +(parts.reduce((s, [x, v]) => s + x * v, 0) / w).toFixed(2);
}

export function reading(sig, { haveUS = true, asiaOpen = 0, usLive = false } = {}) {
  const partial = !haveUS || asiaOpen < 2 || usLive;
  if (sig == null) return { tone: "none", headline: "No overnight data available", detail: "The global feeds did not respond. Try again in a minute." };
  const mag = Math.abs(sig);
  const strength = mag >= 1 ? "strongly" : mag >= 0.6 ? "clearly" : "mildly";
  const tone = sig > THRESHOLD ? "up" : sig < -THRESHOLD ? "down" : "flat";
  const headline = tone === "up" ? `NSE is likely to open ${strength} higher`
    : tone === "down" ? `NSE is likely to open ${strength} lower`
    : "No clear lead for the NSE open";
  const detail = tone === "flat"
    ? `The global blend is ${sig > 0 ? "+" : ""}${sig}%, inside the ±${THRESHOLD}% band where the direction is a coin flip.`
    : `The global blend is ${sig > 0 ? "+" : ""}${sig}%. In the last two years a blend like this pointed the right way for the opening gap about 2 times in 3.`;
  return { tone, headline, detail, partial, note: !partial ? null : usLive ? "The US market is still trading, so its figure is provisional until it closes." : "Asian markets have not all opened yet (or a feed failed), so this read is partial." };
}

export async function preopen({ now = Date.now() / 1000, fetchFn = fetch } = {}) {
  const all = [...ASIA, ...US, ...CONTEXT];
  const got = await Promise.all(all.map(async ([sym, name, note]) => {
    try { return { sym, name, note, ...summarise(await chart(sym, fetchFn), now) }; }
    catch (e) { return { sym, name, note, error: e.message }; }
  }));
  const by = Object.fromEntries(got.map((g) => [g.sym, g]));
  const usLive = !!by["^GSPC"].live;
  const sp = (usLive ? by["^GSPC"].change : by["^GSPC"].lastClose) ?? null; // while the US trades, use its live move (provisional)
  const asia = ASIA.map(([s]) => by[s].gap ?? null);
  const sig = signal({ sp, asia });
  return {
    at: new Date(now * 1000).toISOString(),
    asia: ASIA.map(([s]) => by[s]), us: US.map(([s]) => by[s]), context: CONTEXT.map(([s]) => by[s]),
    signal: sig, usLive,
    read: reading(sig, { haveUS: sp != null, asiaOpen: asia.filter((g) => g != null).length, usLive }),
    caveats: [
      "Informational only. This does not change which paper trades are taken.",
      "It has a fair record on the opening gap direction (about 67%) but none on the direction of the day after the open.",
      "Yahoo data is delayed. GIFT Nifty futures, the best pre-open guide, are not available here: check them on NSE or your broker.",
    ],
  };
}

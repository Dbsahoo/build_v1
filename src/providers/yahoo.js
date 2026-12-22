// NSE market data from Yahoo Finance's public chart endpoint (no login, no API key).
// Stocks use the NSE listing (<SYMBOL>.NS); indices map to Yahoo's NSE index tickers.
// Research-grade data: it can lag or have gaps, so verify entries on your broker before trading.
// Orders and holdings need Kite, so those are unavailable from this provider.
import { cacheFresh } from "../cache.js";
import { getBars, putBars } from "../db.js";

const HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
const INDEX = { "NIFTY 50": "^NSEI", "NIFTY BANK": "^NSEBANK", "NIFTY 500": "^CRSLDX", "NIFTY 200": "^CNX200", "INDIA VIX": "^INDIAVIX" };
// NSE renamed/demerged these; Yahoo only lists the new tickers.
const RENAMED = { LTIM: "LTM", TATAMOTORS: "TMPV" };
const MAX_JUMP = 0.25; // NSE circuit limits are 20%; a bigger one-day move is an unadjusted split/demerger
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const yahooSymbol = (s) => INDEX[s] ?? `${RENAMED[s] ?? s}.NS`;

// Chart JSON -> ascending [{date,open,high,low,close,volume}] with IST calendar dates.
export function parseChart(json, symbol = "?") {
  const res = json?.chart?.result?.[0];
  if (!res?.timestamp) throw new Error(`${symbol}: ${json?.chart?.error?.description ?? "no data"}`);
  const q = res.indicators.quote[0], off = res.meta?.gmtoffset ?? 19800;
  const byDate = new Map();
  res.timestamp.forEach((t, i) => {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if ([o, h, l, c].some((x) => x == null || !(x > 0))) return; // Yahoo returns null bars on holidays/gaps
    const date = new Date((t + off) * 1000).toISOString().slice(0, 10);
    byDate.set(date, { date, open: o, high: h, low: l, close: c, volume: q.volume[i] ?? 0 });
  });
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  // Unadjusted split/demerger: keep only the clean segment after the latest break.
  let start = 0;
  for (let i = 1; i < bars.length; i++)
    if (Math.abs(bars[i].close / bars[i - 1].close - 1) > MAX_JUMP) start = i;
  return bars.slice(start);
}

export class YahooNSEProvider {
  name = "Yahoo Finance (NSE, delayed/research-grade)";
  constructor({ minIntervalMs = 150 } = {}) { Object.assign(this, { minIntervalMs, lastCall: 0 }); }
  async connect() { return this; }
  async close() {}
  async login() {} // no login needed

  async #fetch(symbol, range, interval = "1d", extra = "") {
    const y = encodeURIComponent(yahooSymbol(symbol));
    let err;
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = this.minIntervalMs - (Date.now() - this.lastCall);
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();
      try {
        const r = await fetch(`https://${HOSTS[attempt % 2]}/v8/finance/chart/${y}?range=${range}&interval=${interval}${extra}`,
          { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
        if (r.status === 404) throw Object.assign(new Error(`${symbol}: not found on Yahoo (${y})`), { fatal: true });
        if (!r.ok) throw new Error(`${symbol}: HTTP ${r.status}`);
        return await r.json();
      } catch (e) { if (e.fatal) throw e; err = e; await sleep(500 * (attempt + 1)); }
    }
    throw err;
  }

  // Raw chart JSON for any range/interval (used by the dashboard for quotes and intraday).
  async chart(symbol, range, interval = "1d", extra = "") { return this.#fetch(symbol, range, interval, extra); }

  async history(symbol, days = 400) {
    const key = symbol.replace(/ /g, "_").replace(/&/g, "and") + (days > 400 ? `.${days}` : ""), hit = getBars("yahoo_daily", key);
    if (hit && cacheFresh(hit.fetchedAt)) return hit.bars;
    const bars = parseChart(await this.#fetch(symbol, days > 730 ? "5y" : days > 365 ? "2y" : "1y"), symbol);
    if (!bars.length) throw new Error(`no candles for ${symbol}`);
    const out = bars.slice(-Math.ceil((days * 5) / 7));
    putBars("yahoo_daily", key, out);
    return out;
  }

  async ltp(symbols) {
    const out = {};
    for (const s of symbols) {
      try {
        const m = (await this.#fetch(s, "5d"))?.chart?.result?.[0]?.meta;
        if (m?.regularMarketPrice > 0) out[s] = m.regularMarketPrice;
      } catch { /* leave missing; the watcher reports ltp gaps */ }
    }
    return out;
  }

  async holdings() { return {}; } // Yahoo has no portfolio; skipping held-stock filtering
  placeOrder() { throw new Error("Orders need the Kite provider; Yahoo data is read-only."); }
}

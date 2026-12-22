// Intraday (5-minute) strategy library for NSE cash equities: causal signals, a backtest with costs,
// and a live signal scan. Decision support only. Every rule is a stated assumption and every result is historical.
//
// Causality: a signal on bar i uses only bars that had closed by the end of bar i. The trade is filled at the
// open of bar i+1, plus slippage. A bar that hits both stop and target is counted as a stop (conservative).
import { getBars, putBars } from "./db.js";
import { atr, ema, macd, rsi } from "./indicators.js";

// Minutes after midnight IST. Bars are labelled by their start time.
export const SESSION = { open: 555, orEnd: 570, entryFrom: 570, entryTo: 870, exitBy: 915 }; // 09:15, 09:30, 14:30, 15:15
export const SLIPPAGE = 0.0003;   // 0.03% adverse on every stop/EOD fill
export const MIN_RISK_PCT = 0.2;  // skip trades whose stop is closer than 0.2% of price (costs would dominate)
export const MAX_LEVERAGE = 5;    // typical intraday (MIS) leverage on large caps; caps position value
export const MAX_JUMP = 0.25;     // a bigger bar-to-bar move is an unadjusted split/demerger; skip that symbol
// Assumed intraday equity charges (NSE, Zerodha-style). Verify against your broker's contract note.
export const COSTS = { brokerage: 0.0003, brokerageCap: 20, stt_sell: 0.00025, txn: 0.0000297, sebi: 0.000001, stamp_buy: 0.00003, gst: 0.18 };

export function tradeCost(qty, buyPx, sellPx) {
  const bv = qty * buyPx, sv = qty * sellPx, brok = (v) => Math.min(COSTS.brokerageCap, COSTS.brokerage * v);
  const exch = (bv + sv) * COSTS.txn, sebi = (bv + sv) * COSTS.sebi;
  const gst = (brok(bv) + brok(sv) + exch + sebi) * COSTS.gst;
  return brok(bv) + brok(sv) + sv * COSTS.stt_sell + exch + sebi + gst + bv * COSTS.stamp_buy;
}

// Chart JSON -> ascending 5-minute bars inside the regular session (09:15-15:30 IST).
export function parseIntraday(json, symbol = "?") {
  const res = json?.chart?.result?.[0];
  if (!res?.timestamp) throw new Error(`${symbol}: ${json?.chart?.error?.description ?? "no intraday data"}`);
  const q = res.indicators.quote[0], off = res.meta?.gmtoffset ?? 19800, out = [];
  res.timestamp.forEach((t, i) => {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if ([o, h, l, c].some((x) => x == null || !(x > 0))) return;
    const iso = new Date((t + off) * 1000).toISOString(), min = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
    if (min < SESSION.open || min >= 930) return;
    out.push({ ts: t * 1000, date: iso.slice(0, 10), min, open: o, high: h, low: l, close: c, volume: q.volume[i] ?? 0 });
  });
  return out;
}

// Kite MCP gives ~2 years of 5-minute bars; Yahoo gives ~60 sessions. Both are cached per day.
export async function loadIntraday(prov, symbol, range = "60d") {
  if (typeof prov.intraday === "function") return prov.intraday(symbol, range === "60d" ? 500 : 30);
  const key = symbol.replace(/[^A-Za-z0-9]/g, "_"), hit = range === "60d" ? getBars("yahoo_intraday", key) : null;
  if (hit && new Date(hit.fetchedAt).toDateString() === new Date().toDateString()) return hit.bars;
  const bars = parseIntraday(await prov.chart(symbol, range, "5m"), symbol);
  if (range === "60d") putBars("yahoo_intraday", key, bars);
  return bars;
}

// Supertrend (ATR 10, multiplier 3) on the whole series, causal.
function supertrend(bars, n = 10, mult = 3) {
  const a = atr(bars, n), line = [], dir = [];
  let fu = 0, fl = 0, d = 1;
  bars.forEach((b, i) => {
    const mid = (b.high + b.low) / 2, bu = mid + mult * a[i], bl = mid - mult * a[i];
    if (i === 0) { fu = bu; fl = bl; }
    else {
      fu = bu < fu || bars[i - 1].close > fu ? bu : fu;
      fl = bl > fl || bars[i - 1].close < fl ? bl : fl;
      if (d === 1 && b.close < fl) d = -1;
      else if (d === -1 && b.close > fu) d = 1;
    }
    line.push(d === 1 ? fl : fu); dir.push(d);
  });
  return { line, dir };
}

// All indicators for one symbol. VWAP, opening range and previous-day levels reset each session.
export function features(bars) {
  const n = bars.length, o = bars.map((b) => b.open), h = bars.map((b) => b.high), l = bars.map((b) => b.low), c = bars.map((b) => b.close);
  const date = bars.map((b) => b.date), min = bars.map((b) => b.min), ts = bars.map((b) => b.ts);
  const m = macd(c), a = atr(bars, 14);
  const F = { n, o, h, l, c, date, min, ts, a, e9: ema(c, 9), e21: ema(c, 21), r: rsi(c, 14), mh: m.hist, st: supertrend(bars),
    adr: [], vwap: [], orh: [], orl: [], dayOpen: [], prevClose: [], prevHigh: [], prevLow: [], gapPct: [], bbMid: [], bbUp: [], bbLo: [], eod: new Array(n) };
  const ranges = []; let day = null, pv = 0, vol = 0, orHi = null, orLo = null, dOpen = null, dHi = -Infinity, dLo = Infinity, pc = null, ph = null, pl = null;
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    if (b.date !== day) {
      if (day !== null) { pc = c[i - 1]; ph = dHi; pl = dLo; ranges.push(dHi - dLo); }
      day = b.date; pv = 0; vol = 0; orHi = null; orLo = null; dOpen = b.open; dHi = -Infinity; dLo = Infinity;
    }
    F.adr.push(ranges.length >= 5 ? mean(ranges.slice(-10)) : null); // average daily range of the last 10 completed sessions
    pv += ((h[i] + l[i] + c[i]) / 3) * (b.volume || 0); vol += b.volume || 0;
    F.vwap.push(vol > 0 ? pv / vol : c[i]);
    dHi = Math.max(dHi, h[i]); dLo = Math.min(dLo, l[i]);
    if (b.min < SESSION.orEnd) { orHi = orHi == null ? h[i] : Math.max(orHi, h[i]); orLo = orLo == null ? l[i] : Math.min(orLo, l[i]); F.orh.push(null); F.orl.push(null); }
    else { F.orh.push(orHi); F.orl.push(orLo); }
    F.dayOpen.push(dOpen); F.prevClose.push(pc); F.prevHigh.push(ph); F.prevLow.push(pl); F.gapPct.push(pc ? dOpen / pc - 1 : null);
    if (i >= 19) {
      let s = 0, s2 = 0; for (let k = i - 19; k <= i; k++) { s += c[k]; s2 += c[k] * c[k]; }
      const mu = s / 20, sd = Math.sqrt(Math.max(s2 / 20 - mu * mu, 0));
      F.bbMid.push(mu); F.bbUp.push(mu + 2 * sd); F.bbLo.push(mu - 2 * sd);
    } else { F.bbMid.push(null); F.bbUp.push(null); F.bbLo.push(null); }
  }
  // Last bar of the same session that starts before the 15:15 square-off.
  let cur = null, lastIdx = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (date[i] !== cur) { cur = date[i]; lastIdx = -1; }
    if (lastIdx < 0 && min[i] < SESSION.exitBy) lastIdx = i;
    F.eod[i] = lastIdx;
  }
  return F;
}

// ---------------------------------------------------------------- strategy helpers
const inWin = (f, i, from = SESSION.entryFrom, to = SESSION.entryTo) => f.min[i] >= from && f.min[i] <= to;
const sameDay = (f, i, k) => k >= 0 && f.date[k] === f.date[i];
function span(f, i, k) { // low/high over the last k+1 bars, only if they are all in the same session
  if (!sameDay(f, i, i - k)) return null;
  let lo = Infinity, hi = -Infinity; for (let j = i - k; j <= i; j++) { lo = Math.min(lo, f.l[j]); hi = Math.max(hi, f.h[j]); }
  return { lo, hi };
}

// ---------------------------------------------------------------- strategies
// sig(f, i) returns null or { side, stop, rMult } (target = rMult x risk) or { side, stop, tgt } (absolute target).
export const STRATEGIES = [
  { id: "orb", name: "Opening range breakout", family: "Breakout",
    idea: "The first 15 minutes (09:15-09:30) set a high and low. A 5-minute close beyond the range before 11:00 is the signal. Stop at the opposite side of the range, target 2R.",
    sig(f, i) {
      if (!inWin(f, i, SESSION.entryFrom, 660) || f.orh[i] == null) return null;
      const p = i - 1;
      if (f.c[i] > f.orh[i] && f.c[p] <= f.orh[i]) return { side: "long", stop: f.orl[i], rMult: 2 };
      if (f.c[i] < f.orl[i] && f.c[p] >= f.orl[i]) return { side: "short", stop: f.orh[i], rMult: 2 };
      return null;
    } },
  { id: "prev_day_break", name: "Previous-day high/low break", family: "Breakout",
    idea: "Price closes through yesterday's high (or low) after 09:30. Stop 1 ATR from the entry, target 2R.",
    sig(f, i) {
      if (!inWin(f, i, SESSION.entryFrom, 840) || !sameDay(f, i, i - 1)) return null;
      const p = i - 1, c = f.c[i], a = f.a[i];
      if (f.prevHigh[i] != null && c > f.prevHigh[i] && f.c[p] <= f.prevHigh[i]) return { side: "long", stop: c - a, rMult: 2 };
      if (f.prevLow[i] != null && c < f.prevLow[i] && f.c[p] >= f.prevLow[i]) return { side: "short", stop: c + a, rMult: 2 };
      return null;
    } },
  { id: "vwap_reclaim", name: "VWAP reclaim", family: "Trend pullback",
    idea: "Price dipped below (or spiked above) VWAP within the last 6 bars, then closes back on the trend side of VWAP with the 9-EMA on the same side of the 21-EMA. Stop at the 6-bar extreme, target 2R.",
    sig(f, i) {
      if (!inWin(f, i)) return null;
      const s = span(f, i, 6); if (!s) return null;
      let dip = false, spike = false;
      for (let k = i - 6; k < i; k++) { if (f.l[k] < f.vwap[k]) dip = true; if (f.h[k] > f.vwap[k]) spike = true; }
      if (dip && f.c[i] > f.vwap[i] && f.e9[i] > f.e21[i]) return { side: "long", stop: s.lo, rMult: 2 };
      if (spike && f.c[i] < f.vwap[i] && f.e9[i] < f.e21[i]) return { side: "short", stop: s.hi, rMult: 2 };
      return null;
    } },
  { id: "ema21_pullback", name: "EMA-21 pullback in trend", family: "Trend pullback",
    idea: "In an uptrend (price above VWAP, 9-EMA above 21-EMA), the bar wicks down to the 21-EMA and closes back above it. Stop below the last 4 bars, target 2R.",
    sig(f, i) {
      if (!inWin(f, i)) return null;
      const s = span(f, i, 3); if (!s) return null;
      const c = f.c[i], e = f.e21[i];
      if (c > f.vwap[i] && f.e9[i] > e && f.l[i] <= e && c > e) return { side: "long", stop: s.lo, rMult: 2 };
      if (c < f.vwap[i] && f.e9[i] < e && f.h[i] >= e && c < e) return { side: "short", stop: s.hi, rMult: 2 };
      return null;
    } },
  { id: "ema_cross", name: "9/21 EMA crossover", family: "Momentum",
    idea: "The 9-EMA crosses the 21-EMA on the 5-minute chart, in the same direction as VWAP. Stop 1 ATR away, target 2R.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1)) return null;
      const p = i - 1, a = f.a[i], up = f.e9[i] > f.e21[i] && f.e9[p] <= f.e21[p], dn = f.e9[i] < f.e21[i] && f.e9[p] >= f.e21[p];
      if (up && f.c[i] > f.vwap[i]) return { side: "long", stop: f.c[i] - a, rMult: 2 };
      if (dn && f.c[i] < f.vwap[i]) return { side: "short", stop: f.c[i] + a, rMult: 2 };
      return null;
    } },
  { id: "macd_cross", name: "MACD histogram zero-cross", family: "Momentum",
    idea: "The MACD histogram (12, 26, 9) turns positive (or negative) and price is on the same side of VWAP. Stop 1 ATR away, target 2R.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1)) return null;
      const p = i - 1, a = f.a[i];
      if (f.mh[i] > 0 && f.mh[p] <= 0 && f.c[i] > f.vwap[i]) return { side: "long", stop: f.c[i] - a, rMult: 2 };
      if (f.mh[i] < 0 && f.mh[p] >= 0 && f.c[i] < f.vwap[i]) return { side: "short", stop: f.c[i] + a, rMult: 2 };
      return null;
    } },
  { id: "supertrend", name: "Supertrend flip (10, 3)", family: "Trend following",
    idea: "The supertrend (ATR 10 x 3) flips from down to up (or up to down). Stop at the supertrend line, target 2R.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1)) return null;
      const d = f.st.dir;
      if (d[i] === 1 && d[i - 1] === -1) return { side: "long", stop: f.st.line[i], rMult: 2 };
      if (d[i] === -1 && d[i - 1] === 1) return { side: "short", stop: f.st.line[i], rMult: 2 };
      return null;
    } },
  { id: "rsi_reversion", name: "RSI(14) 30/70 reversion to VWAP", family: "Mean reversion",
    idea: "RSI crosses back above 30 (or below 70). Target is VWAP, stop at the 4-bar extreme. Skipped if VWAP is not on the profit side of the entry.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1)) return null;
      const p = i - 1, s = span(f, i, 4); if (!s) return null;
      if (f.r[p] < 30 && f.r[i] >= 30 && f.vwap[i] > f.c[i]) return { side: "long", stop: s.lo, tgt: f.vwap[i] };
      if (f.r[p] > 70 && f.r[i] <= 70 && f.vwap[i] < f.c[i]) return { side: "short", stop: s.hi, tgt: f.vwap[i] };
      return null;
    } },
  { id: "bb_reversion", name: "Bollinger(20,2) reversion", family: "Mean reversion",
    idea: "A bar closes outside the lower (or upper) Bollinger band and the next bar closes back inside. Target is the middle band (20-bar mean), stop at the 2-bar extreme.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1) || f.bbLo[i] == null) return null;
      const p = i - 1, s = span(f, i, 2); if (!s) return null;
      if (f.bbLo[p] != null && f.c[p] < f.bbLo[p] && f.c[i] > f.bbLo[i]) return { side: "long", stop: s.lo, tgt: f.bbMid[i] };
      if (f.bbUp[p] != null && f.c[p] > f.bbUp[p] && f.c[i] < f.bbUp[i]) return { side: "short", stop: s.hi, tgt: f.bbMid[i] };
      return null;
    } },
  { id: "vwap_stretch", name: "VWAP stretch fade (2.5 ATR)", family: "Mean reversion",
    idea: "Price stretches 2.5 ATR away from VWAP and the bar closes back toward it. Fade the move: target VWAP, stop 1 ATR beyond the extreme.",
    sig(f, i) {
      if (!inWin(f, i) || !sameDay(f, i, i - 1)) return null;
      const p = i - 1, a = f.a[i], k = 2.5, c = f.c[i];
      if (c > f.vwap[i] + k * a && f.c[p] <= f.vwap[p] + k * f.a[p]) return { side: "short", stop: c + a, tgt: f.vwap[i] };
      if (c < f.vwap[i] - k * a && f.c[p] >= f.vwap[p] - k * f.a[p]) return { side: "long", stop: c - a, tgt: f.vwap[i] };
      return null;
    } },
  { id: "gap_fade", name: "Gap fade (gap > 1%)", family: "Gap",
    idea: "The stock gaps more than 1% and fails: between 09:30 and 10:30 it closes back through the opening range against the gap. Target is yesterday's close (gap fill), stop at the opposite side of the range.",
    sig(f, i) {
      if (!inWin(f, i, SESSION.entryFrom, 630) || !sameDay(f, i, i - 1) || f.gapPct[i] == null || f.orh[i] == null) return null;
      const p = i - 1, g = f.gapPct[i], c = f.c[i];
      if (g > 0.01 && c < f.orl[i] && f.c[p] >= f.orl[i]) return { side: "short", stop: f.orh[i], tgt: f.prevClose[i] };
      if (g < -0.01 && c > f.orh[i] && f.c[p] <= f.orh[i]) return { side: "long", stop: f.orl[i], tgt: f.prevClose[i] };
      return null;
    } },
];

// ---------------------------------------------------------------- trade simulation
// Fill at the open of bar `fill`. Stop and target are checked bar by bar; EOD exit at the 15:10 bar close.
export function simulate(f, fill, sig, minRiskPct = MIN_RISK_PCT) {
  const side = sig.side === "long" ? 1 : -1, e0 = f.o[fill], stop = sig.stop;
  if (!(side * (e0 - stop) > 0)) return null;                  // already through the stop
  const R = Math.abs(e0 - stop);
  if ((R / e0) * 100 < minRiskPct) return null;
  const tgt = sig.tgt ?? e0 + side * sig.rMult * R;
  if (!(side * (tgt - e0) > 0)) return null;                    // target not on the profit side
  const end = f.eod[fill]; if (end < fill) return null;
  const entryPx = side === 1 ? e0 * (1 + SLIPPAGE) : e0 * (1 - SLIPPAGE);
  const done = (k, px, reason) => {
    const exitPx = reason === "target" ? px : side === 1 ? px * (1 - SLIPPAGE) : px * (1 + SLIPPAGE);
    return { side: sig.side, symbol: null, date: f.date[fill], min: f.min[fill], entryTs: f.ts[fill], exitTs: f.ts[k],
      entryPx: +entryPx.toFixed(2), exitPx: +exitPx.toFixed(2), stop: +stop.toFixed(2), tgt: +tgt.toFixed(2), R: +R.toFixed(2),
      reason, bars: k - fill, exitIdx: k, exitMin: f.min[k] };
  };
  for (let k = fill; k <= end; k++) {
    const stopHit = side === 1 ? f.l[k] <= stop : f.h[k] >= stop, tgtHit = side === 1 ? f.h[k] >= tgt : f.l[k] <= tgt;
    if (k > fill) {
      if (side === 1 ? f.o[k] <= stop : f.o[k] >= stop) return done(k, f.o[k], "stop");
      if (side === 1 ? f.o[k] >= tgt : f.o[k] <= tgt) return done(k, f.o[k], "target");
    }
    if (stopHit) return done(k, stop, "stop");
    if (tgtHit) return done(k, tgt, "target");
  }
  return done(end, f.c[end], "eod");
}

// Net P&L for a trade at a given quantity (costs on both legs).
export function pnlFor(t, qty) {
  const dir = t.side === "long" ? 1 : -1, gross = qty * (t.exitPx - t.entryPx) * dir;
  const buyPx = dir === 1 ? t.entryPx : t.exitPx, sellPx = dir === 1 ? t.exitPx : t.entryPx;
  const cost = tradeCost(qty, buyPx, sellPx);
  return { gross, cost, net: gross - cost };
}

// Every signal for one strategy on one symbol. At most one trade per symbol per session.
export function collect(sym, f, st, opt = {}) {
  const out = [], days = new Set();
  let busyUntil = -1;
  for (let i = 1; i < f.n - 1; i++) {
    if (i <= busyUntil || days.has(f.date[i])) continue;
    let sig = st.sig(f, i); if (!sig) continue;
    if (opt.adjust) { sig = opt.adjust(sig, f, i); if (!sig) continue; }
    const t = simulate(f, i + 1, sig, opt.minRiskPct); if (!t) continue;
    t.symbol = sym; days.add(f.date[i]); busyUntil = t.exitIdx;
    out.push(t);
  }
  return out;
}

// Position-level replay under the risk rules: fixed % of current equity per trade, at most maxOpen open per strategy,
// position value capped at MAX_LEVERAGE x equity / maxOpen. Costs are deducted per trade.
function portfolio(trades, capital, riskPct, maxOpen) {
  let eq = capital; const taken = [], curve = [{ d: "", e: Math.round(capital) }];
  let open = []; let skipped = 0;
  const closeUpTo = (ts) => {
    const done = open.filter((o) => o.exitTs <= ts).sort((a, b) => a.exitTs - b.exitTs);
    for (const o of done) { eq += o.net; curve.push({ d: o.exitDate, e: Math.round(eq) }); }
    open = open.filter((o) => o.exitTs > ts);
  };
  for (const t of trades) {
    closeUpTo(t.entryTs);
    if (open.length >= maxOpen) { skipped++; continue; }
    let qty = Math.floor((eq * riskPct) / 100 / t.R);
    qty = Math.min(qty, Math.floor((eq * MAX_LEVERAGE) / maxOpen / t.entryPx));
    if (qty < 1) { skipped++; continue; }
    const p = pnlFor(t, qty), rec = { ...t, qty, gross: Math.round(p.gross), cost: Math.round(p.cost), net: p.net, exitDate: t.exitTs ? new Date(t.exitTs + 19800000).toISOString().slice(0, 10) : "" };
    open.push(rec); taken.push(rec);
  }
  closeUpTo(Infinity);
  let peak = capital, maxDD = 0, ddAt = "";
  for (const c of curve) { peak = Math.max(peak, c.e); const dd = (c.e / peak - 1) * 100; if (dd < maxDD) { maxDD = dd; ddAt = c.d; } }
  return { taken, eq, curve, skipped, maxDD, ddAt };
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sdOf = (a) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const HOURS = [[555, 600, "09:15-10:00"], [600, 660, "10:00-11:00"], [660, 750, "11:00-12:30"], [750, 870, "12:30-14:30"], [870, 930, "14:30-15:30"]];

function verdict(n, avgR, t, oosAvg) {
  if (n < 30) return { code: "thin", label: "Too few trades to judge" };
  if (!(avgR > 0)) return { code: "no-edge", label: "No edge after costs" };
  if (t < 2) return { code: "unproven", label: "Positive, not statistically clear" };
  if (!(oosAvg > 0)) return { code: "in-sample", label: "Positive in-sample only" };
  return { code: "edge", label: "Positive in both halves (still verify live)" };
}

export function summarise(st, trades, opt) {
  const sorted = [...trades].sort((a, b) => a.entryTs - b.entryTs);
  // Per-trade R (sizing ignores the position cap) so expectancy is comparable across strategies.
  for (const t of sorted) {
    const q = Math.max(1, Math.floor((opt.capital * opt.riskPct) / 100 / t.R)), p = pnlFor(t, q);
    t.netR = p.net / (q * t.R); t.grossR = p.gross / (q * t.R); t.hour = HOURS.findIndex(([a, b]) => t.min >= a && t.min < b);
  }
  const netR = sorted.map((t) => t.netR), grossR = sorted.map((t) => t.grossR), n = sorted.length;
  const avgR = mean(netR), sd = sdOf(netR), tstat = n > 1 && sd > 0 ? avgR / (sd / Math.sqrt(n)) : 0;
  const isT = sorted.filter((t) => t.date < opt.cutoff), oosT = sorted.filter((t) => t.date >= opt.cutoff);
  const port = portfolio(sorted, opt.capital, opt.riskPct, opt.maxOpen), tk = port.taken;
  const wins = tk.filter((t) => t.net > 0), losses = tk.filter((t) => t.net <= 0);
  const gw = wins.reduce((a, t) => a + t.net, 0), gl = Math.abs(losses.reduce((a, t) => a + t.net, 0));
  const byHour = HOURS.map(([, , lbl], k) => { const xs = sorted.filter((t) => t.hour === k); return { window: lbl, n: xs.length, avg_r: r2(mean(xs.map((t) => t.netR))) }; });
  const sym = {}; for (const t of sorted) { (sym[t.symbol] ??= { symbol: t.symbol, n: 0, sum_r: 0 }); sym[t.symbol].n++; sym[t.symbol].sum_r += t.netR; }
  const symRows = Object.values(sym).filter((x) => x.n >= 3).map((x) => ({ symbol: x.symbol, n: x.n, total_r: r1(x.sum_r), avg_r: r2(x.sum_r / x.n) })).sort((a, b) => b.total_r - a.total_r);
  const side = (s) => { const xs = sorted.filter((t) => t.side === s); return { n: xs.length, avg_r: r2(mean(xs.map((t) => t.netR))), win_pct: xs.length ? r1((xs.filter((t) => t.netR > 0).length / xs.length) * 100) : null }; };
  const oosAvg = mean(oosT.map((t) => t.netR)), v = verdict(n, avgR, tstat, oosAvg);
  const exits = { target: sorted.filter((t) => t.reason === "target").length, stop: sorted.filter((t) => t.reason === "stop").length, eod: sorted.filter((t) => t.reason === "eod").length };
  return {
    id: st.id, name: st.name, family: st.family, idea: st.idea, verdict: v,
    signals: n, taken: tk.length, skipped_by_limits: port.skipped,
    win_pct: n ? r1((netR.filter((x) => x > 0).length / n) * 100) : null,
    avg_r_gross: r2(mean(grossR)), avg_r_net: r2(avgR), cost_r: r2(mean(grossR) - avgR), t_stat: r2(tstat),
    avg_win_r: r2(mean(netR.filter((x) => x > 0))), avg_loss_r: r2(mean(netR.filter((x) => x <= 0))),
    expectancy_rs: tk.length ? Math.round(mean(tk.map((t) => t.net))) : 0,
    profit_factor: gl ? r2(gw / gl) : null, net_pnl: Math.round(port.eq - opt.capital), return_pct: r1((port.eq / opt.capital - 1) * 100),
    max_drawdown_pct: r1(port.maxDD), max_drawdown_at: port.ddAt,
    avg_minutes_held: r1(mean(sorted.map((t) => t.bars * 5))), exits,
    in_sample: { n: isT.length, avg_r: r2(mean(isT.map((t) => t.netR))) }, out_of_sample: { n: oosT.length, avg_r: r2(oosAvg) },
    by_side: { long: side("long"), short: side("short") }, by_hour: byHour,
    best_symbols: symRows.slice(0, 5), worst_symbols: symRows.slice(-5).reverse(),
    equity: port.curve, recent_trades: tk.slice(-25).reverse().map((t) => ({ symbol: t.symbol, side: t.side, date: t.date, time: `${String(Math.floor(t.min / 60)).padStart(2, "0")}:${String(t.min % 60).padStart(2, "0")}`,
      entry: t.entryPx, stop: t.stop, target: t.tgt, exit: t.exitPx, reason: t.reason, r: r2(t.netR), net: Math.round(t.net), qty: t.qty })),
  };
}

// Full analysis across the given symbols. Returns JSON for the Day Trading page.
export async function analyse(prov, symbols, { capital = 50000, riskPct = 1, maxOpen = 3, progress = () => {} } = {}) {
  const trades = Object.fromEntries(STRATEGIES.map((s) => [s.id, []])), used = [], dates = new Set(), skipped = [];
  for (let s = 0; s < symbols.length; s++) {
    const sym = symbols[s]; progress(s + 1, symbols.length);
    let raw; try { raw = await loadIntraday(prov, sym); } catch (e) { skipped.push(`${sym}: ${e.message}`); continue; }
    if (raw.length < 300) { skipped.push(`${sym}: only ${raw.length} bars`); continue; }
    let from = 0; for (let i = 1; i < raw.length; i++) if (Math.abs(raw[i].close / raw[i - 1].close - 1) > MAX_JUMP) from = i;
    if (from) { while (from < raw.length && raw[from].date === raw[from - 1].date) from++; raw = raw.slice(from); skipped.push(`${sym}: unadjusted split/demerger - used only bars after it`); }
    if (raw.length < 300) continue;
    const f = features(raw); used.push(sym); for (const b of raw) dates.add(b.date);
    for (const st of STRATEGIES) trades[st.id].push(...collect(sym, f, st));
  }
  const sessions = [...dates].sort(), cutoff = sessions[Math.floor(sessions.length * (2 / 3))] ?? "9999-12-31";
  const strategies = STRATEGIES.map((st) => summarise(st, trades[st.id], { capital, riskPct, maxOpen, cutoff }));
  const rank = { edge: 0, unproven: 1, "in-sample": 2, "no-edge": 3, thin: 4 };
  strategies.sort((a, b) => rank[a.verdict.code] - rank[b.verdict.code] || (b.avg_r_net ?? -9) - (a.avg_r_net ?? -9));
  return {
    generated_at: new Date().toISOString(), interval: "5m", source: prov.name ?? "5-minute NSE bars",
    period: { from: sessions[0] ?? null, to: sessions.at(-1) ?? null, sessions: sessions.length, out_of_sample_from: cutoff },
    symbols_used: used.length, symbols_skipped: skipped, capital, riskPct, maxOpen,
    costs_per_side: `brokerage ${COSTS.brokerage * 100}% capped Rs ${COSTS.brokerageCap}; STT ${COSTS.stt_sell * 100}% on sell; slippage ${SLIPPAGE * 100}% per fill`,
    strategies,
    caveats: [
      `${sessions.length} sessions of 5-minute history from ${prov.name ?? "the data source"}. ${sessions.length < 150 ? "That is a small sample, so " : ""}A t-stat under 2 means the result may be noise. The last third of sessions is held out as an out-of-sample check.`,
      "Universe is the current liquid list (survivorship bias): stocks that failed earlier are not included.",
      "Signals use completed bars only. Fills are at the next bar's open plus 0.03% slippage. If a bar hits both stop and target, the stop is taken (conservative).",
      `One trade per symbol per strategy per session. At most ${maxOpen} open positions per strategy. Equity compounds on ${riskPct}% risk per trade.`,
      "Not modelled: halts, circuit limits, order rejections, large-order impact, news, latency, and borrowing limits on short sales. Check your broker's MIS rules.",
      "Past intraday results do not predict future ones. Decision support only, not investment advice.",
    ],
  };
}

// Live scan: last completed 5-minute bar of each symbol, with signals from every strategy.
export async function liveScan(prov, symbols, { capital = 50000, riskPct = 1, now = Date.now() } = {}) {
  const signals = [], failed = []; let session = null;
  for (const sym of symbols) {
    let bars; try { bars = typeof prov.intraday === "function" ? (await prov.intraday(sym, 30)).slice(-600) : parseIntraday(await prov.chart(sym, "5d", "5m"), sym); } catch { failed.push(sym); continue; }
    if (bars.length < 60) { failed.push(sym); continue; }
    let j = bars.length - 1; while (j > 0 && bars[j].ts + 300000 > now) j--; // skip the bar still forming
    const f = features(bars); session = bars[j].date;
    for (const st of STRATEGIES) {
      const sig = st.sig(f, j); if (!sig) continue;
      const dir = sig.side === "long" ? 1 : -1, px = f.c[j], stop = sig.stop, R = Math.abs(px - stop);
      if (!(dir * (px - stop) > 0) || (R / px) * 100 < MIN_RISK_PCT) continue;
      const tgt = sig.tgt ?? px + dir * sig.rMult * R;
      if (!(dir * (tgt - px) > 0)) continue;
      const qty = Math.floor((capital * riskPct) / 100 / R);
      signals.push({ symbol: sym, strategy: st.id, name: st.name, family: st.family, side: sig.side, signal_time: `${String(Math.floor(f.min[j] / 60)).padStart(2, "0")}:${String(f.min[j] % 60).padStart(2, "0")}`,
        session: f.date[j], last_close: r2(px), vwap: r2(f.vwap[j]), stop: r2(stop), target: r2(tgt), risk_per_share: r2(R), r_to_target: r2(Math.abs(tgt - px) / R), qty: Math.max(qty, 0) });
    }
  }
  signals.sort((a, b) => b.r_to_target - a.r_to_target);
  return { as_of: new Date(now).toISOString(), session, signals, scanned: symbols.length - failed.length, failed,
    note: `Signals are on the last completed 5-minute bar, filled at the next bar's open. Prices come from ${prov.name ?? "the selected data source"}; Yahoo data is delayed. Not a recommendation.` };
}

export const intradaySymbols = (report, universe, minTurnover) => {
  if (report?.candidates?.length) return report.candidates.filter((c) => (c.metrics?.turnover ?? 0) >= minTurnover).sort((a, b) => b.metrics.turnover - a.metrics.turnover).map((c) => c.symbol);
  return Object.keys(universe);
};

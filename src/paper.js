// Paper trading: fake money, real prices. Nothing here can place an order.
//  - Intraday book: up to 5 trades a day from the 11 intraday strategies, same signals and fill rules as the backtest.
//  - Swing book: up to 10 trades a month from the swing scanner's candidates that pass every mandatory filter.
// State lives in the SQLite database (data/algotradebot.db). The tick functions are pure (state + bars + clock in, state out) so a past
// session can be replayed through them in tests.
import { getResult, loadPaper, savePaper } from "./db.js";
import { defaultConfig } from "./config.js";
import { dropPartialBar } from "./engine.js";
import { loadUniverse } from "./universe.js";
import { MAX_LEVERAGE, MIN_RISK_PCT, SESSION, SLIPPAGE, STRATEGIES, features, parseIntraday, pnlFor } from "./intraday.js";

// sameSidePerDay: at most this many longs (or shorts) a day, so five trades are not one bet.
// *MaxPerTrade: rupee cap on one position; 0 = automatic (intraday: equity x leverage / trades per day; swing: 20% of equity).
export const LIMITS = { intradayPerDay: 5, perStrategyPerDay: 2, sameSidePerDay: 3, intradayMaxPerTrade: 0, swingPerMonth: 10, swingMaxPerTrade: 0 };
// Everything the dashboard may change: [min, max, whole number?, label].
export const CONFIG = {
  capital: [10000, 1e8, false, "Starting capital per book (₹)"], riskPct: [0.1, 5, false, "Risk per trade (%)"],
  intradayPerDay: [0, 20, true, "Intraday trades per day"], perStrategyPerDay: [1, 20, true, "Auto picks: max trades per strategy per day"],
  sameSidePerDay: [1, 20, true, "Auto picks: max trades in one direction per day (yours count too)"], intradayMaxPerTrade: [0, 1e8, false, "Max intraday position (₹, 0 = auto)"],
  swingPerMonth: [0, 50, true, "Swing trades per month"], swingMaxPerTrade: [0, 1e8, false, "Max swing position (₹, 0 = auto)"],
};
export const SWING = { entryDays: 5, maxHold: 30, cost: 0.003, minScore: 60 }; // cost = flat round trip, same as the backtest
const IST = 19800000, BAR = 300000, SETTLE = 30000;

// Most recent weekday session whose daily bar is final (today only once it is after 15:45 IST).
export function lastCompleteSession(now) {
  let t = now; const ok = (x) => ![0, 6].includes(istDow(x));
  if (!(ok(t) && istMin(t) >= 15 * 60 + 45)) { do t -= 864e5; while (!ok(t)); }
  return istDate(t);
}
const istDow = (t) => new Date(t + IST).getUTCDay();
export const istDate = (t) => new Date(t + IST).toISOString().slice(0, 10);
export const istMin = (t) => { const d = new Date(t + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const r2 = (x) => Math.round(x * 100) / 100;
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
export const lims = (st) => ({ ...LIMITS, ...st.limits });
const autoOn = (st, book) => st.auto?.[book] !== false;
const weekday = (t) => { const d = istDow(t); return d >= 1 && d <= 5; };
const num = (v, lo, hi, name, whole = false) => { const n = Number(v); if (v === "" || v == null || !Number.isFinite(n) || n < lo || n > hi || (whole && !Number.isInteger(n))) throw bad(`${name} must be ${whole ? "a whole number" : "a number"} from ${lo} to ${hi}`); return n; };
export const SYMBOL = /^[A-Z0-9&-]{1,20}$/;

// First session the books may trade: today if it is a weekday before the open, else the next weekday.
export function firstSession(now) {
  let t = now; const dow = istDow(t);
  if (!(dow >= 1 && dow <= 5 && istMin(t) < SESSION.open)) { do t += 864e5; while ([0, 6].includes(istDow(t))); }
  return istDate(t);
}

export const newState = (capital, riskPct, now = Date.now()) => ({ version: 1, enabled: true, createdAt: new Date(now).toISOString(), startDate: firstSession(now),
  capital, riskPct, limits: { ...LIMITS }, auto: { intraday: true, swing: true }, intraday: { cursor: {}, open: [], closed: [] }, swing: { pending: [], open: [], closed: [], cancelled: [], lastEod: null }, log: [], last: {} });

// Saves the books to SQLite (default database, or another one passed in: tests use an in-memory one).
export class PaperStore {
  constructor(d) { this.d = d; }
  load() { return loadPaper(this.d); }
  save(st) { savePaper(st, this.d); }
}
const note = (st, now, kind, msg) => { st.log.push({ t: new Date(now).toISOString(), kind, msg }); if (st.log.length > 300) st.log.splice(0, st.log.length - 300); };
const equity = (st, book) => st.capital + sum(book.closed, (t) => t.net);

// Position sizes. Risk sizing first, then the rupee cap (never above the 5x intraday leverage, never above equity for swing).
function intradayQty(st, lim, eq, R, px) {
  const cap = lim.intradayMaxPerTrade > 0 ? Math.min(lim.intradayMaxPerTrade, eq * MAX_LEVERAGE) : (eq * MAX_LEVERAGE) / Math.max(1, lim.intradayPerDay);
  return Math.min(Math.floor((eq * st.riskPct) / 100 / R), Math.floor(cap / px));
}
function swingQty(st, lim, eq, rps, px, cfg) {
  const cap = lim.swingMaxPerTrade > 0 ? Math.min(lim.swingMaxPerTrade, eq) : (eq * cfg.maxPositionPct) / 100;
  return Math.floor(Math.min((eq * st.riskPct) / 100 / rps, cap / px));
}

// Change capital, risk or limits from the dashboard. Validates everything before changing anything.
export function configure(st, patch, now) {
  const next = {};
  for (const [k, v] of Object.entries(patch ?? {})) { const c = CONFIG[k]; if (!c) throw bad(`unknown setting: ${k}`); next[k] = num(v, c[0], c[1], c[3], c[2]); }
  const changes = [];
  for (const [k, n] of Object.entries(next)) {
    const top = k === "capital" || k === "riskPct", cur = top ? st[k] : lims(st)[k];
    if (cur === n) continue;
    if (top) st[k] = n; else st.limits[k] = n;
    changes.push(`${CONFIG[k][3]} ${cur} → ${n}`);
  }
  if (changes.length) note(st, now, "system", `Settings changed: ${changes.join("; ")}`);
  return changes;
}
export function setAuto(st, book, on, now) {
  if (!["intraday", "swing"].includes(book)) throw bad("book must be intraday or swing");
  st.auto = { intraday: true, swing: true, ...st.auto, [book]: !!on };
  note(st, now, "system", `Auto ${book} trading switched ${on ? "on" : "off"}${on ? "" : " (open positions are still managed to their stop, target or close)"}`);
}

function closeIntraday(st, p, px, reason, ts, log) {
  const long = p.side === "long", exitPx = r2(reason === "target" ? px : long ? px * (1 - SLIPPAGE) : px * (1 + SLIPPAGE));
  const pl = pnlFor({ side: p.side, entryPx: p.entryPx, exitPx }, p.qty), book = st.intraday;
  Object.assign(p, { exitPx, exitReason: reason, exitTs: ts, exitTime: new Date(ts).toISOString(), gross: r2(pl.gross), cost: r2(pl.cost), net: r2(pl.net), rMult: r2(pl.net / (p.qty * p.R)) });
  book.open.splice(book.open.indexOf(p), 1); book.closed.push(p);
  log(`${p.symbol} ${p.strategyName}: ${reason} at ${exitPx}, net ₹${p.net}`);
}
function closeSwing(st, p, px, reason, date, log) {
  const sw = st.swing, net = p.qty * (px - p.fill) - p.qty * p.fill * SWING.cost;
  Object.assign(p, { exitPx: r2(px), exitReason: reason, exitDate: date, net: r2(net), rMult: r2(net / (p.qty * p.rps)), held: p.held });
  sw.open.splice(sw.open.indexOf(p), 1); sw.closed.push(p);
  log(`${p.symbol}: ${reason} at ${p.exitPx}, net ₹${p.net}`);
}

// ------------------------------------------------------------------ your own trades (override the auto books)
// bar: the latest 5-minute bar for the symbol (its close is the price you trade at, plus slippage).
export function manualIntraday(st, { symbol, side, qty, stopPct = 0.5, rMult = 2, bar, now }) {
  const lim = lims(st), book = st.intraday, today = istDate(now), m = istMin(now), log = (x) => note(st, now, "intraday", x);
  if (!SYMBOL.test(symbol ?? "")) throw bad("enter an NSE symbol such as SBIN");
  if (!["long", "short"].includes(side)) throw bad("side must be long or short");
  const sp = num(stopPct, 0.1, 10, "Stop distance (%)"), rm = num(rMult, 0.5, 10, "Target (R multiple)");
  if (!weekday(now) || m < SESSION.open || m >= SESSION.exitBy - 15) throw bad("Intraday paper trades can be opened on weekdays from 09:15 to 15:00 IST");
  if (today < st.startDate) throw bad(`the paper books start on ${st.startDate}`);
  if (!bar || bar.date !== today) throw bad(`${symbol}: no price for today yet`);
  const todays = [...book.open, ...book.closed].filter((t) => t.date === today);
  if (todays.length >= lim.intradayPerDay) throw bad(`the daily limit of ${lim.intradayPerDay} intraday trades is reached; raise it in Paper settings to add more`);
  if (book.open.some((p) => p.symbol === symbol)) throw bad(`${symbol} already has an open intraday position`);
  const dir = side === "long" ? 1 : -1, e0 = bar.close, entryPx = r2(e0 * (1 + dir * SLIPPAGE)), stop = r2(e0 * (1 - (dir * sp) / 100)), R = Math.abs(e0 - stop), tgt = r2(e0 + dir * rm * R), eq = equity(st, book);
  const q = qty === "" || qty == null ? intradayQty(st, lim, eq, R, entryPx) : num(qty, 1, 1e7, "Quantity", true);
  if (q < 1) throw bad("the position is too small to size at this risk; enter a quantity");
  if (q * entryPx > eq * MAX_LEVERAGE) throw bad(`₹${Math.round(q * entryPx)} is more than ${MAX_LEVERAGE}x the book's equity`);
  const p = { id: `${symbol}-manual-${today}-${todays.length + 1}`, symbol, strategy: "manual", strategyName: "Manual (you)", family: "Manual", manual: true, side, date: today,
    signalTs: bar.ts, fillTs: bar.ts, entryTime: new Date(now).toISOString(), entryPx, stop, tgt, R, qty: q, lastTs: bar.ts, mark: e0 };
  book.open.push(p);
  log(`YOU ${side === "long" ? "BUY" : "SELL SHORT"} ${q} ${symbol} at ${entryPx}, stop ${stop}, target ${tgt}`);
  return p;
}
export function closeIntradayNow(st, id, { bar, now }) {
  const p = st.intraday.open.find((x) => x.id === id); if (!p) throw bad("that intraday position is not open");
  const px = bar && bar.date === p.date ? bar.close : p.mark;
  closeIntraday(st, p, px, "closed by you", now, (x) => note(st, now, "intraday", x));
  return p;
}
export function manualSwing(st, { symbol, qty, stopPct = 5, rMult = 2, px, sector = "", now }) {
  const lim = lims(st), sw = st.swing, cfg = defaultConfig(), today = istDate(now), m = istMin(now), log = (x) => note(st, now, "swing", x);
  if (!SYMBOL.test(symbol ?? "")) throw bad("enter an NSE symbol such as SBIN");
  const sp = num(stopPct, 0.5, 30, "Stop distance (%)"), rm = num(rMult, 0.5, 10, "Target (R multiple)");
  if (!weekday(now) || m < SESSION.open || m >= 15 * 60 + 30) throw bad("Swing paper buys can be made on weekdays from 09:15 to 15:30 IST");
  if (today < st.startDate) throw bad(`the paper books start on ${st.startDate}`);
  if (!(px > 0)) throw bad(`${symbol}: no current price`);
  const month = today.slice(0, 7), used = [...sw.open, ...sw.closed].filter((p) => p.fillDate.startsWith(month)).length + sw.pending.length;
  if (used >= lim.swingPerMonth) throw bad(`the monthly limit of ${lim.swingPerMonth} swing trades is reached; raise it in Paper settings to add more`);
  if ([...sw.pending, ...sw.open].some((x) => x.symbol === symbol)) throw bad(`${symbol} is already held or has a waiting order`);
  const fill = r2(px), stop = r2(px * (1 - sp / 100)), rps = fill - stop, target = r2(fill + rm * rps), eq = equity(st, sw);
  const q = qty === "" || qty == null ? swingQty(st, lim, eq, rps, fill, cfg) : num(qty, 1, 1e7, "Quantity", true);
  if (q < 1) throw bad("the position is too small to size at this risk; enter a quantity");
  const inUse = sum(sw.open, (x) => x.qty * x.fill);
  if (inUse + q * fill > eq) throw bad(`not enough paper cash: ₹${Math.round(eq - inUse)} free, this needs ₹${Math.round(q * fill)}`);
  const p = { id: `${symbol}-manual-${today}`, symbol, sector, setup: "Manual", score: null, manual: true, plan: { entry: fill, stop, target, max_chase_price: fill, rr: rm },
    fill, fillDate: today, qty: q, rps, held: 0, lastDate: today, mark: fill, placedDate: today };
  sw.open.push(p);
  log(`YOU BUY ${q} ${symbol} at ${fill}, stop ${stop}, target ${target}`);
  return p;
}
export function closeSwingNow(st, id, { px, now }) {
  const p = st.swing.open.find((x) => x.id === id); if (!p) throw bad("that swing position is not open");
  closeSwing(st, p, px > 0 ? px : p.mark, "sold by you", istDate(now), (x) => note(st, now, "swing", x));
  return p;
}
export function cancelSwingOrder(st, id, now) {
  const sw = st.swing, o = sw.pending.find((x) => x.id === id); if (!o) throw bad("that order is not waiting");
  sw.pending.splice(sw.pending.indexOf(o), 1); sw.cancelled.push({ ...o, why: "cancelled by you", date: istDate(now) });
  note(st, now, "swing", `${o.symbol}: order cancelled by you`);
  return o;
}

// ------------------------------------------------------------------ intraday
// barsBy: { SYMBOL: [5-minute bars, the last one may still be forming] }. Decisions use completed bars only; the
// entry is filled at the open of the bar after the signal bar, as in the backtest.
// order: symbols from most to least liquid. It breaks ties between equal strategy ranks (liquid stocks fill and cost less).
export function intradayTick(st, barsBy, now, { rank = {}, only = null, order = [] } = {}) {
  const lim = lims(st), book = st.intraday, today = istDate(now), ev = [], pos = Object.fromEntries(order.map((s, i) => [s, i])), sideCap = lim.sameSidePerDay;
  if (today < st.startDate) return ev;
  let feed = 0; for (const b of Object.values(barsBy)) if (b.length) feed = Math.max(feed, b.at(-1).ts);
  const done = {}; for (const [s, bars] of Object.entries(barsBy)) done[s] = bars.length && bars.at(-1).ts + BAR > now - SETTLE ? bars.length - 1 : bars.length;
  const log = (m) => { ev.push(m); note(st, now, "intraday", m); };

  const close = (p, px, reason, b) => closeIntraday(st, p, px, reason, b.ts, log);
  const walk = () => { // advance open positions through newly completed bars
    for (const p of [...book.open]) {
      const bars = barsBy[p.symbol]; if (!bars) continue;
      const long = p.side === "long";
      for (let k = 0; k < done[p.symbol]; k++) {
        const b = bars[k]; if (b.ts < p.fillTs || b.ts <= p.lastTs) continue;
        let exit = null;
        if (b.date !== p.date) exit = [p.mark, "eod", { ts: p.lastTs || b.ts }];    // missed the close: leave at the last price we saw
        else {
          if (b.ts > p.fillTs) { // gap through a level at the open
            if (long ? b.open <= p.stop : b.open >= p.stop) exit = [b.open, "stop"]; else if (long ? b.open >= p.tgt : b.open <= p.tgt) exit = [b.open, "target"];
          }
          if (!exit && (long ? b.low <= p.stop : b.high >= p.stop)) exit = [p.stop, "stop"];     // a bar touching both counts as the stop
          else if (!exit && (long ? b.high >= p.tgt : b.low <= p.tgt)) exit = [p.tgt, "target"];
          if (!exit && b.min >= SESSION.exitBy - 5) exit = [b.close, "eod"];
        }
        p.lastTs = b.ts; p.mark = b.close;
        if (exit) { close(p, exit[0], exit[1], exit[2] ?? b); break; }
      }
    }
  };
  walk();

  // New signals on bars completed since this symbol's cursor.
  const cands = [];
  for (const [s, bars] of Object.entries(barsBy)) {
    const n = done[s]; if (n < 30) continue;
    const f = features(bars.slice(0, n)), cur = book.cursor[s] ?? 0;
    for (let i = 1; i < n; i++) {
      if (bars[i].ts <= cur) continue;
      const fb = bars[i + 1]; if (!fb) break;                 // the next bar has not started yet: look again next tick
      book.cursor[s] = bars[i].ts;
      if (bars[i].date !== today || fb.date !== today || fb.ts < feed - 10 * 60000 || now - fb.ts > 30 * 60000) continue; // old, or too stale to act on
      for (const st2 of STRATEGIES) { if (only && !only.includes(st2.id)) continue; const sig = st2.sig(f, i); if (sig) cands.push({ s, strat: st2, sig, fb, sigTs: bars[i].ts }); }
    }
  }
  if (!autoOn(st, "intraday")) cands.length = 0; // auto trading off: still manage open positions, take nothing new
  cands.sort((a, b) => a.fb.ts - b.fb.ts || (rank[a.strat.id] ?? 99) - (rank[b.strat.id] ?? 99) || (pos[a.s] ?? 999) - (pos[b.s] ?? 999) || a.s.localeCompare(b.s));
  for (const c of cands) {
    const todays = [...book.open, ...book.closed].filter((t) => t.date === today);
    if (todays.length >= lim.intradayPerDay) break;
    if (todays.some((t) => t.symbol === c.s) || todays.filter((t) => t.strategy === c.strat.id).length >= lim.perStrategyPerDay) continue;
    if (todays.filter((t) => t.side === c.sig.side).length >= sideCap) continue; // already carrying the day's limit in this direction
    const side = c.sig.side === "long" ? 1 : -1, e0 = c.fb.open, stop = c.sig.stop;
    if (!(side * (e0 - stop) > 0)) continue;
    const R = Math.abs(e0 - stop); if ((R / e0) * 100 < MIN_RISK_PCT) continue;
    const tgt = c.sig.tgt ?? e0 + side * c.sig.rMult * R; if (!(side * (tgt - e0) > 0)) continue;
    const entryPx = r2(side === 1 ? e0 * (1 + SLIPPAGE) : e0 * (1 - SLIPPAGE)), eq = equity(st, book);
    const qty = intradayQty(st, lim, eq, R, entryPx); if (qty < 1) continue;
    book.open.push({ id: `${c.s}-${c.strat.id}-${today}`, symbol: c.s, strategy: c.strat.id, strategyName: c.strat.name, family: c.strat.family, side: c.sig.side, date: today,
      signalTs: c.sigTs, fillTs: c.fb.ts, entryTime: new Date(c.fb.ts).toISOString(), entryPx, stop, tgt, R, qty, lastTs: 0, mark: entryPx });
    log(`${c.sig.side === "long" ? "BUY" : "SELL SHORT"} ${qty} ${c.s} at ${entryPx} (${c.strat.name}), stop ${r2(stop)}, target ${r2(tgt)}`);
  }
  walk();
  for (const p of book.open) { const b = barsBy[p.symbol]; if (b?.length) p.mark = b.at(-1).close; }
  return ev;
}

// ------------------------------------------------------------------ swing
// report: the latest scan. barsOf(symbol): daily bars with any unfinished bar removed. Entries are buy-stop orders valid for
// 5 sessions; exits are stop, target, or 30 sessions, like the backtest. Costs are a flat 0.3% round trip.
export function swingTick(st, { report, barsOf, now }) {
  const sw = st.swing, cfg = defaultConfig(), today = istDate(now), month = today.slice(0, 7), ev = [];
  const log = (m) => { ev.push(m); note(st, now, "swing", m); };
  const eq = () => equity(st, sw);

  const lim = lims(st), closePos = (p, px, reason, date) => closeSwing(st, p, px, reason, date, log);
  const openPos = (o, fill, date) => {
    const rps = fill - o.plan.stop, e = eq(); if (!(rps > 0)) return null;
    const qty = swingQty(st, lim, e, rps, fill, cfg); if (qty < 1) return null;
    const p = { id: o.id, symbol: o.symbol, sector: o.sector, setup: o.setup, score: o.score, plan: o.plan, fill: r2(fill), fillDate: date, qty, rps, held: 0, lastDate: date, mark: fill, placedDate: o.placedDate };
    sw.open.push(p); log(`${o.symbol}: buy-stop triggered, bought ${qty} at ${p.fill} (stop ${o.plan.stop}, target ${o.plan.target})`); return p;
  };

  // 1. advance pending orders and open positions through daily bars they have not seen yet
  for (const o of [...sw.pending]) {
    const bars = barsOf(o.symbol); if (!bars) continue;
    for (const b of bars) {
      if (b.date <= o.lastDate) continue;
      o.lastDate = b.date; o.seen++;
      const cancel = (why) => { sw.pending.splice(sw.pending.indexOf(o), 1); sw.cancelled.push({ ...o, why, date: b.date }); log(`${o.symbol}: order cancelled (${why})`); };
      if (b.high >= o.plan.entry) {
        const fill = Math.max(b.open, o.plan.entry);
        if (fill > o.plan.max_chase_price) cancel("opened too far above the buy-stop"); else if (fill <= o.plan.stop) cancel("gapped below the stop");
        else { sw.pending.splice(sw.pending.indexOf(o), 1); const p = openPos(o, fill, b.date); if (!p) { sw.cancelled.push({ ...o, why: "position too small to size", date: b.date }); break; }
          if (b.low <= p.plan.stop) closePos(p, p.plan.stop, "stop", b.date); else p.mark = b.close; }
        break;
      }
      if (b.low <= o.plan.stop) { cancel("stop level hit before the buy-stop"); break; }
      if (o.seen >= SWING.entryDays) { cancel("not triggered in 5 sessions"); break; }
    }
  }
  for (const p of [...sw.open]) {
    const bars = barsOf(p.symbol); if (!bars) continue;
    for (const b of bars) {
      if (b.date <= p.lastDate) continue;
      p.lastDate = b.date; p.held++; p.mark = b.close;
      if (b.open <= p.plan.stop) closePos(p, b.open, "stop", b.date);
      else if (b.low <= p.plan.stop) closePos(p, p.plan.stop, "stop", b.date);
      else if (b.open >= p.plan.target) closePos(p, b.open, "target", b.date);
      else if (b.high >= p.plan.target) closePos(p, p.plan.target, "target", b.date);
      else if (p.held >= SWING.maxHold) closePos(p, b.close, "time", b.date);
      if (!sw.open.includes(p)) break;
    }
  }

  // 2. place new buy-stop orders from the fresh scan, best score first, up to the monthly allowance
  const fresh = lastCompleteSession(now);
  if (autoOn(st, "swing") && today >= st.startDate && report?.candidates) {
    const filled = [...sw.open, ...sw.closed].filter((p) => p.fillDate.startsWith(month)).length;
    let slots = lim.swingPerMonth - filled - sw.pending.length;
    const have = new Set([...sw.pending, ...sw.open].map((x) => x.symbol));
    const picks = report.candidates.filter((c) => (c.metrics?.last_date ?? "") >= fresh && !c.filters_failed.length && c.score >= SWING.minScore && c.plan?.rr >= cfg.minRR && !have.has(c.symbol)).sort((a, b) => b.score - a.score);
    for (const c of picks) {
      if (slots <= 0) { if (picks.length) log(`monthly limit of ${lim.swingPerMonth} swing trades reached for ${month}`); break; }
      const live = [...sw.pending, ...sw.open];
      if (live.length >= cfg.maxPositions || live.filter((x) => x.sector === c.sector).length >= cfg.maxSectorPositions) continue;
      const rps = c.plan.entry - c.plan.stop; if (!(rps > 0)) continue;
      const e = eq(), qty = swingQty(st, lim, e, rps, c.plan.entry, cfg); if (qty < 1) continue;
      if (sum(live, (x) => (x.qty ?? 0) * (x.fill ?? x.plan.entry)) + qty * c.plan.entry > (e * cfg.maxTotalExposurePct) / 100) continue;
      sw.pending.push({ id: `${c.symbol}-${today}`, symbol: c.symbol, sector: c.sector, setup: c.setup, score: c.score, qty, plan: { entry: c.plan.entry, stop: c.plan.stop, target: c.plan.target, max_chase_price: c.plan.max_chase_price, rr: c.plan.rr },
        placedDate: today, lastDate: c.metrics?.last_date ?? today, seen: 0, reasons: c.reasons ?? [] });
      slots--; log(`${c.symbol}: buy-stop placed at ${c.plan.entry} (${c.setup}, score ${c.score}), stop ${c.plan.stop}, target ${c.plan.target}`);
    }
  }
  return ev;
}

// ------------------------------------------------------------------ summary for the dashboard
const curveOf = (capital, trades, dateOf) => { let e = capital; return [{ d: "start", e }, ...[...trades].sort((a, b) => dateOf(a).localeCompare(dateOf(b))).map((t) => ({ d: dateOf(t), e: Math.round((e += t.net)) }))]; };
function statsOf(trades) {
  const w = trades.filter((t) => t.net > 0);
  return { n: trades.length, wins: w.length, win_pct: trades.length ? Math.round((w.length / trades.length) * 1000) / 10 : null, net: Math.round(sum(trades, (t) => t.net)),
    avg_r: trades.length ? r2(sum(trades, (t) => t.rMult) / trades.length) : null, cost: Math.round(sum(trades, (t) => t.cost ?? 0)) };
}
export function paperSummary(st, now = Date.now()) {
  if (!st) return null;
  const today = istDate(now), id = st.intraday, sw = st.swing, month = today.slice(0, 7);
  const unreal = (p) => { const dir = p.side === "long" ? 1 : -1; return p.qty * (p.mark - p.entryPx) * dir; };
  const todays = [...id.open, ...id.closed].filter((t) => t.date === today);
  const byStrat = Object.values([...id.closed].reduce((m, t) => { (m[t.strategy] ??= { id: t.strategy, name: t.strategyName, trades: [] }).trades.push(t); return m; }, {})).map((g) => ({ id: g.id, name: g.name, ...statsOf(g.trades) })).sort((a, b) => b.net - a.net);
  const byDay = Object.entries(id.closed.reduce((m, t) => ((m[t.date] ??= []).push(t), m), {})).map(([d, ts]) => ({ date: d, ...statsOf(ts) })).sort((a, b) => b.date.localeCompare(a.date));
  const swFilled = [...sw.open, ...sw.closed].filter((p) => p.fillDate.startsWith(month)).length;
  const swUnreal = (p) => p.qty * (p.mark - p.fill);
  const lim = lims(st);
  return { enabled: st.enabled, auto: { intraday: autoOn(st, "intraday"), swing: autoOn(st, "swing") }, startDate: st.startDate, started: today >= st.startDate, today, capital: st.capital, riskPct: st.riskPct, limits: lim, maxLeverage: MAX_LEVERAGE,
    config: Object.fromEntries(Object.entries(CONFIG).map(([k, [min, max, whole, label]]) => [k, { min, max, whole, label, value: k === "capital" || k === "riskPct" ? st[k] : lim[k] }])), last: st.last,
    intraday: { ...statsOf(id.closed), equity: Math.round(equity(st, id) + sum(id.open, unreal)), unrealised: Math.round(sum(id.open, unreal)), today: { count: todays.length, max: lim.intradayPerDay,
        byStrategy: todays.reduce((m, t) => ((m[t.strategy] = (m[t.strategy] ?? 0) + 1), m), {}) },
      open: id.open.map((p) => ({ ...p, unrealised: Math.round(unreal(p)) })), closed: [...id.closed].reverse().slice(0, 100), by_strategy: byStrat, by_day: byDay.slice(0, 30), curve: curveOf(st.capital, id.closed, (t) => t.date) },
    swing: { ...statsOf(sw.closed), equity: Math.round(equity(st, sw) + sum(sw.open, swUnreal)), unrealised: Math.round(sum(sw.open, swUnreal)), month: { key: month, used: swFilled + sw.pending.length, filled: swFilled, pending: sw.pending.length, max: lim.swingPerMonth },
      pending: sw.pending, open: sw.open.map((p) => ({ ...p, unrealised: Math.round(swUnreal(p)) })), closed: [...sw.closed].reverse().slice(0, 100), cancelled: sw.cancelled.slice(-20).reverse(), last_eod: sw.lastEod, curve: curveOf(st.capital, sw.closed, (t) => t.exitDate) },
    log: st.log.slice(-80).reverse() };
}

// ------------------------------------------------------------------ runner: decides when to tick
export class PaperRunner {
  // deps: prov (Yahoo), symbols() -> liquid symbols, getReport(), scanNow() -> Promise<boolean>, settings() -> {capital, riskPerTradePct}, rank() -> {strategy: rank}
  constructor({ prov, symbols, getReport, scanNow, settings, rank = () => ({}), store = new PaperStore(), now = () => Date.now() }) {
    Object.assign(this, { prov, symbols, getReport, scanNow, settings, rank, store, now }); this.busy = false; this.lastSlot = null; this.timer = null;
    this.st = this.store.load();
    if (!this.st) { const s = settings(); this.st = newState(s.capital, s.riskPerTradePct, now()); note(this.st, now(), "system", `Paper books created. First session ${this.st.startDate}. Capital ₹${s.capital} per book.`); this.save(); }
  }
  save() { this.store.save(this.st); }
  start() { this.timer = setInterval(() => this.loop().catch(() => {}), 20000); this.loop().catch(() => {}); return this; }
  stop() { clearInterval(this.timer); }
  summary() { return { ...paperSummary(this.st, this.now()), busy: this.busy }; }
  // Your own trades and settings. They wait for a running tick to finish so two writers never touch the books at once.
  async #lock(fn) {
    if (!this.st.enabled) throw bad("Paper trading is paused. Resume it first, or your position would not be managed.");
    for (const t0 = Date.now(); this.busy;) { if (Date.now() - t0 > 60000) throw bad("a paper tick is still running; try again"); await new Promise((ok) => setTimeout(ok, 200)); }
    this.busy = true; try { return await fn(); } finally { this.busy = false; this.save(); }
  }
  async #lastBar(symbol) { const bars = parseIntraday(await this.prov.chart(symbol, "1d", "5m"), symbol); return bars.at(-1) ?? null; }
  configure(patch) { const c = configure(this.st, patch, this.now()); this.save(); return c; }
  setAuto(book, on) { setAuto(this.st, book, on, this.now()); this.save(); }
  openIntraday(o) { const symbol = String(o.symbol ?? "").trim().toUpperCase(); if (!SYMBOL.test(symbol)) throw bad("enter an NSE symbol such as SBIN");
    return this.#lock(async () => manualIntraday(this.st, { ...o, symbol, bar: await this.#lastBar(symbol), now: this.now() })); }
  closeIntraday(id) { return this.#lock(async () => { const p = this.st.intraday.open.find((x) => x.id === id); if (!p) throw bad("that intraday position is not open");
    let bar = null; try { bar = await this.#lastBar(p.symbol); } catch { /* use the last price we saw */ } return closeIntradayNow(this.st, id, { bar, now: this.now() }); }); }
  openSwing(o) { const symbol = String(o.symbol ?? "").trim().toUpperCase(); if (!SYMBOL.test(symbol)) throw bad("enter an NSE symbol such as SBIN");
    return this.#lock(async () => { const bar = await this.#lastBar(symbol), sector = this.getReport()?.candidates?.find((c) => c.symbol === symbol)?.sector ?? "";
      if (!bar || bar.date !== istDate(this.now())) throw bad(`${symbol}: no price for today yet`); return manualSwing(this.st, { ...o, symbol, px: bar.close, sector, now: this.now() }); }); }
  closeSwing(id) { return this.#lock(async () => { const p = this.st.swing.open.find((x) => x.id === id); if (!p) throw bad("that swing position is not open");
    let px = null; try { px = (await this.#lastBar(p.symbol))?.close; } catch { /* use the last close we saw */ } return closeSwingNow(this.st, id, { px, now: this.now() }); }); }
  cancelSwing(id) { const o = cancelSwingOrder(this.st, id, this.now()); this.save(); return o; }
  setEnabled(on) { this.st.enabled = !!on; note(this.st, this.now(), "system", on ? "Paper trading switched on" : "Paper trading switched off"); this.save(); }
  reset() { const s = this.settings(), keep = { capital: this.st.capital, riskPct: this.st.riskPct, limits: this.st.limits, auto: this.st.auto };
    this.st = { ...newState(keep.capital ?? s.capital, keep.riskPct ?? s.riskPerTradePct, this.now()), limits: { ...LIMITS, ...keep.limits }, auto: { intraday: true, swing: true, ...keep.auto } }; this.lastSlot = null; note(this.st, this.now(), "system", `Paper books reset. First session ${this.st.startDate}.`); this.save(); }

  async loop() {
    if (!this.st.enabled || this.busy) return;
    const t = this.now(), dow = istDow(t), m = istMin(t), date = istDate(t);
    if (dow < 1 || dow > 5 || date < this.st.startDate) return;
    if (m >= SESSION.open + 1 && m <= 16 * 60) {
      const slot = Math.floor(t / BAR);
      if (slot !== this.lastSlot && t % BAR >= 40000) { this.lastSlot = slot; await this.run("intraday"); }
    }
    if (m >= 9 * 60 + 5 && m < 15 * 60 && this.st.swing.lastPre !== date) await this.run("swing-pre");
    if (m >= 15 * 60 + 50 && this.st.swing.lastEod !== date) await this.run("swing");
  }

  async run(kind) {
    if (this.busy) throw new Error("a paper tick is already running");
    this.busy = true; const t = this.now();
    try {
      if (kind === "intraday") await this.#intraday(t); else await this.#swing(t, kind === "swing-pre");
    } catch (e) { note(this.st, t, "error", `${kind} tick failed: ${e.message}`); }
    finally { this.busy = false; this.save(); }
  }

  async #intraday(t) {
    const syms = new Set([...this.symbols(), ...this.st.intraday.open.map((p) => p.symbol)]), barsBy = {}; let failed = 0;
    for (const s of syms) { try { barsBy[s] = parseIntraday(await this.prov.chart(s, "5d", "5m"), s); } catch { failed++; } } // always a live Yahoo pull: the Kite history cache is per day
    intradayTick(this.st, barsBy, this.now(), { rank: this.rank(), order: this.symbols() });
    let feed = 0; for (const b of Object.values(barsBy)) if (b.length) feed = Math.max(feed, b.at(-1).ts);
    this.st.last.intraday = { at: new Date(t).toISOString(), symbols: Object.keys(barsBy).length, failed, feed_bar: feed ? new Date(feed).toISOString() : null, feed_lag_min: feed ? Math.round(((t - feed) / 60000) * 10) / 10 : null };
  }

  async #swing(t, pre = false) {
    const date = istDate(t);
    if (!pre) { // after the close: rescan so plans use today's final bar
      const ran = await this.scanNow();
      if (ran === false) { note(this.st, t, "swing", "end-of-day scan postponed: another job is running"); return; }
    }
    const report = this.getReport(), cache = new Map();
    const barsOf = (sym) => cache.get(sym) ?? null;
    for (const sym of new Set([...this.st.swing.pending, ...this.st.swing.open].map((x) => x.symbol))) { try { cache.set(sym, dropPartialBar(await this.prov.history(sym, 400))); } catch { /* retry tomorrow */ } }
    swingTick(this.st, { report, barsOf, now: this.now() });
    if (pre) this.st.swing.lastPre = date; else this.st.swing.lastEod = date; this.st.last.swing = { at: new Date(t).toISOString(), report_at: report?.generated_at ?? null };
  }
}

// ------------------------------------------------------------------ wiring shared by the dashboard and the CLI
export function makeRunner({ prov, scanNow, settings, store, now }) {
  const cfg = defaultConfig();
  return new PaperRunner({ prov, scanNow, settings, store, now,
    getReport: () => getResult("report"),
    symbols: () => { const rep = getResult("report"); return (rep?.candidates?.length ? rep.candidates.filter((c) => (c.metrics?.turnover ?? 0) >= cfg.minMedianTurnover).sort((a, b) => b.metrics.turnover - a.metrics.turnover).map((c) => c.symbol) : Object.keys(loadUniverse())).slice(0, 40); },
    rank: () => { const r = {}; (getResult("intraday")?.strategies ?? []).slice().sort((a, b) => (b.avg_r_net ?? -9) - (a.avg_r_net ?? -9)).forEach((x, i) => (r[x.id] = i)); return r; } });
}

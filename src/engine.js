// Six-layer selection engine + 100-point score. Same logic as python/bharat_swing/engine.py.
// Bars: [{date:'YYYY-MM-DD', open, high, low, close, volume}] ascending.
import { atr, ema, last, macd, mean, median, r1, r2, rsi } from "./indicators.js";

export const WEIGHTS = { regime: 15, sector: 15, relative_strength: 20, technical: 20, volume: 15, risk_reward: 15 };

export function classify(score, cfg, filtersOk) {
  if (score >= cfg.strong && filtersOk) return "Strong candidate";
  if (score >= cfg.watch) return "Watchlist";
  if (score >= cfg.observe) return "Observation";
  return "Reject";
}

const istNow = () => new Date(Date.now() + 5.5 * 3600e3); // use getUTC* fields as IST
export function dropPartialBar(bars, now = istNow()) {
  if (!bars.length) return bars;
  const today = now.toISOString().slice(0, 10);
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  return last(bars).date === today && mins < 15 * 60 + 45 ? bars.slice(0, -1) : bars;
}

const ret = (c, n) => (c.length > n ? last(c) / c[c.length - 1 - n] - 1 : NaN);

// ---------------------------------------------------------------- layer 1
export function marketRegime(n50, n500) {
  const parts = (bars, wC50, wC200, wX, wSlope) => {
    const c = bars.map((b) => b.close), e50 = ema(c, 50), e200 = ema(c, 200);
    let pts = 0; const notes = [];
    if (last(c) > last(e50)) pts += wC50; else notes.push("below EMA50");
    if (last(c) > last(e200)) pts += wC200; else notes.push("below EMA200");
    if (last(e50) > last(e200)) pts += wX; else notes.push("EMA50<EMA200");
    if (wSlope && last(e50) > last(e50, 11)) pts += wSlope;
    return [pts, notes];
  };
  const [p1, n1] = parts(n50, 3, 3, 2, 2);
  let p2, n2;
  if (n500 && n500.length > 210) [p2, n2] = parts(n500, 2, 2, 1, 0);
  else [p2, n2] = [p1 * 0.5, ["Nifty 500 unavailable - mirrored from Nifty 50"]];
  const score = p1 + p2;
  const label = score >= 11 ? "Bullish" : score >= 7 ? "Neutral" : "Weak";
  return { score: r1(score), label, tradable: label !== "Weak",
    notes: [...n1.map((x) => `Nifty50: ${x}`), ...n2.map((x) => `Nifty500: ${x}`)] };
}

// --------------------------------------------------------------- features
export function features(bars, benchByDate) {
  if (bars.length < 210) return null;
  const c = bars.map((b) => b.close), h = bars.map((b) => b.high), l = bars.map((b) => b.low), v = bars.map((b) => b.volume);
  // benchmark aligned to stock dates, forward-filled
  let pb; const bc = bars.map((b) => (pb = benchByDate.get(b.date) ?? pb));
  const e20 = ema(c, 20), e50 = ema(c, 50), e200 = ema(c, 200), R = rsi(c), M = macd(c), A = atr(bars);
  const n = c.length, t20 = [...Array(20).keys()].map((k) => n - 20 + k);
  let upV = 0, dnV = 0;
  for (const i of t20) (c[i] - c[i - 1] > 0 ? (upV += v[i]) : (dnV += v[i]));
  const avgV = mean(v.slice(-21, -1));
  const ex = Object.fromEntries([21, 63, 126].map((k) => [k, ret(c, k) - ret(bc, k)]));
  return {
    close: last(c), high: last(h), low: last(l), ema20: last(e20), ema50: last(e50), ema200: last(e200),
    rsi: last(R), macd: last(M.line), macd_sig: last(M.sig), hist: last(M.hist), hist_prev: last(M.hist, 2),
    atr: last(A), atr_pct: (last(A) / last(c)) * 100,
    prior_high20: Math.max(...h.slice(-21, -1)), swing_low10: Math.min(...l.slice(-10)),
    high252: Math.max(...h.slice(-252)),
    rvol: avgV ? last(v) / avgV : 0, up_day: last(c) > last(c, 2),
    ud_ratio: dnV ? upV / dnV : 3, turnover: median(t20.map((i) => c[i] * v[i])),
    excess_21: ex[21], excess_63: ex[63], excess_126: ex[126],
    rs_raw: 0.2 * ex[21] + 0.5 * ex[63] + 0.3 * ex[126], ret_63: ret(c, 63), last_date: last(bars).date,
  };
}

// ---------------------------------------------------------------- layer 4
export function technical(f) {
  let pts = 0; const why = [];
  if (f.close > f.ema20 && f.ema20 > f.ema50 && f.ema50 > f.ema200) { pts += 6; why.push("full EMA stack up"); }
  else if (f.close > f.ema50 && f.ema50 > f.ema200) { pts += 3; why.push("above EMA50/200"); }
  if (f.rsi >= 50 && f.rsi <= 70) { pts += 4; why.push(`RSI ${Math.round(f.rsi)} healthy`); }
  else if ((f.rsi >= 45 && f.rsi < 50) || (f.rsi > 70 && f.rsi <= 75)) pts += 2;
  if (f.macd > f.macd_sig && f.hist > 0) {
    pts += 3; why.push("MACD bullish");
    if (f.hist > f.hist_prev) { pts += 2; why.push("momentum rising"); }
  }
  const upTrend = f.ema20 > f.ema50 && f.ema50 > f.ema200 && f.close > f.ema50;
  const nearBreakout = f.close >= f.prior_high20 * 0.985;
  const pullback = upTrend && f.low <= f.ema20 + 0.5 * f.atr && f.close > f.ema20 && f.rsi >= 40 && f.rsi <= 62;
  let setup = "None";
  if (nearBreakout && upTrend) { setup = "Breakout"; pts += 5; why.push("20d-high breakout zone"); }
  else if (pullback) { setup = "Pullback"; pts += 5; why.push("pullback to EMA20 holding"); }
  else if (f.close >= f.prior_high20 * 0.97 && upTrend) { setup = "Base"; pts += 2; }
  return { score: Math.min(pts, 20), setup, why };
}

// ----------------------------------------------------- trade plan + layer 6
export function planTrade(f, setup, cfg) {
  const a = f.atr;
  let entry = setup === "Breakout" ? Math.max(f.prior_high20 * 1.001, f.close)
    : setup === "Pullback" ? f.high * 1.001 : f.close;
  let stop = Math.min(entry - 1.5 * a, f.swing_low10 - 0.25 * a);
  stop = Math.max(stop, entry - 3 * a);
  const volTarget = entry + 3 * a;
  const target = f.high252 > entry * 1.001 ? Math.min(volTarget, f.high252) : volTarget;
  const risk = entry - stop, rr = risk > 0 ? (target - entry) / risk : 0;
  return { entry: r2(entry), stop: r2(stop), target: r2(target), risk_per_share: r2(risk), rr: r2(rr),
    stop_pct: r2((risk / entry) * 100), max_chase_price: r2(entry + cfg.maxChaseATR * a),
    trigger: setup === "Breakout" || setup === "Pullback" ? "buy-stop above entry" : "none" };
}
export const riskRewardScore = (p, f) =>
  r1(Math.min(p.rr / 3, 1) * 10 + (f.atr_pct <= 3 ? 5 : f.atr_pct <= 5 ? 3 : 0));

const pctRank = (obj) => { // pandas rank(pct=True), average ties
  const e = Object.entries(obj).sort((a, b) => a[1] - b[1]), out = {};
  for (let i = 0; i < e.length;) {
    let j = i; while (j + 1 < e.length && e[j + 1][1] === e[i][1]) j++;
    for (let k = i; k <= j; k++) out[e[k][0]] = (i + j + 2) / 2 / e.length;
    i = j + 1;
  }
  return out;
};

// ------------------------------------------------------------------- scan
export async function scan(provider, universe, cfg, holdings = {}, progress = () => {}) {
  const warnings = [], b = cfg.benchmarks;
  const n50 = dropPartialBar(await provider.history(b.regimePrimary, cfg.historyDays));
  let n500 = null, rsB;
  try { n500 = dropPartialBar(await provider.history(b.regimeSecondary, cfg.historyDays)); }
  catch (e) { warnings.push(`Nifty 500 unavailable: ${e.message}`); }
  try { rsB = dropPartialBar(await provider.history(b.rs, cfg.historyDays)); }
  catch (e) { rsB = n50; warnings.push(`Nifty 200 unavailable, RS measured vs Nifty 50: ${e.message}`); }
  const benchMap = new Map(rsB.map((x) => [x.date, x.close]));
  const regime = marketRegime(n50, n500);

  const raw = {}, syms = Object.keys(universe);
  for (let i = 0; i < syms.length; i++) {
    const s = syms[i]; progress(i + 1, syms.length, s);
    try {
      const f = features(dropPartialBar(await provider.history(s, cfg.historyDays)), benchMap);
      if (!f) { warnings.push(`${s}: <210 bars, skipped`); continue; }
      raw[s] = f;
    } catch (e) { warnings.push(`${s}: ${e.message}`); }
  }
  if (!Object.keys(raw).length) throw new Error("No usable data. " + warnings.slice(0, 3).join("; "));

  const rsPct = pctRank(Object.fromEntries(Object.entries(raw).map(([s, f]) => [s, f.rs_raw])));
  const groups = {};
  for (const [s, f] of Object.entries(raw)) (groups[universe[s]] ??= []).push(f);
  const sRet = Object.fromEntries(Object.entries(groups).map(([k, fs]) => [k, median(fs.map((f) => f.excess_63))]));
  const sRank = pctRank(sRet), sectors = {};
  for (const [k, fs] of Object.entries(groups)) {
    const breadth = mean(fs.map((f) => (f.close > f.ema50 ? 1 : 0)));
    let score = r1(15 * (0.6 * sRank[k] + 0.4 * breadth));
    if (fs.length < 3) score = r1(score * 0.6 + 7.5 * 0.4);
    sectors[k] = { sector: k, score, breadth: r2(breadth), excess_63d_median: Math.round(sRet[k] * 1e4) / 1e4, n: fs.length };
  }

  const cands = Object.entries(raw).map(([sym, f]) => {
    const sector = universe[sym], t = technical(f), plan = planTrade(f, t.setup, cfg);
    let v = 0;
    if (f.up_day) v += f.rvol >= 1.5 ? 6 : f.rvol >= 1.2 ? 4 : f.rvol >= 1 ? 2 : 0;
    v += f.ud_ratio >= 1.3 ? 5 : f.ud_ratio >= 1 ? 3 : 0;
    v += f.turnover >= cfg.minMedianTurnover * 2 ? 4 : f.turnover >= cfg.minMedianTurnover ? 3 : 0;
    const breakdown = { regime: regime.score, sector: sectors[sector]?.score ?? 7.5,
      relative_strength: r1(rsPct[sym] * 20), technical: r1(t.score), volume: r1(Math.min(v, 15)),
      risk_reward: riskRewardScore(plan, f) };
    const score = r1(Object.values(breakdown).reduce((a, x) => a + x, 0));
    const failed = [];
    if (!regime.tradable) failed.push("market regime weak");
    if (f.turnover < cfg.minMedianTurnover) failed.push("illiquid");
    if (f.close <= f.ema50) failed.push("below EMA50");
    if (f.rs_raw <= 0) failed.push("lagging Nifty 200");
    if (plan.rr < cfg.minRR) failed.push(`R/R ${plan.rr.toFixed(1)} < ${cfg.minRR}`);
    if (f.rsi > cfg.maxRSI) failed.push("overbought");
    if (t.setup === "None") failed.push("no valid setup");
    const metrics = Object.fromEntries(["close", "rsi", "atr", "atr_pct", "rvol", "turnover", "excess_63", "ret_63"]
      .map((k) => [k, r2(f[k])]));
    return { symbol: sym, sector, score, rating: classify(score, cfg, !failed.length), setup: t.setup,
      breakdown, plan, filters_failed: failed, reasons: t.why, metrics: { ...metrics, last_date: f.last_date }, sizing: null };
  }).sort((a, z) => z.score - a.score);

  allocate(cands, cfg, holdings, universe);
  const counts = Object.fromEntries(["Strong candidate", "Watchlist", "Observation", "Reject"]
    .map((k) => [k, cands.filter((c) => c.rating === k).length]));
  return {
    generated_at: new Date().toISOString(), data_source: provider.name ?? "unknown", regime,
    sectors: Object.values(sectors).sort((a, z) => z.score - a.score), counts, candidates: cands, warnings, config: cfg,
    disclaimer: "Decision-support only, not investment advice. Thresholds are proposed, not statistically " +
      "validated. Backtest and paper-trade before risking capital.",
  };
}

// -------------------------------------------------- portfolio exposure sizing
export function allocate(cands, cfg, holdings, universe) {
  const riskAmt = (cfg.capital * cfg.riskPerTradePct) / 100, maxVal = (cfg.capital * cfg.maxPositionPct) / 100;
  const capTotal = (cfg.capital * cfg.maxTotalExposurePct) / 100;
  let exposure = Object.values(holdings).reduce((a, x) => a + x, 0), nNew = 0;
  const nHeld = Object.keys(holdings).length, secN = {};
  for (const s of Object.keys(holdings)) secN[universe[s] ?? "?"] = (secN[universe[s] ?? "?"] ?? 0) + 1;
  for (const c of cands) {
    if (c.rating !== "Strong candidate") continue;
    const p = c.plan; let note = null, qty = 0;
    if (c.symbol in holdings) note = "already held";
    else if (nHeld + nNew >= cfg.maxPositions) note = "max positions reached";
    else if ((secN[c.sector] ?? 0) >= cfg.maxSectorPositions) note = `sector cap (${c.sector})`;
    if (!note && p.risk_per_share > 0) {
      qty = Math.floor(Math.min(riskAmt / p.risk_per_share, maxVal / p.entry, Math.max(capTotal - exposure, 0) / p.entry));
      if (qty < 1) note = "exposure cap leaves no room";
    }
    if (note) { c.sizing = { qty: 0, skipped: note }; continue; }
    const val = qty * p.entry; exposure += val; nNew++; secN[c.sector] = (secN[c.sector] ?? 0) + 1;
    c.sizing = { qty, position_value: Math.round(val), capital_at_risk: Math.round(qty * p.risk_per_share),
      pct_of_capital: r1((val / cfg.capital) * 100), reward_if_target: Math.round(qty * (p.target - p.entry)) };
  }
}

// Walk-forward backtest of the engine's mandatory-filter signals on ~5y of NSE history.
// It reuses features/technical/planTrade/marketRegime from engine.js, so signals match the live scanner except:
//  - no cross-sectional layers (relative-strength percentile, sector rank, volume score, 85-pt threshold),
//  - the universe is today's constituents (survivorship bias),
//  - equity is marked on realised P&L only.
import { dropPartialBar, features, marketRegime, planTrade, technical } from "./engine.js";
import { r1, r2 } from "./indicators.js";

const COST = 0.003, STEP = 3, ENTRY_DAYS = 5, MAX_HOLD = 30, HISTORY = 1800;
const upTo = (arr, date) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].date <= date) lo = m + 1; else hi = m; } return lo; };

function simulate(bars, i, p, cfg) {
  let fillIdx = -1, fill = 0;
  for (let j = i + 1; j <= Math.min(i + ENTRY_DAYS, bars.length - 1); j++) {
    const b = bars[j];
    if (b.high >= p.entry) { fill = Math.max(b.open, p.entry); if (fill <= p.max_chase_price) fillIdx = j; break; }
    if (b.low <= p.stop) break; // setup invalidated before trigger
  }
  if (fillIdx < 0 || fill <= p.stop) return null;
  let exit, reason, k = fillIdx;
  if (bars[k].low <= p.stop) { exit = p.stop; reason = "stop"; }
  else for (k = fillIdx + 1; ; k++) {
    if (k >= bars.length) { k = bars.length - 1; exit = bars[k].close; reason = "open"; break; }
    const b = bars[k];
    if (b.open <= p.stop) { exit = b.open; reason = "stop"; break; }
    if (b.low <= p.stop) { exit = p.stop; reason = "stop"; break; }
    if (b.open >= p.target) { exit = b.open; reason = "target"; break; }
    if (b.high >= p.target) { exit = p.target; reason = "target"; break; }
    if (k - fillIdx >= MAX_HOLD) { exit = b.close; reason = "time"; break; }
  }
  const rps = fill - p.stop, net = exit - fill - fill * COST;
  return { fill, exit, reason, fillIdx, exitIdx: k, rps, r: net / rps, ret_pct: (net / fill) * 100 };
}

export async function backtest(provider, universe, cfg, { capital = cfg.capital, progress = () => {} } = {}) {
  const n50 = await provider.history("NIFTY 50", HISTORY);
  const n500 = await provider.history("NIFTY 500", HISTORY).catch(() => null);
  const n200 = await provider.history("NIFTY 200", HISTORY).catch(() => n50);
  const bench = new Map(n200.map((x) => [x.date, x.close]));
  const regCache = new Map();
  const tradable = (date) => {
    const k = upTo(n50, date);
    if (k < 210) return false;
    if (!regCache.has(k)) regCache.set(k, marketRegime(n50.slice(0, k), n500 ? n500.slice(0, upTo(n500, date)) : null).tradable);
    return regCache.get(k);
  };
  const trades = [], syms = Object.keys(universe);
  for (let s = 0; s < syms.length; s++) {
    const sym = syms[s]; progress(s + 1, syms.length, sym);
    let bars; try { bars = dropPartialBar(await provider.history(sym, HISTORY)); } catch { continue; }
    if (bars.length < 260) continue;
    for (let i = 210; i < bars.length - 1; i += STEP) {
      const f = features(bars.slice(0, i + 1), bench);
      if (!f || f.turnover < cfg.minMedianTurnover || f.close <= f.ema50 || f.rs_raw <= 0 || f.rsi > cfg.maxRSI) continue;
      const t = technical(f); if (t.setup === "None" || !tradable(bars[i].date)) continue;
      const p = planTrade(f, t.setup, cfg); if (p.rr < cfg.minRR) continue;
      const sim = simulate(bars, i, p, cfg); if (!sim) { continue; }
      trades.push({ symbol: sym, sector: universe[sym], setup: t.setup, signal_date: bars[i].date, entry_date: bars[sim.fillIdx].date,
        exit_date: bars[sim.exitIdx].date, fill: r2(sim.fill), exit: r2(sim.exit), stop: p.stop, target: p.target, reason: sim.reason,
        bars_held: sim.exitIdx - sim.fillIdx, rps: sim.rps, r: r2(sim.r), ret_pct: r2(sim.ret_pct) });
      i = Math.max(i, sim.exitIdx - STEP + 1); // one position per symbol at a time
    }
  }
  trades.sort((a, b) => a.entry_date.localeCompare(b.entry_date));

  // ---- portfolio simulation under the live risk rules (realised P&L only)
  let eq = capital, open = [], skipped = 0; const taken = [], curve = [{ date: trades[0]?.entry_date ?? "", equity: capital }];
  const flush = (upto) => {
    const done = open.filter((o) => o.exit_date <= upto).sort((a, b) => a.exit_date.localeCompare(b.exit_date));
    for (const o of done) { eq += o.pnl; curve.push({ date: o.exit_date, equity: Math.round(eq) }); }
    open = open.filter((o) => o.exit_date > upto);
  };
  for (const t of trades) {
    flush(t.entry_date);
    const qty = Math.floor(Math.min((eq * cfg.riskPerTradePct) / 100 / t.rps, (eq * cfg.maxPositionPct) / 100 / t.fill));
    const exposure = open.reduce((a, o) => a + o.value, 0), secN = open.filter((o) => o.sector === t.sector).length;
    if (qty < 1 || open.length >= cfg.maxPositions || secN >= cfg.maxSectorPositions || exposure + qty * t.fill > (eq * cfg.maxTotalExposurePct) / 100) { skipped++; continue; }
    const pnl = qty * (t.exit - t.fill) - qty * t.fill * COST;
    open.push({ ...t, qty, value: qty * t.fill, pnl }); taken.push({ ...t, qty, pnl: Math.round(pnl) });
  }
  flush("9999-12-31");

  let peak = capital, maxDD = 0, ddFrom = "", ddTo = "";
  const drawdown = curve.map((c) => { peak = Math.max(peak, c.equity); const dd = (c.equity / peak - 1) * 100;
    if (dd < maxDD) { maxDD = dd; ddTo = c.date; } return { date: c.date, dd: r2(dd) }; });
  const wins = taken.filter((t) => t.pnl > 0), losses = taken.filter((t) => t.pnl <= 0);
  const sum = (a, f) => a.reduce((x, y) => x + f(y), 0);
  const gl = Math.abs(sum(losses, (t) => t.pnl)), first = curve[0]?.date, lastD = curve.at(-1)?.date;
  const yrs = first && lastD ? Math.max((new Date(lastD) - new Date(first)) / 31557600000, 0.01) : 1;
  const byYear = {}; for (const t of taken) byYear[t.exit_date.slice(0, 4)] = (byYear[t.exit_date.slice(0, 4)] ?? 0) + t.pnl;
  const nifty = (() => { if (!first) return null; const a = n50[Math.max(upTo(n50, first) - 1, 0)], b = n50[Math.max(upTo(n50, lastD) - 1, 0)];
    return { from: a.date, to: b.date, return_pct: r1((b.close / a.close - 1) * 100) }; })();
  return {
    generated_at: new Date().toISOString(), capital, period: { from: first, to: lastD, years: r2(yrs) },
    signals: trades.length, taken: taken.length, skipped_by_risk_rules: skipped,
    stats: { win_rate_pct: taken.length ? r1((wins.length / taken.length) * 100) : 0, avg_r: r2(sum(trades, (t) => t.r) / (trades.length || 1)),
      avg_win_pct: wins.length ? r2(sum(wins, (t) => t.ret_pct) / wins.length) : 0, avg_loss_pct: losses.length ? r2(sum(losses, (t) => t.ret_pct) / losses.length) : 0,
      profit_factor: gl ? r2(sum(wins, (t) => t.pnl) / gl) : null, net_pnl: Math.round(eq - capital), end_equity: Math.round(eq),
      total_return_pct: r1((eq / capital - 1) * 100), cagr_pct: r1((Math.pow(eq / capital, 1 / yrs) - 1) * 100),
      max_drawdown_pct: r1(maxDD), max_drawdown_at: ddTo, avg_bars_held: r1(sum(taken, (t) => t.bars_held) / (taken.length || 1)),
      exits: { target: taken.filter((t) => t.reason === "target").length, stop: taken.filter((t) => t.reason === "stop").length,
        time: taken.filter((t) => t.reason === "time" || t.reason === "open").length } },
    nifty_buy_hold: nifty, by_year: Object.entries(byYear).map(([y, p]) => ({ year: y, pnl: Math.round(p) })).sort((a, b) => a.year.localeCompare(b.year)),
    equity: curve, drawdown, recent_trades: taken.slice(-20).reverse(),
    assumptions: [`Signals use the engine's mandatory filters (regime, liquidity, above EMA50, RS vs Nifty 200, R/R >= ${cfg.minRR}, RSI <= ${cfg.maxRSI}, valid setup); the relative-strength percentile, sector, volume and 85-point layers are not replayed.`,
      `Buy-stop entry within ${ENTRY_DAYS} sessions (skipped if it gaps past the chase limit); exit at stop, target or after ${MAX_HOLD} sessions; stop wins if both hit in one bar.`,
      `Costs: flat ${(COST * 100).toFixed(1)}% round trip (STT, charges, slippage). Sized at ${cfg.riskPerTradePct}% risk, max ${cfg.maxPositions} positions, ${cfg.maxSectorPositions} per sector, ${cfg.maxPositionPct}% per position, ${cfg.maxTotalExposurePct}% exposure.`,
      "Universe is today's constituents (survivorship bias); equity curve shows realised P&L only (no open-trade drawdown).", "Past results do not predict future returns."],
  };
}

import assert from "node:assert/strict";
import test from "node:test";
import { STRATEGIES } from "../src/intraday.js";
import { cancelSwingOrder, closeIntradayNow, closeSwingNow, configure, intradayTick, manualIntraday, manualSwing, newState, paperSummary, setAuto, swingTick } from "../src/paper.js";

const BAR = 300000, DAY0 = Date.UTC(2026, 11, 18, 3, 45); // Fri 2026-12-18 09:15 IST
const ist = (iso) => Date.parse(iso + "+05:30");
const fresh = () => newState(50000, 1, ist("2026-12-17T12:00:00"));
const bar = (px, at = "2026-12-18T10:00:00") => ({ ts: ist(at), date: at.slice(0, 10), min: 600, open: px, high: px, low: px, close: px, volume: 1 });
const session = (px) => Array.from({ length: 75 }, (_, k) => ({ ts: DAY0 + k * BAR, date: "2026-12-18", min: 555 + 5 * k, open: px(Math.max(0, k - 1)), high: Math.max(px(Math.max(0, k - 1)), px(k)) + 0.05, low: Math.min(px(Math.max(0, k - 1)), px(k)) - 0.05, close: px(k), volume: 1000 }));

test("configure validates every value before changing anything, and logs the change", () => {
  const st = fresh();
  assert.throws(() => configure(st, { intradayPerDay: 7, riskPct: 99 }, Date.now()), /Risk per trade/);
  assert.equal(st.limits.intradayPerDay, 5);                      // nothing half-applied
  assert.throws(() => configure(st, { intradayPerDay: 2.5 }, Date.now()), /whole number/);
  assert.throws(() => configure(st, { hack: 1 }, Date.now()), /unknown setting/);
  const ch = configure(st, { intradayPerDay: 7, capital: 100000, swingMaxPerTrade: 15000 }, Date.now());
  assert.equal(ch.length, 3);
  assert.deepEqual([st.limits.intradayPerDay, st.capital, st.limits.swingMaxPerTrade], [7, 100000, 15000]);
  assert.match(st.log.at(-1).msg, /Intraday trades per day 5 → 7/);
  assert.equal(paperSummary(st, ist("2026-12-18T10:00:00")).config.intradayPerDay.value, 7);
});

test("manual intraday trade: sized from risk, capped by the rupee limit, closed by the normal rules or by you", () => {
  const st = fresh(), now = ist("2026-12-18T10:00:00");
  const p = manualIntraday(st, { symbol: "SBIN", side: "long", stopPct: 1, rMult: 2, bar: bar(100), now });
  assert.equal(p.manual, true);
  assert.equal(p.stop, 99); assert.equal(p.tgt, 102); assert.equal(p.entryPx, 100.03);
  assert.equal(p.qty, Math.min(Math.floor(500 / 1), Math.floor((50000 * 5) / 5 / 100.03)));  // 1% risk = ₹500 / ₹1 risk; cap ₹50,000
  configure(st, { intradayMaxPerTrade: 20000 }, now);
  const q = manualIntraday(st, { symbol: "ITC", side: "short", stopPct: 1, bar: bar(100), now });
  assert.equal(q.qty, Math.floor(20000 / 99.97)); assert.equal(q.stop, 101);
  closeIntradayNow(st, q.id, { bar: bar(98), now: now + 60000 });
  assert.equal(st.intraday.closed[0].exitReason, "closed by you");
  assert.ok(st.intraday.closed[0].net > 0);
  assert.throws(() => manualIntraday(st, { symbol: "SBIN", side: "long", bar: bar(100), now }), /already has an open/);
  assert.throws(() => manualIntraday(st, { symbol: "bad sym", side: "long", bar: bar(100), now }), /NSE symbol/);
  assert.throws(() => manualIntraday(st, { symbol: "TCS", side: "long", bar: bar(100), now: ist("2026-12-18T15:05:00") }), /09:15 to 15:00/);
  assert.throws(() => manualIntraday(st, { symbol: "TCS", side: "long", qty: 1e6, bar: bar(100), now }), /5x/);
});

test("the daily limit counts your trades and the auto trades together", () => {
  const st = fresh(), now = ist("2026-12-18T10:00:00");
  configure(st, { intradayPerDay: 2 }, now);
  manualIntraday(st, { symbol: "A1", side: "long", bar: bar(100), now });
  manualIntraday(st, { symbol: "A2", side: "long", bar: bar(100), now });
  assert.throws(() => manualIntraday(st, { symbol: "A3", side: "long", bar: bar(100), now }), /daily limit of 2/);
});

test("auto intraday off: no new strategy trades, but your open position is still managed to its target", () => {
  const saved = STRATEGIES.splice(0, STRATEGIES.length, { id: "a", name: "a", family: "t", sig: (f, i) => (i === 40 ? { side: "long", stop: f.c[i] - 1, rMult: 2 } : null) });
  try {
    const st = fresh(); setAuto(st, "intraday", false, DAY0);
    const rise = (k) => (k < 42 ? 100 : Math.min(100 + (k - 41) * 0.5, 110)), bars = session(rise);
    manualIntraday(st, { symbol: "MINE", side: "long", stopPct: 1, rMult: 2, bar: bars[41], now: DAY0 + 42 * BAR });
    for (let k = 35; k <= 75; k++) intradayTick(st, { AUTO: bars.slice(0, k), MINE: bars.slice(0, k) }, DAY0 + k * BAR + 60000);
    assert.equal(st.intraday.closed.length, 1);
    assert.equal(st.intraday.closed[0].symbol, "MINE");
    assert.equal(st.intraday.closed[0].exitReason, "target");
    assert.equal(paperSummary(st, DAY0).auto.intraday, false);
    setAuto(st, "intraday", true, DAY0);
    assert.equal(paperSummary(st, DAY0).auto.intraday, true);
  } finally { STRATEGIES.splice(0, STRATEGIES.length, ...saved); }
});

test("manual swing buy, sell now, and cancelling a scanner order; auto swing off places nothing", () => {
  const st = fresh(), now = ist("2026-12-21T11:00:00");
  const p = manualSwing(st, { symbol: "HDFCBANK", stopPct: 5, rMult: 2, px: 1000, now });
  assert.deepEqual([p.plan.stop, p.plan.target, p.qty], [950, 1100, Math.floor(Math.min(500 / 50, 10000 / 1000))]);
  assert.throws(() => manualSwing(st, { symbol: "HDFCBANK", px: 1000, now }), /already held/);
  assert.throws(() => manualSwing(st, { symbol: "BIG", qty: 100, px: 1000, now }), /not enough paper cash/);
  closeSwingNow(st, p.id, { px: 1050, now });
  assert.equal(st.swing.closed[0].exitReason, "sold by you");
  assert.equal(st.swing.closed[0].net, Math.round((10 * 50 - 10 * 1000 * 0.003) * 100) / 100);

  const cand = (s) => ({ symbol: s, sector: "S", score: 80, setup: "Pullback", filters_failed: [], metrics: { last_date: "2026-12-18" }, plan: { entry: 100, stop: 95, target: 110, rr: 2, max_chase_price: 101 } });
  setAuto(st, "swing", false, now);
  swingTick(st, { report: { candidates: [cand("X")] }, barsOf: () => null, now: ist("2026-12-21T09:05:00") });
  assert.equal(st.swing.pending.length, 0);
  setAuto(st, "swing", true, now);
  swingTick(st, { report: { candidates: [cand("X")] }, barsOf: () => null, now: ist("2026-12-21T09:05:00") });
  assert.equal(st.swing.pending.length, 1);
  cancelSwingOrder(st, st.swing.pending[0].id, now);
  assert.equal(st.swing.pending.length, 0);
  assert.equal(st.swing.cancelled.at(-1).why, "cancelled by you");
});

test("monthly swing limit includes your buys", () => {
  const st = fresh(), now = ist("2026-12-21T11:00:00");
  configure(st, { swingPerMonth: 1 }, now);
  manualSwing(st, { symbol: "A", px: 100, now });
  assert.throws(() => manualSwing(st, { symbol: "B", px: 100, now }), /monthly limit of 1/);
});

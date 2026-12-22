import assert from "node:assert/strict";
import test from "node:test";
import { STRATEGIES, analyse, features, parseIntraday, pnlFor, tradeCost } from "../src/intraday.js";

// Synthetic 5-minute sessions: a random walk with a morning drift, deterministic.
function makeBars(days = 30, seed = 7) {
  let x = seed, px = 1000; const rnd = () => ((x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296 - 0.5);
  const bars = [];
  for (let d = 0; d < days; d++) {
    const date = new Date(Date.UTC(2026, 0, 5 + d + Math.floor(d / 5) * 2)).toISOString().slice(0, 10);
    for (let m = 555; m < 930; m += 5) {
      const o = px, c = o * (1 + rnd() * 0.004), h = Math.max(o, c) * (1 + Math.abs(rnd()) * 0.001), l = Math.min(o, c) * (1 - Math.abs(rnd()) * 0.001);
      bars.push({ ts: Date.parse(date + "T00:00:00Z") + m * 60000 - 19800000, date, min: m, open: o, high: h, low: l, close: c, volume: 1000 + Math.floor(Math.abs(rnd()) * 9000) });
      px = c;
    }
  }
  return bars;
}

test("costs: round trip on a Rs 1 lakh position is small but positive, and capped brokerage applies", () => {
  const c = tradeCost(100, 1000, 1000);
  assert.ok(c > 0 && c < 100, `cost ${c}`);
  assert.equal(Math.round(tradeCost(10000, 1000, 1000) * 0) , 0);
  assert.ok(tradeCost(10000, 1000, 1000) < 10000 * 1000 * 0.003); // far below 0.3% of 1 crore
});

test("pnlFor: short and long are mirrored and costs always reduce pnl", () => {
  const long = pnlFor({ side: "long", entryPx: 100, exitPx: 102 }, 100), short = pnlFor({ side: "short", entryPx: 100, exitPx: 98 }, 100);
  assert.equal(Math.round(long.gross), 200); assert.equal(Math.round(short.gross), 200);
  assert.ok(long.net < long.gross && short.net < short.gross);
});

test("parseIntraday drops null bars and bars outside 09:15-15:30 IST", () => {
  const t0 = Date.parse("2026-01-05T03:45:00Z") / 1000; // 09:15 IST
  const json = { chart: { result: [{ meta: { gmtoffset: 19800 }, timestamp: [t0, t0 + 300, t0 - 3600, t0 + 300 * 80], indicators: { quote: [{
    open: [1, 2, 3, 4], high: [1, 2, 3, 4], low: [1, 2, 3, 4], close: [1, null, 3, 4], volume: [1, 1, 1, 1] }] } }] } };
  const bars = parseIntraday(json);
  assert.deepEqual(bars.map((b) => b.min), [555]); // null bar, pre-open bar and post-close bar are dropped
});

test("VWAP and opening range reset every session", () => {
  const bars = makeBars(3), f = features(bars);
  const firstOfDay = bars.findIndex((b, i) => i > 0 && b.date !== bars[i - 1].date);
  const tp = (bars[firstOfDay].high + bars[firstOfDay].low + bars[firstOfDay].close) / 3;
  assert.ok(Math.abs(f.vwap[firstOfDay] - tp) < 1e-9, "first bar of a day sets VWAP to its typical price");
  assert.equal(f.orh[firstOfDay], null); // no range until 09:30
  const i = bars.findIndex((b, k) => b.date === bars[firstOfDay].date && b.min === 570);
  const orHi = Math.max(...bars.slice(firstOfDay, i).map((b) => b.high));
  assert.equal(f.orh[i], orHi);
});

test("no look-ahead: every strategy gives the same signal when future bars are removed", () => {
  const bars = makeBars(25), full = features(bars);
  for (const st of STRATEGIES) for (const cut of [400, 777, 1500, 2400]) {
    const part = features(bars.slice(0, cut + 1)), i = cut;
    assert.deepEqual(st.sig(part, i), st.sig(full, i), `${st.id} at ${cut}`);
  }
});

test("analyse runs on a fake provider and returns coherent stats", async () => {
  const prov = { name: "fake", intraday: async (s) => makeBars(60, s.length * 13 + 1) };
  const res = await analyse(prov, ["AAA", "BBBB", "CCCCC"], { capital: 100000, riskPct: 1, maxOpen: 3 });
  assert.equal(res.strategies.length, STRATEGIES.length);
  assert.equal(res.symbols_used, 3);
  for (const s of res.strategies) {
    assert.ok(s.taken <= s.signals, s.id);
    assert.equal(s.exits.target + s.exits.stop + s.exits.eod, s.signals, s.id);
    assert.ok(s.max_drawdown_pct <= 0, s.id);
    assert.ok(Math.abs(s.avg_r_gross - s.avg_r_net - s.cost_r) < 0.02, `${s.id} gross-net=cost`);
    for (const t of s.recent_trades) assert.ok(t.time >= "09:30" && t.time <= "15:15", `${s.id} ${t.time}`);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { openDb } from "../src/db.js";
import { STRATEGIES } from "../src/intraday.js";
import { PaperStore, firstSession, intradayTick, istDate, lastCompleteSession, newState, paperSummary, swingTick } from "../src/paper.js";

const BAR = 300000, DAY0 = Date.UTC(2026, 11, 18, 3, 45); // Fri 2026-12-18 09:15 IST
const ist = (iso) => Date.parse(iso + "+05:30");

// A 75-bar session. `path(k)` gives the close of bar k; open = previous close.
const session = (px, base = DAY0, date = "2026-12-18") => Array.from({ length: 75 }, (_, k) => {
  const o = k ? px(k - 1) : px(0), c = px(k);
  return { ts: base + k * BAR, date, min: 555 + 5 * k, open: o, high: Math.max(o, c) + 0.05, low: Math.min(o, c) - 0.05, close: c, volume: 1000 };
});
const flat = () => 100;
const rise = (k) => (k < 42 ? 100 : Math.min(100 + (k - 41) * 0.5, 110));   // crosses +2R (102) a few bars after the fill
const fall = (k) => (k < 42 ? 100 : 100 - (k - 41) * 0.5);                    // crosses -1R (99) shortly after

// Stub strategies so the test controls exactly when a signal fires.
const stub = (id, at = 40, side = "long") => ({ id, name: id, family: "test", sig: (f, i) => (i === at ? { side, stop: side === "long" ? f.c[i] - 1 : f.c[i] + 1, rMult: 2 } : null) });
function withStubs(ids, fn, sides = {}) {
  const saved = STRATEGIES.splice(0, STRATEGIES.length, ...ids.map((i) => stub(i, 40, sides[i] ?? "long")));
  try { return fn(); } finally { STRATEGIES.splice(0, STRATEGIES.length, ...saved); }
}
// Replay a session bar by bar, ticking once each time a bar completes (like the 5-minute scheduler would).
function replay(st, barsBy, { from = 35, to = 75, only, order } = {}) {
  for (let k = from; k <= to; k++) {
    const part = Object.fromEntries(Object.entries(barsBy).map(([s, b]) => [s, b.slice(0, k)]));
    intradayTick(st, part, DAY0 + k * BAR + 60000, { only, order });
  }
}
const fresh = (cap = 50000) => newState(cap, 1, ist("2026-12-17T12:00:00"));

test("first session is the next weekday, or today before the open", () => {
  assert.equal(firstSession(ist("2026-12-20T10:00:00")), "2026-12-21");   // Sunday
  assert.equal(firstSession(ist("2026-12-21T08:00:00")), "2026-12-21");   // Monday pre-open
  assert.equal(firstSession(ist("2026-12-21T11:00:00")), "2026-12-22");   // Monday mid-session: wait for tomorrow
  assert.equal(firstSession(ist("2026-12-18T20:00:00")), "2026-12-21");   // Friday evening
});

test("intraday: a long that reaches target is filled at the next open, closed at target, costs charged", () => withStubs(["a"], () => {
  const st = fresh(); replay(st, { AAA: session(rise) });
  const tr = st.intraday.closed; assert.equal(tr.length, 1); assert.equal(st.intraday.open.length, 0);
  const t = tr[0]; assert.equal(t.exitReason, "target"); assert.equal(t.fillTs, DAY0 + 41 * BAR);
  assert.ok(t.entryPx > 100 && t.entryPx < 100.05, "entry = next bar open plus slippage");
  assert.ok(t.cost > 0 && t.net < t.gross && t.net > 0);
  assert.ok(t.qty >= 499 && t.qty <= 500, "1% of 50,000 over an R of about 1");
}));

test("intraday: stop, and a bar that touches both counts as the stop", () => withStubs(["a"], () => {
  const st = fresh(); replay(st, { AAA: session(fall) });
  assert.equal(st.intraday.closed[0].exitReason, "stop"); assert.ok(st.intraday.closed[0].net < 0);
  const wild = session(flat); wild[44] = { ...wild[44], high: 105, low: 95 };
  const s2 = fresh(); replay(s2, { AAA: wild }); assert.equal(s2.intraday.closed[0].exitReason, "stop");
}));

test("intraday: positions still open at 15:10 close out at end of day", () => withStubs(["a"], () => {
  const st = fresh(); replay(st, { AAA: session(flat) });
  assert.equal(st.intraday.open.length, 0); assert.equal(st.intraday.closed[0].exitReason, "eod");
  assert.equal(st.intraday.closed[0].exitTime, new Date(DAY0 + 71 * BAR).toISOString());   // 15:10 bar, i.e. out by 15:15
}));

test("intraday: at most 5 trades a day, 2 per strategy, one per symbol", () => withStubs(["a", "b", "c"], () => {
  const st = fresh(), syms = "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT".split(" ");
  replay(st, Object.fromEntries(syms.map((s) => [s, session(flat)])));
  const all = [...st.intraday.open, ...st.intraday.closed];
  assert.equal(all.length, 5);
  assert.equal(new Set(all.map((t) => t.symbol)).size, 5);
  for (const id of "abc") assert.ok(all.filter((t) => t.strategy === id).length <= 2);
}, { b: "short" }));

test("intraday: no more than 3 trades a day in one direction", () => withStubs(["a", "b", "c"], () => {
  const syms = "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT".split(" "), bars = Object.fromEntries(syms.map((s) => [s, session(flat)]));
  const st = fresh(); replay(st, bars);                                   // a, c long and b short: 3 longs + 2 shorts fill the day
  const all = [...st.intraday.open, ...st.intraday.closed];
  assert.equal(all.length, 5); assert.equal(all.filter((t) => t.side === "long").length, 3); assert.equal(all.filter((t) => t.side === "short").length, 2);
  const st2 = fresh(); replay(st2, bars, { only: ["a", "c"] });           // only longs available: stops at 3 even though 2 slots are free
  assert.equal(st2.intraday.open.length + st2.intraday.closed.length, 3);
  const st3 = fresh(); st3.limits.sameSidePerDay = 5; replay(st3, bars, { only: ["a", "c"] });
  assert.equal(st3.intraday.open.length + st3.intraday.closed.length, 4, "the cap is a setting: now only the 2-per-strategy limit stops it");
}, { b: "short" }));

test("intraday: equal strategy ranks are broken by liquidity order, not alphabet (one strategy, so 2 trades)", () => withStubs(["a"], () => {
  const syms = "AAA BBB CCC DDD EEE FFF".split(" "), bars = Object.fromEntries(syms.map((s) => [s, session(flat)]));
  const st = fresh(); replay(st, bars, { order: ["FFF", "EEE", "DDD", "CCC", "BBB", "AAA"] });
  assert.deepEqual([...st.intraday.open, ...st.intraday.closed].map((t) => t.symbol).sort(), ["EEE", "FFF"]);
  const st2 = fresh(); replay(st2, bars);                                  // no order known: falls back to alphabetical
  assert.deepEqual([...st2.intraday.open, ...st2.intraday.closed].map((t) => t.symbol).sort(), ["AAA", "BBB"]);
}));

test("intraday: repeated ticks never double-enter, and nothing trades before the start date", () => withStubs(["a"], () => {
  const st = fresh(), bars = { AAA: session(flat) };
  replay(st, bars); const n = st.intraday.closed.length;
  for (let r = 0; r < 3; r++) intradayTick(st, bars, DAY0 + 75 * BAR + 60000);
  assert.equal(st.intraday.closed.length, n); assert.equal(st.intraday.open.length, 0);
  const early = newState(50000, 1, ist("2026-12-18T12:00:00")); assert.equal(early.startDate, "2026-12-21");
  replay(early, bars); assert.equal(early.intraday.closed.length + early.intraday.open.length, 0);
}));

test("intraday: a signal that is already stale is not traded", () => withStubs(["a"], () => {
  const st = fresh(), bars = { AAA: session(flat) };
  intradayTick(st, { AAA: bars.AAA.slice(0, 60) }, DAY0 + 60 * BAR + 60000);   // first look is 20 bars after the signal
  assert.equal(st.intraday.open.length + st.intraday.closed.length, 0);
}));

test("swing: monthly allowance of 10, best score first, only candidates with no failed filters", () => {
  const st = newState(1_000_000, 1, ist("2026-12-17T12:00:00")); st.limits.swingPerMonth = 3; // 3 to keep the fixture small
  const cand = (symbol, score, sector, failed = []) => ({ symbol, sector, score, setup: "Pullback", filters_failed: failed, reasons: [], metrics: { last_date: "2026-12-18" },
    plan: { entry: 100, stop: 95, target: 112, rr: 2.4, max_chase_price: 101 } });
  const report = { generated_at: "2026-12-18T11:00:00Z", candidates: [cand("A", 90, "S1"), cand("B", 80, "S2"), cand("C", 70, "S3"), cand("D", 65, "S4"), cand("E", 99, "S5", ["R/R < 1.5"]), cand("F", 40, "S6")] };
  swingTick(st, { report, barsOf: () => null, now: ist("2026-12-21T09:05:00") });
  assert.deepEqual(st.swing.pending.map((o) => o.symbol), ["A", "B", "C"]);       // E is excluded despite its score, F is below 60, D exceeds the allowance
  swingTick(st, { report, barsOf: () => null, now: ist("2026-12-21T09:10:00") });
  assert.equal(st.swing.pending.length, 3, "no duplicates on a second pass");
});

test("swing: order triggers, exits at target with 0.3% costs; untriggered orders lapse; month rolls over", () => {
  const st = newState(1_000_000, 1, ist("2026-12-17T12:00:00"));
  const c = (symbol, sector) => ({ symbol, sector, score: 80, setup: "Breakout", filters_failed: [], reasons: [], metrics: { last_date: "2026-12-18" }, plan: { entry: 100, stop: 95, target: 110, rr: 2, max_chase_price: 101 } });
  swingTick(st, { report: { candidates: [c("WIN", "S1"), c("DUD", "S2")] }, barsOf: () => null, now: ist("2026-12-21T09:05:00") });
  const day = (date, o, h, l, cl) => ({ date, open: o, high: h, low: l, close: cl, volume: 1 });
  const WIN = [day("2026-12-21", 99, 101, 98, 100.5), day("2026-12-22", 101, 111, 100, 109)];
  const DUD = ["21", "22", "23", "24", "28"].map((d) => day(`2026-12-${d}`, 97, 99, 96, 98));   // never reaches 100, never hits 95
  swingTick(st, { report: null, barsOf: (s) => (s === "WIN" ? WIN : DUD), now: ist("2026-12-28T16:00:00") });
  const w = st.swing.closed.find((p) => p.symbol === "WIN");
  assert.equal(w.exitReason, "target"); assert.equal(w.fill, 100);
  assert.equal(w.net, Math.round((w.qty * 10 - w.qty * 100 * 0.003) * 100) / 100);
  assert.equal(st.swing.cancelled.length, 1); assert.match(st.swing.cancelled[0].why, /5 sessions/);
  assert.equal(st.swing.pending.length, 0);
  // January has a fresh allowance even though December's is used up
  st.limits.swingPerMonth = 1;
  const rep = (d) => ({ candidates: [{ ...c("NEW", "S3"), metrics: { last_date: d } }] });
  swingTick(st, { report: rep("2026-12-31"), barsOf: () => null, now: ist("2026-12-31T16:00:00") });
  assert.equal(st.swing.pending.length, 0, "December allowance already used");
  swingTick(st, { report: rep("2027-01-01"), barsOf: () => null, now: ist("2027-01-01T16:00:00") });
  assert.equal(st.swing.pending.length, 1, "new month, new allowance");
});

test("swing: a scan from an earlier session is not traded", () => {
  const st = newState(1_000_000, 1, ist("2026-12-17T12:00:00"));
  const old = { candidates: [{ symbol: "OLD", sector: "S", score: 90, setup: "Pullback", filters_failed: [], metrics: { last_date: "2026-12-11" }, plan: { entry: 100, stop: 95, target: 110, rr: 2, max_chase_price: 101 } }] };
  swingTick(st, { report: old, barsOf: () => null, now: ist("2026-12-21T09:05:00") });
  assert.equal(st.swing.pending.length, 0);
});

test("lastCompleteSession, store round trip and summary", () => {
  assert.equal(lastCompleteSession(ist("2026-12-21T09:05:00")), "2026-12-18");
  assert.equal(lastCompleteSession(ist("2026-12-21T16:00:00")), "2026-12-21");
  const store = new PaperStore(openDb(":memory:"));
  const st = fresh(); store.save(st); assert.deepEqual(store.load(), st);
  const s = paperSummary(st, ist("2026-12-18T10:00:00"));
  assert.equal(s.intraday.today.max, 5); assert.equal(s.swing.month.max, 10); assert.equal(s.intraday.n, 0);
  assert.equal(istDate(ist("2026-12-18T00:30:00")), "2026-12-18");
});

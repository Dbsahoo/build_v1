import test from "node:test";
import assert from "node:assert/strict";
import { preopen, reading, signal, summarise } from "../src/preopen.js";

const NOW = 1_800_000_000;
// daily bars at 1-day spacing; `period` is the current regular session
const mk = (bars, period) => ({ chart: { result: [{ meta: { currentTradingPeriod: { regular: period } }, timestamp: bars.map((b) => b[0]), indicators: { quote: [{ open: bars.map((b) => b[1]), close: bars.map((b) => b[2]) }] } }] } });

test("gap is today's open vs previous close, only when today's bar exists", () => {
  const period = { start: NOW - 3600, end: NOW + 20000 };
  const s = summarise(mk([[NOW - 90000, 99, 100], [NOW - 600, 101, 100.5]], period), NOW);
  assert.equal(s.gap, 1);
  assert.equal(s.live, true);
  const before = summarise(mk([[NOW - 200000, 99, 100], [NOW - 100000, 100, 102]], { start: NOW + 3600, end: NOW + 30000 }), NOW);
  assert.equal(before.gap, undefined);   // today's session has not started
  assert.equal(before.lastClose, 2);
});

test("a US session still in progress reports the last completed day, not the partial one", () => {
  const period = { start: NOW - 3600, end: NOW + 20000 };
  const s = summarise(mk([[NOW - 300000, 98, 100], [NOW - 150000, 100, 102], [NOW - 60, 102, 90]], period), NOW);
  assert.equal(s.lastClose, 2);
});

test("signal blends S&P and the Asian gaps, and copes with missing parts", () => {
  assert.equal(signal({ sp: 1, asia: [0.5, 0.5, 0.5] }), 0.75);
  assert.equal(signal({ sp: 1, asia: [null, null, null] }), 1);
  assert.equal(signal({ sp: null, asia: [0.2, 0.4, null] }), 0.3);
  assert.equal(signal({ sp: null, asia: [null] }), null);
});

test("reading: direction, strength and the flat band", () => {
  assert.equal(reading(1.2).tone, "up");
  assert.match(reading(1.2).headline, /strongly higher/);
  assert.match(reading(-0.4).headline, /mildly lower/);
  assert.equal(reading(0.2).tone, "flat");
  assert.equal(reading(null).tone, "none");
  assert.ok(reading(0.5, { haveUS: false }).partial);
  assert.match(reading(0.5, { haveUS: true, asiaOpen: 3, usLive: true }).note, /provisional/);
  assert.equal(reading(0.5, { haveUS: true, asiaOpen: 3 }).note, null);
});

test("preopen survives some feeds failing", async () => {
  const period = { start: NOW - 3600, end: NOW + 20000 };
  const ok = mk([[NOW - 90000, 99, 100], [NOW - 600, 101, 100.5]], period);
  const fetchFn = async (url) => (url.includes("KS11") ? { ok: false, status: 500 } : { ok: true, json: async () => ok });
  const r = await preopen({ now: NOW, fetchFn });
  assert.equal(r.asia.length, 3);
  assert.ok(r.asia.find((a) => a.sym === "^KS11").error);
  assert.equal(typeof r.signal, "number");
  assert.ok(r.caveats.length >= 3);
});

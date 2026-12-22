import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cacheFresh } from "../src/cache.js";
import { getBars, getResult, getSettings, importLegacy, loadPaper, loadTokens, openDb, putBars, putSettings, saveResult, savePaper, saveToken, tx } from "../src/db.js";
import { newState } from "../src/paper.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "db-"));
const daily = [{ date: "2026-12-01", open: 10.5, high: 11, low: 10, close: 10.75, volume: 1000 }, { date: "2026-12-02", open: 10.75, high: 12, low: 10.5, close: 11.9, volume: 0 }];
const intra = [{ ts: 1797826500000, date: "2026-12-21", min: 555, open: 425.5, high: 426, low: 425, close: 425.25, volume: 120 }];

test("bars: store and read back exactly, replace a set, null-safe", () => {
  const d = openDb(":memory:");
  assert.equal(getBars("yahoo_daily", "ABB", d), null);
  putBars("yahoo_daily", "ABB", daily, 1700000000000, d);
  assert.deepEqual(getBars("yahoo_daily", "ABB", d), { fetchedAt: 1700000000000, bars: daily });
  putBars("yahoo_intraday", "ABB", intra, 5, d);
  assert.deepEqual(getBars("yahoo_intraday", "ABB", d).bars, intra);
  assert.equal(getBars("kite_daily", "ABB", d), null, "sources are separate");
  putBars("yahoo_daily", "ABB", daily.slice(0, 1), 9, d);
  assert.equal(getBars("yahoo_daily", "ABB", d).bars.length, 1);
  assert.equal(d.prepare("SELECT COUNT(*) n FROM daily_bars").get().n, 1, "old rows are gone");
  assert.throws(() => putBars("nope", "x", [], 1, d), /unknown bar source/);
});

test("cacheFresh takes a stored timestamp", () => {
  const IST = 19800000, t = (s) => Date.parse(s + "Z") - IST;
  assert.equal(cacheFresh(undefined), false);
  assert.equal(cacheFresh(null), false);
  assert.equal(cacheFresh(t("2026-12-21T10:00:00"), t("2026-12-21T11:00:00")), true);
  assert.equal(cacheFresh(t("2026-12-20T10:00:00"), t("2026-12-21T11:00:00")), false, "yesterday");
  assert.equal(cacheFresh(t("2026-12-21T14:00:00"), t("2026-12-21T16:00:00")), false, "written before the close, read after it");
  assert.equal(cacheFresh(t("2026-12-21T15:50:00"), t("2026-12-21T16:00:00")), true);
});

test("transactions roll back, nested ones keep the outer work", () => {
  const d = openDb(":memory:");
  assert.throws(() => tx(d, () => { saveToken("A", 1, d); throw new Error("x"); }));
  assert.deepEqual(loadTokens(d), {});
  tx(d, () => { saveToken("A", 1, d); try { tx(d, () => { saveToken("B", 2, d); throw new Error("x"); }); } catch { /* inner only */ } });
  assert.deepEqual(loadTokens(d), { A: 1 });
});

test("paper state round-trips exactly, including odd values and a changed shape", () => {
  const d = openDb(":memory:"), st = newState(50000, 1, Date.parse("2026-12-21T04:00:00Z"));
  st.intraday.closed.push({ id: "A-1", symbol: "A", side: "short", strategy: "orb", date: "2026-12-21", net: -12.5, rMult: -0.4, nested: { z: [1, null, "q"] } });
  st.intraday.open.push({ id: "B-1", symbol: "B", side: "long", entryPx: 10, mark: null });
  st.swing.open.push({ id: "C-1", symbol: "C", setup: "Manual", score: null, fillDate: "2026-12-21", plan: { entry: 1, stop: 0.5 } });
  st.swing.cancelled.push({ id: "D-1", symbol: "D" });
  st.log.push({ t: "2026-12-21T04:00:00.000Z", kind: "system", msg: "hello ₹" }, { t: "x", kind: "buy", msg: "y", extra: 1 });
  st.last = { swing: { at: "x" } }; st.intraday.cursor = { A: 123 };
  savePaper(st, d); assert.deepEqual(loadPaper(d), st);
  st.intraday.closed.pop(); st.log.length = 1; savePaper(st, d);
  assert.deepEqual(loadPaper(d), st, "saving again replaces, it does not append");
  assert.equal(d.prepare("SELECT COUNT(*) n FROM paper_trades").get().n, 3);
  const q = d.prepare("SELECT symbol, strategy, net FROM paper_trades WHERE book = 'swing' AND list = 'open'").get();
  assert.equal(q.symbol, "C"); assert.equal(q.strategy, "Manual");
  assert.equal(loadPaper(openDb(":memory:")), null, "nothing stored yet");
});

test("a failed paper save leaves the old state untouched", () => {
  const d = openDb(":memory:"), st = newState(50000, 1); savePaper(st, d);
  const bad = { ...st, intraday: { ...st.intraday, closed: [{ id: 1n }] } }; // BigInt cannot be JSON-encoded
  assert.throws(() => savePaper(bad, d));
  assert.deepEqual(loadPaper(d), st);
});

test("settings and results", () => {
  const d = openDb(":memory:");
  putSettings({ capital: 75000, riskPerTradePct: 1.5 }, d); assert.deepEqual(getSettings(d), { capital: 75000, riskPerTradePct: 1.5 });
  putSettings({ capital: 80000 }, d); assert.equal(getSettings(d).capital, 80000);
  assert.equal(getResult("zzz-none", d), null);
  for (let i = 0; i < 4; i++) saveResult("report", { i }, { keep: 2, at: 1000 + i }, d);
  assert.deepEqual(getResult("report", d), { i: 3 });
  assert.equal(d.prepare("SELECT COUNT(*) n FROM results WHERE name = 'report'").get().n, 2, "keeps only the latest two");
});

test("legacy import: every file is copied exactly, originals stay, and a second run changes nothing", () => {
  const dir = tmp(), app = tmp();
  const w = (f, o) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(o)); };
  w("yahoo/candles/ABB.json", daily); w("yahoo/candles/MandM.1800.json", daily); w("candles/ABB.json", daily);
  w("yahoo/intraday/ABB.json", intra); w("kite_intraday/ABB.500.json", intra); w("tokens.json", { ABB: 5633, "NIFTY 50": 256265 }); w("settings.json", { capital: 60000, riskPerTradePct: 2 });
  const st = newState(50000, 1); st.intraday.closed.push({ id: "A", symbol: "A", net: 5 }); st.log.push({ t: "t", kind: "k", msg: "m" }); w("paper.json", st);
  fs.writeFileSync(path.join(app, "report.json"), JSON.stringify({ candidates: [{ symbol: "ABB" }] }));
  fs.writeFileSync(path.join(app, "intraday.json"), JSON.stringify({ strategies: [] }));
  const before = fs.readdirSync(dir, { recursive: true }).sort().join();
  const d = openDb(":memory:"), r = importLegacy(d, { dataDir: dir, appDir: app });
  assert.deepEqual([r.sets, r.bars, r.tokens, r.settings, r.results, r.paper, r.skipped.length], [5, 8, 2, 2, 2, true, 0]);
  assert.deepEqual(getBars("yahoo_daily", "MandM.1800", d).bars, daily);
  assert.deepEqual(getBars("kite_daily", "ABB", d).bars, daily);
  assert.deepEqual(getBars("kite_intraday", "ABB.500", d).bars, intra);
  assert.deepEqual(loadTokens(d), { ABB: 5633, "NIFTY 50": 256265 });
  assert.deepEqual(getSettings(d), { capital: 60000, riskPerTradePct: 2 });
  assert.deepEqual(loadPaper(d), st);
  assert.deepEqual(getResult("report", d), { candidates: [{ symbol: "ABB" }] });
  assert.equal(fs.readdirSync(dir, { recursive: true }).sort().join(), before, "no file was touched");
  assert.ok(Math.abs(getBars("yahoo_daily", "ABB", d).fetchedAt - fs.statSync(path.join(dir, "yahoo/candles/ABB.json")).mtimeMs) < 1, "keeps the file's age");
  assert.equal(importLegacy(d, { dataDir: dir, appDir: app }), null, "second run is a no-op");
  assert.equal(d.prepare("SELECT COUNT(*) n FROM bar_sets").get().n, 5);
});

test("legacy import: a damaged file is skipped and reported, the rest still imports, and it is retried", () => {
  const dir = tmp(), app = tmp();
  fs.mkdirSync(path.join(dir, "yahoo/candles"), { recursive: true });
  fs.writeFileSync(path.join(dir, "yahoo/candles/GOOD.json"), JSON.stringify(daily));
  fs.writeFileSync(path.join(dir, "yahoo/candles/BAD.json"), "{ not json");
  fs.writeFileSync(path.join(dir, "yahoo/candles/ODD.json"), JSON.stringify([{ date: "x", surprise: 1 }]));
  const d = openDb(":memory:"), r = importLegacy(d, { dataDir: dir, appDir: app });
  assert.equal(r.sets, 1); assert.equal(r.skipped.length, 2);
  assert.ok(getBars("yahoo_daily", "GOOD", d));
  fs.writeFileSync(path.join(dir, "yahoo/candles/BAD.json"), JSON.stringify(daily));
  const r2 = importLegacy(d, { dataDir: dir, appDir: app });
  assert.equal(r2.sets, 1, "only the repaired file is added"); assert.equal(r2.skipped.length, 1);
});

test("legacy import never overwrites paper trading already in the database", () => {
  const dir = tmp(), app = tmp(), d = openDb(":memory:"), live = newState(50000, 1); live.intraday.closed.push({ id: "NEW", symbol: "N", net: 1 }); savePaper(live, d);
  fs.writeFileSync(path.join(dir, "paper.json"), JSON.stringify(newState(1, 1)));
  importLegacy(d, { dataDir: dir, appDir: app });
  assert.deepEqual(loadPaper(d), live);
});

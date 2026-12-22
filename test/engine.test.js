import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "../src/alerts.js";
import { defaultConfig } from "../src/config.js";
import { WEIGHTS, classify, scan } from "../src/engine.js";
import { parseCandles } from "../src/providers/kiteMcp.js";
import { FixtureProvider } from "../src/providers/fixture.js";
import { loadUniverse } from "../src/universe.js";

const cfg = defaultConfig();
const rep = await scan(new FixtureProvider(), loadUniverse(), cfg);

test("weights sum to 100", () => assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b), 100));
test("classification bands", () => {
  assert.equal(classify(90, cfg, true), "Strong candidate");
  assert.equal(classify(90, cfg, false), "Watchlist");
  assert.equal(classify(65, cfg, true), "Observation");
  assert.equal(classify(59.9, cfg, true), "Reject");
});
test("layer scores within weights", () => {
  for (const c of rep.candidates) {
    for (const [k, v] of Object.entries(c.breakdown)) assert.ok(v <= WEIGHTS[k] + 1e-9, `${c.symbol} ${k}`);
  }
});
test("strong candidates pass every filter", () => {
  for (const c of rep.candidates.filter((x) => x.rating === "Strong candidate")) {
    assert.deepEqual(c.filters_failed, []); assert.ok(c.plan.rr >= cfg.minRR);
  }
});
test("sizing respects risk and position caps", () => {
  for (const c of rep.candidates) if (c.sizing?.qty) {
    assert.ok(c.sizing.capital_at_risk <= cfg.capital * cfg.riskPerTradePct / 100 * 1.001);
    assert.ok(c.sizing.pct_of_capital <= cfg.maxPositionPct + 0.1);
  }
});
test("alert states", () => {
  const p = { entry: 100, stop: 95, max_chase_price: 102 };
  assert.equal(evaluate(90, p), "INVALID"); assert.equal(evaluate(97, p), "WAIT");
  assert.equal(evaluate(99.8, p), "NEAR"); assert.equal(evaluate(101, p), "TRIGGERED"); assert.equal(evaluate(103, p), "CHASED");
});
test("parseCandles handles array and object forms", () => {
  const a = parseCandles([["2025-01-02T00:00:00+0530", 1, 2, 0.5, 1.5, 100]]);
  const b = parseCandles({ candles: [{ date: "2025-01-02T00:00:00+05:30", open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 }] });
  assert.equal(a[0].date, "2025-01-02"); assert.equal(a[0].close, b[0].close);
});
test("parity with python engine on the same fixture", async () => {
  const { execFileSync } = await import("node:child_process");
  const path = await import("node:path"), fs = await import("node:fs"), os = await import("node:os");
  const root = path.resolve(import.meta.dirname, "..", "..");
  const out = path.join(os.tmpdir(), "bsa_parity");
  try {
    execFileSync("python3", ["-m", "bharat_swing", "scan", "--demo", "--out", out], { cwd: path.join(root, "python"), stdio: "ignore" });
  } catch { return; } // python/pandas not available: skip
  const py = JSON.parse(fs.readFileSync(out + ".json", "utf8"));
  const strongPy = py.candidates.filter((c) => c.rating === "Strong candidate").map((c) => c.symbol);
  const strongJs = rep.candidates.filter((c) => c.rating === "Strong candidate").map((c) => c.symbol);
  assert.deepEqual(strongJs, strongPy);
  assert.equal(py.regime.label, rep.regime.label);
});

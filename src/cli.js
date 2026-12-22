#!/usr/bin/env node
import fs from "node:fs";
import { dbStatus, getSettings, saveResult } from "./db.js";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import { watch } from "./alerts.js";
import { defaultConfig } from "./config.js";
import { scan } from "./engine.js";
import { FixtureProvider } from "./providers/fixture.js";
import { KiteMCPProvider } from "./providers/kiteMcp.js";
import { YahooNSEProvider } from "./providers/yahoo.js";
import { consoleReport, htmlReport } from "./report.js";
import { importNiftyCsv, loadUniverse } from "./universe.js";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: {
  demo: { type: "boolean" }, url: { type: "string" }, capital: { type: "string", default: "1000000" },
  risk: { type: "string", default: "1" }, limit: { type: "string" }, out: { type: "string", default: "report" },
  interval: { type: "string", default: "60" }, "import-csv": { type: "string" }, live: { type: "boolean" },
  "ignore-hours": { type: "boolean" }, once: { type: "boolean" }, port: { type: "string", default: "8787" }, source: { type: "string", default: "kite" } } });
const [cmd, arg] = positionals;
const cfg = { ...defaultConfig(), capital: +a.capital, riskPerTradePct: +a.risk };

if (cmd === "universe") {
  if (a["import-csv"]) console.log("imported", importNiftyCsv(a["import-csv"]), "symbols");
  console.log(Object.keys(loadUniverse()).length, "symbols in universe"); process.exit(0);
}
if (cmd === "db") { // SQLite status. The first call also imports any old JSON data files (they are never deleted).
  console.log(JSON.stringify(dbStatus(), null, 1)); process.exit(0);
}
if (cmd === "dashboard") { (await import("./dashboard.js")).start({ port: +a.port }); await new Promise(() => {}); }
if (cmd === "paper") { // paper trading without the dashboard: status | tick [intraday|swing|swing-pre] | run | reset
  const fs2 = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { makeRunner, paperSummary } = await import("./paper.js");
  const { htmlReport: html } = await import("./report.js");
  const yahoo = await new YahooNSEProvider().connect(), root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
  let s = { capital: 50000, riskPerTradePct: 1 }; try { s = { ...s, ...getSettings() }; } catch { /* defaults */ }
  const scanNow = async () => { const rep = await scan(yahoo, loadUniverse(), { ...defaultConfig(), capital: s.capital, riskPerTradePct: s.riskPerTradePct }, {}, () => {});
    saveResult("report", rep); fs2.writeFileSync(path.join(root, "report.html"), html(rep)); return true; };
  const runner = makeRunner({ prov: yahoo, scanNow, settings: () => s });
  const show = () => { const x = paperSummary(runner.st);
    console.log(`PAPER TRADING (fake money, no orders). First session ${x.startDate}. Capital Rs ${x.capital} per book, risk ${x.riskPct}% per trade.`);
    console.log(`Intraday today ${x.intraday.today.count}/${x.intraday.today.max}; open ${x.intraday.open.length}; closed ${x.intraday.n}, net Rs ${x.intraday.net}, win ${x.intraday.win_pct ?? "-"}%`);
    console.log(`Swing ${x.swing.month.key}: ${x.swing.month.used}/${x.swing.month.max} used; pending ${x.swing.pending.length}, open ${x.swing.open.length}, closed ${x.swing.n}, net Rs ${x.swing.net}`);
    for (const l of x.log.slice(0, 8).reverse()) console.log(`  ${l.t.slice(0, 16)} ${l.kind}: ${l.msg}`); };
  if (arg === "tick") { const k = positionals[2] ?? "intraday"; await runner.run(k); show(); }
  else if (arg === "reset") { if (positionals[2] !== "RESET") { console.log("This wipes the paper books. Re-run: paper reset RESET"); process.exit(1); } runner.reset(); show(); }
  else if (arg === "run") { console.log("Paper trading daemon running (Ctrl+C to stop). It ticks every 5 minutes in market hours."); runner.start(); await new Promise(() => {}); }
  else show();
  process.exit(0);
}
if (!["doctor", "login", "scan", "watch", "order", "backtest"].includes(cmd)) {
  console.log("usage: cli.js <doctor|login|scan|watch|order SYMBOL|backtest|universe|dashboard|paper [status|tick KIND|run|reset RESET]|db> [--demo] [--source kite|yahoo] [--url U] [--capital N] [--risk PCT] [--out NAME] [--limit N] [--live]");
  process.exit(1);
}

if (!["kite", "yahoo"].includes(a.source)) { console.log("--source must be kite or yahoo"); process.exit(1); }
if (a.source === "yahoo" && ["doctor", "login"].includes(cmd)) { console.log("Yahoo needs no login or doctor; use scan --source yahoo."); process.exit(0); }
if (a.source === "yahoo" && cmd === "order" && a.live) { console.log("Live orders need Kite; Yahoo data is read-only. Dry-run works without --live."); process.exit(1); }
const prov = await (a.demo ? new FixtureProvider() : a.source === "yahoo" ? new YahooNSEProvider()
  : new KiteMCPProvider({ url: a.url })).connect();
try {
  if (cmd === "doctor") {
    for (const t of await prov.listTools())
      console.log(`- ${t.name}: ${(t.description ?? "").slice(0, 90)}\n    args: ${Object.keys(t.inputSchema?.properties ?? {}).join(", ")}`);
  } else if (cmd === "login") await prov.login();
  else if (cmd === "scan") {
    let uni = loadUniverse(); if (a.limit) uni = Object.fromEntries(Object.entries(uni).slice(0, +a.limit));
    if (!a.demo) await prov.login();
    let held = {}; try { held = await prov.holdings(); } catch (e) { console.log("holdings unavailable:", e.message); }
    const rep = await scan(prov, uni, cfg, held, (i, n, s) => process.stderr.write(`\r[${i}/${n}] ${s.padEnd(14)}`));
    process.stderr.write("\n");
    fs.writeFileSync(a.out + ".json", JSON.stringify(rep, null, 1)); fs.writeFileSync(a.out + ".html", htmlReport(rep)); saveResult("report", rep); // the files are for watch/order; the dashboard reads the database
    consoleReport(rep); console.log(`\nSaved ${a.out}.json and ${a.out}.html`);
  } else if (cmd === "backtest") {
    if (a.source !== "yahoo" && !a.demo) { console.log("backtest needs multi-year history: use --source yahoo (or --demo)"); process.exit(1); }
    const { backtest } = await import("./backtest.js");
    const res = await backtest(prov, loadUniverse(), cfg, { capital: cfg.capital, progress: (i, n, s) => process.stderr.write(`\r[${i}/${n}] ${s.padEnd(14)}`) });
    process.stderr.write("\n");
    fs.writeFileSync("backtest.json", JSON.stringify(res, null, 1)); saveResult("backtest", res);
    console.log(`Backtest ${res.period.from} to ${res.period.to}: ${res.taken} trades, win rate ${res.stats.win_rate_pct}%, CAGR ${res.stats.cagr_pct}%, max drawdown ${res.stats.max_drawdown_pct}%. Saved backtest.json`);
  } else {
    const rep = JSON.parse(fs.readFileSync(a.out + ".json", "utf8"));
    if (cmd === "watch") {
      if (!a.demo) await prov.login();
      await watch(prov, rep, { intervalSec: +a.interval, ignoreHours: a["ignore-hours"], once: a.once });
    } else if (cmd === "order") {
      const c = rep.candidates.find((x) => x.symbol === (arg ?? "").toUpperCase());
      if (!c) { console.log("symbol not in report"); process.exit(1); }
      const qty = c.sizing?.qty ?? 0;
      if (qty < 1) { console.log(`${c.symbol}: no sized quantity (${c.sizing?.skipped ?? "not a Strong candidate"})`); process.exit(0); }
      const p = c.plan;
      console.log(`\nPROPOSED ORDER: BUY ${qty} ${c.symbol} @ ${p.entry} LIMIT CNC (risk Rs ${c.sizing.capital_at_risk}, SL ${p.stop}, target ${p.target})`);
      if (!a.live) console.log("dry-run: nothing sent. Re-run with --live to enable placement.");
      else {
        await prov.login();
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const ans = await rl.question(`Type the symbol '${c.symbol}' to confirm and SEND this REAL order: `); rl.close();
        if (ans.trim() !== c.symbol) console.log("Cancelled.");
        else { console.log("Result:", await prov.placeOrder({ exchange: "NSE", tradingsymbol: c.symbol, transaction_type: "BUY",
          quantity: qty, product: "CNC", order_type: "LIMIT", price: p.entry, validity: "DAY" })); console.log("Now set your stop-loss (GTT) at", p.stop); }
      }
    }
  }
} finally { await prov.close(); }

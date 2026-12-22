const COLORS = { "Strong candidate": "#0a7d3b", Watchlist: "#b7791f", Observation: "#4a5568", Reject: "#9b2c2c" };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function consoleReport(rep, top = 15) {
  const r = rep.regime;
  console.log(`\nAlgoTradeBOT | ${rep.generated_at} | data: ${rep.data_source}`);
  console.log(`Market regime: ${r.label} (${r.score}/15) ${r.notes.join("; ")}`);
  console.log("Counts:", JSON.stringify(rep.counts));
  console.log("Top sectors:", rep.sectors.slice(0, 3).map((s) => `${s.sector} ${s.score}`).join(", "));
  console.table(rep.candidates.slice(0, top).map((c) => ({ symbol: c.symbol, score: c.score, rating: c.rating,
    setup: c.setup, entry: c.plan.entry, stop: c.plan.stop, target: c.plan.target, rr: c.plan.rr, qty: c.sizing?.qty ?? "-" })));
  if (rep.warnings.length) console.log(`${rep.warnings.length} warnings (see report).`);
  console.log("\n" + rep.disclaimer);
}

// Strategy + recommendations block for the dashboard, derived only from the scan result.
export function strategyHtml(rep) {
  const c = rep.config ?? {}, r = rep.regime, cands = rep.candidates;
  const strong = cands.filter((x) => x.rating === "Strong candidate");
  const watch = cands.filter((x) => x.rating === "Watchlist").slice(0, 5);
  const act = [];
  if (!r.tradable) act.push(`Market regime is <b>${esc(r.label)}</b> (${r.score}/15). No new entries; keep the watchlist for when the regime turns.`);
  else if (!strong.length) act.push(`No <b>Strong candidate</b> today. The mandatory filters are strict by design, so do not force a trade. Use the watchlist levels below as alerts.`);
  else for (const s of strong) {
    const p = s.plan, z = s.sizing ?? {};
    const size = z.qty ? `buy <b>${z.qty} sh</b>` : `skipped (${esc(z.skipped ?? "sizing")})`;
    act.push(`<b>${esc(s.symbol)}</b>: ${size} · buy-stop above <b>${p.entry}</b> · stop <b>${p.stop}</b> (${p.stop_pct}%) · target <b>${p.target}</b> · R/R ${p.rr}. You set the stop-loss (GTT) yourself.`);
  }
  const watchLines = watch.map((s) => {
    const why = s.filters_failed.length ? s.filters_failed.join(", ") : `score ${s.score} below Strong threshold ${c.strong}`;
    return `<tr><td><b>${esc(s.symbol)}</b></td><td>${s.score}</td><td>${s.setup}</td><td>buy-stop above ${s.plan.entry}</td><td>${esc(why)}</td></tr>`;
  }).join("");
  const rules = [
    `Method: six layers (regime 15, sector 15, relative strength 20, technical 20, volume 15, risk/reward 15) → 100-point score.`,
    `Strong needs score ≥ ${c.strong} and every mandatory filter passed: regime, liquidity, EMA50 trend, relative strength vs Nifty 200, R/R ≥ ${c.minRR}, RSI ≤ ${c.maxRSI}, valid setup.`,
    `Risk ${c.riskPerTradePct}% of ₹${Number(c.capital ?? 0).toLocaleString("en-IN")} per trade; max ${c.maxPositions} positions, ${c.maxSectorPositions} per sector, ${c.maxTotalExposurePct}% total exposure.`,
    `Watchlist ≥ ${c.watch}, Observation ≥ ${c.observe}. Thresholds are proposed and not backtested. Paper-trade first.`,
  ];
  return `<h2>Strategy &amp; recommendations</h2>
<div class=rec><h3>Action today</h3><ul>${act.map((a) => `<li>${a}</li>`).join("")}</ul>
${watch.length ? `<h3>Watchlist: what blocks each name</h3><table><tr><th>Stock<th>Score<th>Setup<th>Trigger<th>Blocked by</tr>${watchLines}</table>` : ""}
<h3>Rules this scan applied</h3><ul>${rules.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
}

export function htmlReport(rep) {
  const rows = rep.candidates.filter((c) => c.rating !== "Reject").map((c) => {
    const p = c.plan, s = c.sizing ?? {};
    const sz = s.qty ? `${s.qty} sh · risk ₹${s.capital_at_risk.toLocaleString("en-IN")}` : esc(s.skipped ?? "—");
    const bd = Object.entries(c.breakdown).map(([k, v]) => `${k.slice(0, 3)}:${v}`).join(" ");
    const why = esc(c.reasons.join(", ")) + (c.filters_failed.length ? ` <b>⚠ ${esc(c.filters_failed.join(", "))}</b>` : "");
    return `<tr><td><b>${esc(c.symbol)}</b><br><small>${esc(c.sector)}</small></td><td>${c.score}</td>
<td style="color:${COLORS[c.rating]};font-weight:600">${c.rating}</td><td>${c.setup}</td><td>${p.entry}</td>
<td>${p.stop} <small>(${p.stop_pct}%)</small></td><td>${p.target}</td><td>${p.rr}</td><td>${sz}</td><td><small>${bd}</small></td><td><small>${why}</small></td></tr>`;
  }).join("");
  const sect = rep.sectors.map((s) => `<tr><td>${esc(s.sector)}</td><td>${s.score}/15</td><td>${Math.round(s.breadth * 100)}%</td><td>${(s.excess_63d_median * 100).toFixed(1)}%</td></tr>`).join("");
  const r = rep.regime;
  return `<!doctype html><meta charset=utf-8><title>AlgoTradeBOT</title>
<style>body{font:14px system-ui;margin:24px;color:#1a202c}table{border-collapse:collapse;width:100%;margin:12px 0}
td,th{border-bottom:1px solid #e2e8f0;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f7fafc}
.pill{padding:3px 10px;border-radius:12px;background:#edf2f7}.warn{background:#fffbea;padding:8px;border-left:4px solid #ecc94b}
.rec{background:#f0fff4;padding:4px 16px 8px;border-left:4px solid #0a7d3b;border-radius:4px}.rec h3{margin:12px 0 4px}</style>
<h1>AlgoTradeBOT</h1><p>${rep.generated_at} · data: <b>${esc(rep.data_source)}</b></p>
<p>Market regime: <span class=pill><b>${r.label}</b> ${r.score}/15</span> ${esc(r.notes.join("; "))} · ${Object.entries(rep.counts).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
${strategyHtml(rep)}
<h2>Sector strength</h2><table><tr><th>Sector<th>Score<th>% above EMA50<th>Median 63d excess vs Nifty</tr>${sect}</table>
<h2>Ranked opportunities</h2><table><tr><th>Stock<th>Score<th>Rating<th>Setup<th>Entry<th>Stop<th>Target<th>R/R<th>Sizing<th>Layers<th>Notes</tr>${rows}</table>
<div class=warn>${esc(rep.disclaimer)}</div><details><summary>${rep.warnings.length} data warnings</summary><pre>${esc(rep.warnings.join("\n"))}</pre></details>`;
}

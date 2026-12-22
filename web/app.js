// AlgoTradeBOT dashboard. Plain ES modules, no build step, no third-party code.
// All strings from the API go through esc()/textContent; nothing here can place an order.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => (n == null || Number.isNaN(n) ? "n/a" : (n < 0 ? "-₹" : "₹") + inr.format(Math.abs(Math.round(n))));
const n2 = (n) => (n == null ? "n/a" : inr2.format(n));
const pct = (n, d = 2) => (n == null ? "n/a" : (n > 0 ? "+" : "") + n.toFixed(d) + "%");
const arrow = (n) => (n > 0 ? "▲" : n < 0 ? "▼" : "■");
const cls = (n) => (n > 0 ? "up" : n < 0 ? "dn" : "mut");
const api = async (p, o) => { const r = await fetch(p, o); if (r.status === 401) { location.replace("/login"); throw new Error("Signed out"); } const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j; };
const post = (p, body = {}) => api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const IST = { timeZone: "Asia/Kolkata" };
const tFmt = (t) => new Date(t).toLocaleTimeString("en-IN", { ...IST, hour: "2-digit", minute: "2-digit", hour12: false });
const dFmt = (t) => new Date(t).toLocaleDateString("en-IN", { ...IST, day: "2-digit", month: "short" });
const dtFmt = (t) => `${dFmt(t)} ${tFmt(t)}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const COL = ["--blue", "--orange", "--aqua", "--yellow", "--magenta"].map(css);
const RATING = { "Strong candidate": ["Strong", "p-strong", "●"], Watchlist: ["Watchlist", "p-watch", "◐"], Observation: ["Observation", "p-obs", "○"], Reject: ["Reject", "p-rej", "✕"] };
const pill = (r) => { const [l, c, i] = RATING[r] ?? [r, "p-wait", "·"]; return `<span class="pill ${c}">${i} ${l}</span>`; };
const TRIG = { WAIT: ["p-wait", "·"], NEAR: ["p-near", "◐"], TRIGGERED: ["p-trig", "●"], CHASED: ["p-chase", "▲"], INVALID: ["p-inv", "✕"], "NO DATA": ["p-wait", "?"] };
const tpill = (s) => `<span class="pill ${(TRIG[s] ?? TRIG.WAIT)[0]}">${(TRIG[s] ?? TRIG.WAIT)[1]} ${esc(s)}</span>`;

const S = { report: null, market: null, portfolio: null, settings: { capital: 50000, riskPerTradePct: 1 }, status: {}, triggers: null, backtest: null, intraday: null, paper: null, intradayLive: null, job: null, errors: {} };
const approvals = { get: () => JSON.parse(localStorage.getItem("bsai.approved") ?? "{}"), set: (o) => localStorage.setItem("bsai.approved", JSON.stringify(o)) };

// ------------------------------------------------------------------ charts
function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }
const tipEl = (host) => { let t = $(".tip", host); if (!t) { t = document.createElement("div"); t.className = "tip"; t.hidden = true; host.appendChild(t); } return t; };

// series: [{name,color,pts:[{x,y,label}]}]; opts: {yfmt,h,ref,refLabel,lines:[{y,label,color}],area,end,xticks}
function lineChart(host, series, o = {}) {
  host.classList.add("chart"); host.querySelector("svg")?.remove();
  const W = 680, H = o.h ?? 250, m = { l: 58, r: o.end || o.lines ? 96 : 14, t: 10, b: 24 }, yf = o.yfmt ?? n2;
  const all = series.flatMap((s) => s.pts); if (!all.length) { host.innerHTML = '<div class="empty">No data</div>'; return; }
  const extra = [...(o.lines ?? []).map((l) => l.y), ...(o.ref != null ? [o.ref] : []), ...(o.area ? [0] : [])];
  const ys = all.map((p) => p.y).concat(extra); let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const x0 = Math.min(...all.map((p) => p.x)), x1 = Math.max(...all.map((p) => p.x)), pad = (y1 - y0) * 0.06 || 1; y0 -= pad; y1 += pad;
  const step = niceStep((y1 - y0) / 4), X = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r), Y = (y) => m.t + (1 - (y - y0) / (y1 - y0)) * (H - m.t - m.b);
  let g = "";
  for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${css("--grid")}"/><text class="tick" x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${esc(yf(v))}</text>`;
  const base = series[0].pts; const nt = Math.min(o.xticks ?? 5, base.length);
  for (let k = 0; k < nt; k++) { const p = base[Math.round((k * (base.length - 1)) / Math.max(nt - 1, 1))]; g += `<text class="tick" x="${X(p.x)}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === nt - 1 ? "end" : "middle"}">${esc(p.label)}</text>`; }
  if (o.ref != null) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(o.ref)}" y2="${Y(o.ref)}" stroke="${css("--axis")}" stroke-dasharray="4 4"/><text x="${W - m.r + 6}" y="${Y(o.ref) + 4}">${esc(o.refLabel ?? "")}</text>`;
  for (const l of o.lines ?? []) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(l.y)}" y2="${Y(l.y)}" stroke="${l.color}" stroke-dasharray="5 4" stroke-width="1.5"/><text x="${W - m.r + 6}" y="${Y(l.y) + 4}">${esc(l.label)}</text>`;
  series.forEach((s) => {
    const d = s.pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
    if (o.area) g += `<path d="${d}L${X(s.pts.at(-1).x)},${Y(0)}L${X(s.pts[0].x)},${Y(0)}Z" fill="${s.color}" opacity=".22"/>`;
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (o.end) { const p = s.pts.at(-1); g += `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="4" fill="${s.color}" stroke="${css("--card")}" stroke-width="2"/><text x="${X(p.x) + 8}" y="${Y(p.y) + 4}" style="fill:${css("--t1")}">${esc(s.name)}</text>`; }
  });
  g += `<g class="cross" hidden><line y1="${m.t}" y2="${H - m.b}" stroke="${css("--axis")}"/></g>`;
  host.insertAdjacentHTML("afterbegin", `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label ?? "chart")}" tabindex="0">${g}<rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/></svg>`);
  const svg = $("svg", host), cross = $(".cross", svg), tip = tipEl(host);
  const show = (i) => {
    const p0 = base[i]; if (!p0) return; const cx = X(p0.x); cross.removeAttribute("hidden"); $("line", cross).setAttribute("x1", cx); $("line", cross).setAttribute("x2", cx);
    cross.querySelectorAll("circle").forEach((c) => c.remove());
    const rows = series.map((s) => { const p = s.pts.find((q) => q.x === p0.x) ?? s.pts[i]; if (p) cross.insertAdjacentHTML("beforeend", `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="4.5" fill="${s.color}" stroke="${css("--card")}" stroke-width="2"/>`);
      return p ? `<div><i style="display:inline-block;width:12px;height:3px;background:${s.color};margin-right:6px;vertical-align:middle"></i><b style="display:inline">${esc((o.tipfmt ?? yf)(p.y))}</b> <span>${series.length > 1 ? esc(s.name) : ""}</span></div>` : ""; }).join("");
    tip.innerHTML = `<span>${esc(p0.tip ?? p0.label)}</span>${rows}`; tip.hidden = false;
    const r = svg.getBoundingClientRect(), hr = host.getBoundingClientRect();
    tip.style.left = Math.min(Math.max((cx / W) * r.width + (r.left - hr.left), 60), hr.width - 60) + "px"; tip.style.top = (Y(p0.y ?? 0) / H) * r.height + (r.top - hr.top) + "px";
  };
  let cur = base.length - 1;
  svg.addEventListener("pointermove", (e) => { const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * W; let b = 0, bd = 1e9;
    base.forEach((p, i) => { const d = Math.abs(X(p.x) - x); if (d < bd) { bd = d; b = i; } }); cur = b; show(b); });
  svg.addEventListener("pointerleave", () => { cross.setAttribute("hidden", ""); tip.hidden = true; });
  svg.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") cur = Math.max(cur - 1, 0); else if (e.key === "ArrowRight") cur = Math.min(cur + 1, base.length - 1); else return; e.preventDefault(); show(cur); });
}

// items: [{label,value,color,tip}]; draws bars from the zero line, rounded at the data end.
function barChart(host, items, o = {}) {
  host.classList.add("chart"); host.querySelector("svg")?.remove();
  const W = 680, H = o.h ?? 230, m = { l: 12, r: 12, t: 24, b: 30 }, vf = o.vfmt ?? n2;
  const v0 = Math.min(0, ...items.map((i) => i.value)), v1 = Math.max(0, ...items.map((i) => i.value)) || 1;
  const Y = (v) => m.t + (1 - (v - v0) / (v1 - v0 || 1)) * (H - m.t - m.b), bw = Math.min(90, ((W - m.l - m.r) / items.length) * 0.6), zero = Y(0);
  let g = `<line x1="${m.l}" x2="${W - m.r}" y1="${zero}" y2="${zero}" stroke="${css("--axis")}"/>`;
  if (o.ref != null) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(o.ref)}" y2="${Y(o.ref)}" stroke="${css("--t3")}" stroke-dasharray="4 4"/><text x="${W - m.r}" y="${Y(o.ref) - 5}" text-anchor="end">${esc(o.refLabel ?? "")}</text>`;
  items.forEach((it, i) => {
    const cx = m.l + ((i + 0.5) * (W - m.l - m.r)) / items.length, x = cx - bw / 2, y = Y(it.value), up = it.value >= 0, h = Math.max(Math.abs(y - zero), 1), r = Math.min(4, h);
    const d = up ? `M${x},${zero}V${zero - h + r}Q${x},${zero - h} ${x + r},${zero - h}H${x + bw - r}Q${x + bw},${zero - h} ${x + bw},${zero - h + r}V${zero}Z`
      : `M${x},${zero}V${zero + h - r}Q${x},${zero + h} ${x + r},${zero + h}H${x + bw - r}Q${x + bw},${zero + h} ${x + bw},${zero + h - r}V${zero}Z`;
    g += `<g class="bar" data-i="${i}" tabindex="0"><rect x="${x - 10}" y="${m.t}" width="${bw + 20}" height="${H - m.t - m.b}" fill="transparent"/><path d="${d}" fill="${it.color}"/>` +
      `<text x="${cx}" y="${up ? zero - h - 6 : zero + h + 14}" text-anchor="middle" style="fill:${css("--t1")};font-weight:600">${esc(vf(it.value))}</text></g>` +
      `<text x="${cx}" y="${H - 8}" text-anchor="middle">${esc(it.label)}</text>`;
  });
  host.insertAdjacentHTML("afterbegin", `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label ?? "bar chart")}">${g}</svg>`);
  const tip = tipEl(host);
  host.querySelectorAll(".bar").forEach((el) => { const it = items[+el.dataset.i], on = () => { tip.innerHTML = `<b>${esc(vf(it.value))}</b><span>${esc(it.tip ?? it.label)}</span>`; tip.hidden = false;
    const r = el.getBoundingClientRect(), hr = host.getBoundingClientRect(); tip.style.left = r.left - hr.left + r.width / 2 + "px"; tip.style.top = r.top - hr.top + "px"; el.style.opacity = 0.85; };
    el.addEventListener("pointerenter", on); el.addEventListener("focus", on); const off = () => { tip.hidden = true; el.style.opacity = 1; }; el.addEventListener("pointerleave", off); el.addEventListener("blur", off); });
}

function donut(host, items, centre) {
  const R = 52, C = 2 * Math.PI * R, tot = items.reduce((a, i) => a + i.value, 0) || 1; let off = 0, g = "";
  items.forEach((it) => { const len = (it.value / tot) * C, gap = items.length > 1 ? 2 : 0;
    g += `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${it.color}" stroke-width="18" stroke-dasharray="${Math.max(len - gap, 0.5)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${esc(it.label)}: ${esc(money(it.value))} (${((it.value / tot) * 100).toFixed(1)}%)</title></circle>`; off += len; });
  host.innerHTML = `<svg viewBox="0 0 140 140" role="img" aria-label="Allocation">${g}<text x="70" y="68" text-anchor="middle" style="fill:${css("--t1")};font:600 15px system-ui">${esc(centre[0])}</text><text x="70" y="84" text-anchor="middle" style="fill:${css("--t2")};font:11px system-ui">${esc(centre[1])}</text></svg>` +
    `<div class="legend">${items.map((i) => `<span><i class="sw" style="background:${i.color}"></i>${esc(i.label)} · ${esc(money(i.value))} (${((i.value / tot) * 100).toFixed(0)}%)</span>`).join("")}</div>`;
}

// ----------------------------------------------------------------- helpers
const card = (title, body, { cls: c = "c4", right = "", id = "" } = {}) => `<section class="card ${c}" ${id ? `id="${id}"` : ""}><header><h2>${title}</h2>${right}</header>${body}</section>`;
const kpi = (l, v, n, c = "") => `<div class="card kpi"><div class="l">${l}</div><div class="v ${c}">${v}</div><div class="n">${n}</div></div>`;
const cands = () => S.report?.candidates ?? [];
const planBase = () => { const k = S.portfolio;
  if (k?.connected && k.value + k.cash > 0) return { mode: "kite", value: k.value + k.cash, cash: k.cash, invested: k.invested, pnl: k.pnl, holdings: k.holdings };
  return { mode: "plan", value: S.settings.capital, cash: S.settings.capital, invested: 0, pnl: 0, holdings: [] }; };
const vol = () => { const v = S.market?.["INDIA VIX"]?.price; return v == null ? null : { v, label: v < 13 ? "Low" : v < 18 ? "Moderate" : v < 25 ? "Elevated" : "High" }; };
const scenarios = [["Bearish", -5, css("--red")], ["Conservative", 8, COL[2]], ["Moderate", 12, COL[0]], ["Aggressive", 16, COL[3]]];
const stale = () => S.report && S.report.config.capital !== S.settings.capital;
const asOf = () => (S.report ? new Date(S.report.generated_at).toLocaleString("en-IN", IST) : "");
const noReport = () => `<div class="note warn"><b>No scan yet.</b> Run a scan to populate this page. <button class="btn" data-act="scan">Run scan now</button></div>`;
const sizeNote = () => (stale() ? `<div class="note warn" style="margin-bottom:14px">The last scan sized positions for <b>${money(S.report.config.capital)}</b>, but your plan is <b>${money(S.settings.capital)}</b>. <button class="btn" data-act="scan">Re-run scan</button></div>` : "");

// Suitability: how well a setup suits a swing trade right now (0-100). Ranks the screen; it is not a buy signal.
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function suitability(c, cfg) {
  const m = c.metrics, p = c.plan, rr = p.rr ?? 0, fails = c.filters_failed.length;
  const parts = [
    ["Engine score", 30, clamp01((c.score - 60) / 30)],
    ["Reward vs risk", 25, clamp01(rr / 2.5)],
    ["Not overextended", 15, m.rsi <= 70 ? 1 : clamp01((cfg.maxRSI - m.rsi) / (cfg.maxRSI - 70))],
    ["Tight stop", 10, clamp01((9 - p.stop_pct) / 5)],
    ["Volume interest", 10, clamp01((m.rvol - 0.5) / 1.0)],
    ["Beating Nifty", 10, clamp01(m.excess_63 / 0.1)],
  ];
  const fit = parts.reduce((a, [, w, v]) => a + w * v, 0);
  const good = [], warn = [];
  if (!fails) good.push("passes every rule");
  const other = c.filters_failed.filter((f) => !f.startsWith("R/R"));
  if (other.length) warn.push(`fails: ${other.join(", ")}`);
  good.push(`${c.setup.toLowerCase()} setup, score ${c.score}`);
  if (rr >= cfg.minRR) good.push(`reward/risk ${rr}`); else warn.push(`reward/risk only ${rr} (needs ${cfg.minRR})`);
  if (m.rsi <= 70) good.push(`RSI ${m.rsi.toFixed(0)}, not stretched`); else warn.push(`RSI ${m.rsi.toFixed(0)} is stretched`);
  if (p.stop_pct <= 5) good.push(`tight stop (${p.stop_pct}%)`); else if (p.stop_pct >= 7) warn.push(`wide stop (${p.stop_pct}%)`);
  if (m.rvol >= 1.5) good.push(`volume ${m.rvol.toFixed(1)}x normal`); else if (m.rvol < 0.7) warn.push(`light volume (${m.rvol.toFixed(1)}x)`);
  if (m.excess_63 >= 0.05) good.push(`beating Nifty by ${(m.excess_63 * 100).toFixed(0)}% over 63d`);
  return { fit: Math.round(fit), good, warn, parts };
}
const rankSwing = (list, cfg) => list.map((c) => ({ c, s: suitability(c, cfg) }))
  .sort((a, b) => (a.c.filters_failed.length > 0) - (b.c.filters_failed.length > 0) || b.s.fit - a.s.fit);

function recommendation() {
  const r = S.report; if (!r) return noReport();
  const strong = r.candidates.filter((c) => c.rating === "Strong candidate"), watch = r.candidates.filter((c) => c.rating === "Watchlist").slice(0, 3);
  let head, items = [];
  if (!r.regime.tradable) { head = `<b>Stand aside.</b> Market regime is ${esc(r.regime.label)}; the engine blocks new swing entries.`; }
  else if (strong.length) {
    head = `<b>${strong.length} Strong candidate${strong.length > 1 ? "s" : ""}.</b> Use buy-stop orders at the entry; skip if price opens above the chase limit.`;
    items = strong.map((c) => `<li><b>${esc(c.symbol)}</b> buy-stop ${n2(c.plan.entry)} · stop ${n2(c.plan.stop)} · target ${n2(c.plan.target)} · R/R ${c.plan.rr}${c.sizing?.qty ? ` · qty ${c.sizing.qty} (${money(c.sizing.position_value)})` : ` · not sized (${esc(c.sizing?.skipped ?? "n/a")})`}</li>`);
  } else {
    head = `<b>No Strong candidate today - don't force a trade.</b> Regime is ${esc(r.regime.label)} (${r.regime.score}/15), so conditions are fine, but no stock passes every rule.`;
    items = watch.map((c) => `<li><b>${esc(c.symbol)}</b> (${c.score}) blocked by: ${esc(c.filters_failed.join(", ") || "score below 85")}</li>`);
  }
  return `<section class="card c12 rec"><header><h2>Today's recommendation</h2><span class="faint mini">Scan ${esc(asOf())} · ${esc(r.data_source)}</span></header><div>${head}</div>${items.length ? `<ul>${items.join("")}</ul>` : ""}</section>`;
}

// ------------------------------------------------------------------- pages
const marketCard = () => card("Market snapshot", `<div class="rows">${["NIFTY 50", "NIFTY BANK", "INDIA VIX"].map((s) => { const q = S.market?.[s];
  if (!q || q.error) return `<div><span>${s}</span><span class="faint">unavailable</span></div>`; const ch = q.price - q.prev;
  return `<div><span>${s}</span><span><b>${n2(q.price)}</b> <span class="${s === "INDIA VIX" ? (ch > 0 ? "dn" : "up") : cls(ch)}">${arrow(ch)} ${n2(Math.abs(ch))} (${pct((ch / q.prev) * 100)})</span></span></div>`; }).join("")}</div>`,
  { right: `<span class="faint mini">${S.status.market_open ? "delayed, ~30s" : "last close"}</span>` });

const regimeCard = () => { const r = S.report?.regime, v = vol(); if (!r) return card("Market regime", noReport());
  const trend = r.score >= 11 ? "Up" : r.score >= 7 ? "Sideways" : "Down", str = r.score >= 12 ? "High" : r.score >= 8 ? "Medium" : "Low";
  return card("Market regime (engine)", `<div class="stack"><div style="font-size:22px;font-weight:650" class="${r.tradable ? "up" : "dn"}">${arrow(r.tradable ? 1 : -1)} ${esc(r.label)}</div>
  <dl class="kv"><dt>Trend</dt><dd>${trend}</dd><dt>Strength</dt><dd>${str} (${r.score}/15)</dd><dt>Volatility (India VIX)</dt><dd>${v ? `${v.label} (${v.v.toFixed(2)})` : "n/a"}</dd><dt>New entries</dt><dd>${r.tradable ? "Allowed" : "Blocked"}</dd></dl>
  ${r.notes.length ? `<div class="faint mini">${esc(r.notes.join("; "))}</div>` : ""}</div>`); };

const signalsCard = () => { const c = S.report?.counts; if (!c) return card("Signals today", noReport());
  return card("Signals today", `<div class="stats"><div><b class="up">${c["Strong candidate"]}</b><span>Strong</span></div><div><b style="color:${COL[0]}">${c.Watchlist}</b><span>Watchlist</span></div><div><b class="mut">${c.Observation}</b><span>Observe</span></div><div><b class="dn">${c.Reject}</b><span>Reject</span></div></div>
  <p class="faint mini" style="margin:12px 0 0">Out of ${cands().length} NSE stocks scanned. "Strong" = score ≥ 85 and every mandatory rule passes. This is a screen, not a buy/sell call.</p>`); };

function allocationData() { const b = planBase(), items = []; let used = 0, i = 0;
  for (const h of b.holdings) { const v = h.last * h.qty; items.push({ label: h.symbol + " (held)", value: v, color: COL[i++ % 5] }); used += v; }
  for (const c of cands().filter((x) => x.sizing?.qty > 0)) { items.push({ label: c.symbol + " (planned)", value: c.sizing.position_value, color: COL[i++ % 5] }); used += c.sizing.position_value; }
  items.push({ label: "Cash", value: Math.max(b.value - used, 0), color: css("--axis") }); return { items, base: b }; }

const shortlistTable = (n = 8) => { const rows = cands().slice(0, n);
  return `<div class="scroll"><table><thead><tr><th>#</th><th>Stock</th><th class="r">Price</th><th class="r">Score</th><th>Rating</th><th>Setup</th><th class="r">Entry zone</th></tr></thead><tbody>${rows.map((c, i) =>
    `<tr class="click" data-stock="${esc(c.symbol)}"><td>${i + 1}</td><td><b>${esc(c.symbol)}</b><div class="faint mini">${esc(c.sector)}</div></td><td class="r">${n2(c.metrics.close)}</td><td class="r">${c.score}</td><td>${pill(c.rating)}</td><td>${esc(c.setup)}</td><td class="r">${n2(c.plan.entry)}–${n2(c.plan.max_chase_price)}</td></tr>`).join("")}</tbody></table></div>
  <p class="faint mini" style="margin:8px 0 0">P/E and ROE are not shown: the free data source has no fundamentals. Entry zone = buy-stop to chase limit.</p>`; };

const rangeTabs = (id, cur = "1D") => `<div class="seg" id="${id}">${["1D", "1W", "1M", "3M", "1Y"].map((r) => `<button data-r="${r}" class="${r === cur ? "on" : ""}">${r}</button>`).join("")}</div>`;
async function loadIndexChart(host, symbol, range) {
  host.classList.add("reload");
  try { const d = await api(`/api/chart?symbol=${encodeURIComponent(symbol)}&range=${range}`); const intra = range === "1D" || range === "1W";
    const pts = d.pts.map((p, i) => ({ x: i, y: p.c, label: range === "1D" ? tFmt(p.t) : dFmt(p.t), tip: intra ? dtFmt(p.t) : dFmt(p.t) }));
    lineChart(host, [{ name: symbol, color: COL[0], pts }], { ref: range === "1D" ? d.prev : null, refLabel: "prev close", label: `${symbol} ${range}`, tipfmt: n2, yfmt: (v) => inr.format(Math.round(v)) });
  } catch (e) { host.innerHTML = `<div class="empty">Chart unavailable: ${esc(e.message)}</div>`; }
  host.classList.remove("reload");
}
function bindRange(id, host, symbol) { $(`#${id}`).addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; $(`#${id} .on`).classList.remove("on"); b.classList.add("on"); loadIndexChart(host, symbol, b.dataset.r); }); }

function projectionBars(host, v) { barChart(host, scenarios.map(([n, r, c]) => ({ label: `${n} ${r > 0 ? "+" : ""}${r}%`, value: v * (1 + r / 100) ** 5, color: c, tip: `${n}: ${r}% a year for 5 years from ${money(v)}` })), { vfmt: money, ref: v, refLabel: "starting capital", label: "5-year projection" }); }

function triggersTable(items, compact = false) {
  if (!items?.length) return `<div class="empty">No trade plans to watch. Run a scan first.</div>`;
  return `<div class="scroll"><table><thead><tr><th>Stock</th><th>Rating</th><th class="r">Price</th><th class="r">Buy-stop</th><th class="r">Away</th><th class="r">Stop</th><th class="r">Target</th><th>Status</th>${compact ? "" : "<th>Blocked by</th>"}</tr></thead><tbody>${items.map((t) =>
    `<tr class="click" data-stock="${esc(t.symbol)}"><td><b>${esc(t.symbol)}</b></td><td>${pill(t.rating)}</td><td class="r">${t.ltp == null ? "n/a" : n2(t.ltp)}</td><td class="r">${n2(t.plan.entry)}</td><td class="r">${t.dist_pct == null ? "n/a" : pct(t.dist_pct)}</td><td class="r">${n2(t.plan.stop)}</td><td class="r">${n2(t.plan.target)}</td><td>${tpill(t.status)}</td>${compact ? "" : `<td class="mini mut">${esc(t.blocked.join(", ") || "none")}</td>`}</tr>`).join("")}</tbody></table></div>`;
}

const pages = {
  overview(v) {
    const b = planBase(), tgt = b.value * 1.12 ** 5, a = allocationData();
    v.innerHTML = `<h1>Overview</h1><p class="sub">Portfolio, market regime, P&amp;L and alerts. ${b.mode === "plan" ? `Showing your <b>planned capital</b> (${money(b.value)}); your Kite account holds no cash or shares yet.` : "Live from your Kite account."}</p>${sizeNote()}
    ${recommendation()}<div style="height:14px"></div>
    <div class="kpis">${kpi("Portfolio value", money(b.value), b.mode === "plan" ? "planned capital" : "cash + holdings")}${kpi("Total P&L", money(b.pnl), b.invested ? pct((b.pnl / b.invested) * 100) : "no open positions", cls(b.pnl))}${kpi("Available cash", money(b.cash), `${b.value ? ((b.cash / b.value) * 100).toFixed(0) : 0}% of portfolio`)}${kpi("Invested", money(b.invested), `${b.holdings.length} holdings`)}${kpi("5Y target (12% CAGR)", money(tgt), "illustrative, not a forecast")}</div>
    <div class="grid">${marketCard()}${regimeCard()}${signalsCard()}
    ${card("Portfolio allocation", `<div class="donutwrap" id="alloc"></div><p class="faint mini" style="margin:8px 0 0">Planned positions come from Strong candidates sized at ${S.settings.riskPerTradePct}% risk each.</p>`, { cls: "c4" })}
    ${card(`Shortlisted stocks <span class="faint">(top by score)</span>`, S.report ? shortlistTable() : noReport(), { cls: "c8", right: `<a class="mini" href="#/swing">All opportunities →</a>` })}
    ${card("NIFTY 50", `<div id="ch"></div>`, { cls: "c6", right: rangeTabs("rg") })}
    ${card("5-year portfolio projection", `<div id="proj"></div><p class="faint mini" style="margin:6px 0 0">Compounding ${money(b.value)} at fixed yearly rates. Scenarios, not predictions.</p>`, { cls: "c6" })}
    ${card("Upcoming triggers &amp; alerts", `<div id="trg"><div class="empty">Loading…</div></div>`, { cls: "c12", right: `<a class="mini" href="#/alerts">All alerts →</a>` })}</div>`;
    donut($("#alloc"), a.items, [money(a.base.value), a.items.length === 1 ? "100% cash" : "allocation"]);
    loadIndexChart($("#ch"), "NIFTY 50", "1D"); bindRange("rg", $("#ch"), "NIFTY 50"); projectionBars($("#proj"), b.value);
    $("#trg").innerHTML = triggersTable(S.triggers?.items?.slice(0, 6), true);
  },

  market(v) {
    const r = S.report, cs = cands(), n = cs.length || 1, below = cs.filter((c) => c.filters_failed.includes("below EMA50")).length, lag = cs.filter((c) => c.filters_failed.includes("lagging Nifty 200")).length, hot = cs.filter((c) => c.metrics.rsi > 70).length;
    const ex = (r?.sectors ?? []).map((s) => s.excess_63d_median), mx = Math.max(0.01, ...ex.map(Math.abs));
    const tile = (s) => { const t = s.excess_63d_median / mx, a = Math.min(Math.abs(t), 1), from = [43, 55, 80], to = t >= 0 ? [27, 100, 190] : [184, 58, 59], c = from.map((f, i) => Math.round(f + (to[i] - f) * a));
      return `<div class="tile" style="background:rgb(${c})" title="${esc(s.sector)}: ${pct(s.excess_63d_median * 100, 1)} vs Nifty 200 (63d), ${Math.round(s.breadth * 100)}% above EMA50"><b>${esc(s.sector)}</b><small>${arrow(s.excess_63d_median)} ${pct(s.excess_63d_median * 100, 1)} vs Nifty</small><br><small>${Math.round(s.breadth * 100)}% above EMA50 · ${s.n} stocks</small></div>`; };
    const bar = (l, x) => `<div><div class="rows"><div><span>${l}</span><b>${Math.round(x * 100)}%</b></div></div><div class="bar"><i style="width:${Math.round(x * 100)}%"></i></div></div>`;
    v.innerHTML = `<h1>Live Market</h1><p class="sub">Nifty, sector strength, market breadth and the stock scanner. Prices from Yahoo Finance (NSE), delayed.</p><div class="grid">${marketCard().replace("c4", "c4")}
    ${card("NIFTY 50", `<div id="ch"></div>`, { cls: "c8", right: rangeTabs("rg") })}
    ${card("Sector strength", r ? `<div class="heat">${r.sectors.map(tile).join("")}</div><div class="legend"><span><i class="sw" style="background:rgb(27,100,190)"></i>outperforming Nifty 200</span><span><i class="sw" style="background:rgb(184,58,59)"></i>lagging</span><span class="faint">Tile shows 63-day return vs Nifty 200.</span></div>` : noReport(), { cls: "c8" })}
    ${card("Market breadth", r ? `<div class="stack">${bar("Above EMA50", 1 - below / n)}${bar("Beating Nifty 200", 1 - lag / n)}${bar("RSI above 70 (stretched)", hot / n)}</div><p class="faint mini">Across ${cs.length} scanned stocks.</p>` : noReport(), { cls: "c4" })}</div>
    <h2 style="margin:6px 0 10px">Stock scanner</h2><div id="scanner"></div>`;
    loadIndexChart($("#ch"), "NIFTY 50", "1D"); bindRange("rg", $("#ch"), "NIFTY 50"); if (r) scanner($("#scanner"));
  },

  swing(v) {
    const r = S.report, ap = approvals.get();
    const ranked = r ? rankSwing(cands().filter((c) => c.rating === "Strong candidate" || c.rating === "Watchlist"), r.config) : [];
    const top = ranked.slice(0, 3), anyPass = ranked.some((x) => !x.c.filters_failed.length);
    const bestCards = top.map(({ c, s }, i) => `<div class="best ${i === 0 ? "first" : ""}" data-stock="${esc(c.symbol)}">
      <div class="bh"><span class="rank">#${i + 1}</span><b>${esc(c.symbol)}</b><span class="faint mini">${esc(c.sector)}</span><span class="fit">${s.fit}<small>/100 fit</small></span></div>
      <div class="mini mut">Buy-stop ${n2(c.plan.entry)} · stop ${n2(c.plan.stop)} · target ${n2(c.plan.target)} · R/R ${c.plan.rr}</div>
      <div class="why"><div class="gw">${s.good.map((t) => `<span class="tag ok">✓ ${esc(t)}</span>`).join("")}</div><div class="gw">${s.warn.map((t) => `<span class="tag no">✕ ${esc(t)}</span>`).join("")}</div></div></div>`).join("");
    v.innerHTML = `<h1>Swing Trading</h1><p class="sub">Opportunities ranked by how well they suit a swing trade today, with the reasons. Orders are never sent from this page.</p>${sizeNote()}${r ? recommendation() : noReport()}<div style="height:14px"></div>
    ${r && top.length ? card("Best suited right now", `<div class="note ${anyPass ? "" : "warn"}" style="margin-bottom:12px">${anyPass ? "Ranked first: stocks that pass every rule." : "<b>None of these passes every rule</b> (mainly reward/risk), so this is the <b>best of a weak field</b>, not a buy signal. Waiting is a valid choice."} Fit combines score, reward/risk, how stretched price is, stop size, volume and strength vs Nifty.</div><div class="bests">${bestCards}</div>`, { cls: "c12" }) + `<div style="height:14px"></div>` : ""}
    ${r ? card(`All opportunities, ranked <span class="faint">(${ranked.length})</span>`, `<div class="scroll"><table><thead><tr><th>#</th><th>Stock</th><th class="r">Fit</th><th>Rating</th><th class="r">Score</th><th>Setup</th><th class="r">Buy-stop</th><th class="r">Stop</th><th class="r">Target</th><th class="r">R/R</th><th class="r">Qty</th><th>Why it ranks here</th><th></th></tr></thead><tbody>${ranked.map(({ c, s }, i) =>
      `<tr class="${i < 3 ? "tophi" : ""}"><td class="mut">${i + 1}</td><td class="click" data-stock="${esc(c.symbol)}"><b>${esc(c.symbol)}</b><div class="faint mini">${esc(c.sector)}</div></td><td class="r"><div class="fitbar"><i style="width:${s.fit}%"></i></div>${s.fit}</td><td>${pill(c.rating)}</td><td class="r">${c.score}</td><td>${esc(c.setup)}</td><td class="r">${n2(c.plan.entry)}</td><td class="r">${n2(c.plan.stop)}<div class="faint mini">-${c.plan.stop_pct}%</div></td><td class="r">${n2(c.plan.target)}</td><td class="r ${c.plan.rr >= r.config.minRR ? "up" : "dn"}">${c.plan.rr}</td><td class="r">${c.sizing?.qty ?? "–"}</td><td class="mini"><span class="up">${esc(s.good.slice(0, 3).join(" · "))}</span>${s.warn.length ? `<div class="dn">${esc(s.warn.join(" · "))}</div>` : ""}</td><td><button class="btn ghost" data-ticket="${esc(c.symbol)}">${ap[c.symbol] ? "Approved ✓" : "Review"}</button></td></tr>`).join("")}</tbody></table></div>`, { cls: "c12" }) : ""}
    <div class="note" style="margin-top:14px"><b>How approval works.</b> "Review" opens a dry-run order ticket. Approving it saves the plan in this browser and tracks it under Alerts. To place a real order, use the CLI with your Kite login and the <code>--live</code> flag, which asks you to type the symbol to confirm.</div>`;
  },

  fundamentals(v) {
    const top = cands().slice(0, 25);
    v.innerHTML = `<h1>Fundamental Research</h1><p class="sub">Quality, valuation, earnings and dividends.</p>
    <div class="note warn" style="margin-bottom:14px"><b>Data gap.</b> P/E, ROE, earnings and quality ratios are not available from Yahoo's free API (it needs a login) or from your Kite plan, so they are shown as n/a rather than invented. Dividends are real, taken from Yahoo's dividend history. To add fundamentals, a source such as Screener.in export or NSE's results feed would need to be connected.</div>
    ${S.report ? card("Top 25 by swing score", `<div class="scroll"><table><thead><tr><th>Stock</th><th>Sector</th><th class="r">Technical quality (of 40)</th><th class="r">63d vs Nifty</th><th class="r">Volatility (ATR%)</th><th class="r">P/E</th><th class="r">ROE</th><th class="r">Earnings</th><th class="r">Dividend (12m)</th><th class="r">Yield</th></tr></thead><tbody>${top.map((c) => `<tr class="click" data-stock="${esc(c.symbol)}"><td><b>${esc(c.symbol)}</b></td><td class="mut">${esc(c.sector)}</td><td class="r">${(c.breakdown.relative_strength + c.breakdown.technical).toFixed(1)}</td><td class="r ${cls(c.metrics.excess_63)}">${arrow(c.metrics.excess_63)} ${pct(c.metrics.excess_63 * 100, 1)}</td><td class="r">${c.metrics.atr_pct}%</td><td class="r faint">n/a</td><td class="r faint">n/a</td><td class="r faint">n/a</td><td class="r" data-div="${esc(c.symbol)}">…</td><td class="r" data-yld="${esc(c.symbol)}">…</td></tr>`).join("")}</tbody></table></div><p class="faint mini">Technical quality = relative-strength score (20) + technical score (20) from the engine. It measures price behaviour, not business quality.</p>`, { cls: "c12" }) : noReport()}`;
    if (S.report) api("/api/dividends?symbols=" + top.map((c) => c.symbol).join(",")).then((rows) => rows.forEach((d) => {
      const a = $(`[data-div="${CSS.escape(d.symbol)}"]`), y = $(`[data-yld="${CSS.escape(d.symbol)}"]`); if (!a) return;
      if (d.error) { a.textContent = y.textContent = "n/a"; } else { a.textContent = d.payouts ? `₹${d.ttm_per_share} (${d.payouts}x)` : "none"; y.textContent = d.payouts ? d.yield_pct + "%" : "–"; } })).catch(() => $$all("[data-div],[data-yld]").forEach((e) => (e.textContent = "n/a")));
  },

  portfolio(v) {
    const b = planBase(), k = S.portfolio, a = allocationData(), yrs = [0, 1, 2, 3, 4, 5];
    v.innerHTML = `<h1>My Portfolio</h1><p class="sub">Holdings, allocation, returns and five-year projections.</p>
    ${k?.connected ? `<div class="note" style="margin-bottom:14px">Kite account <b>${esc(k.user)}</b> connected (read-only). ${k.holdings.length ? "" : "It currently holds no shares and shows ₹0 cash, so the plan below uses your planned capital."}</div>` : `<div class="note warn" style="margin-bottom:14px">Kite not connected: ${esc(k?.reason ?? "unknown")}. Showing planned capital only.</div>`}
    <div class="kpis">${kpi("Portfolio value", money(b.value), b.mode === "plan" ? "planned" : "live")}${kpi("Total P&L", money(b.pnl), "", cls(b.pnl))}${kpi("Cash", money(b.cash), "")}${kpi("Invested", money(b.invested), "")}${kpi("Holdings", b.holdings.length, "positions")}</div>
    <div class="grid">${card("Holdings", b.holdings.length ? `<div class="scroll"><table><thead><tr><th>Stock</th><th class="r">Qty</th><th class="r">Avg</th><th class="r">Last</th><th class="r">P&amp;L</th></tr></thead><tbody>${b.holdings.map((h) => `<tr><td><b>${esc(h.symbol)}</b></td><td class="r">${h.qty}</td><td class="r">${n2(h.avg)}</td><td class="r">${n2(h.last)}</td><td class="r ${cls(h.pnl)}">${arrow(h.pnl)} ${money(h.pnl)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No holdings yet.<br>Strong candidates appear as planned positions in the allocation.</div>`, { cls: "c6" })}
    ${card("Allocation", `<div class="donutwrap" id="alloc"></div>`, { cls: "c6" })}
    ${card("Five-year projection", `<div id="proj5"></div><div class="legend">${scenarios.map(([n, r, c]) => `<span><i style="background:${c}"></i>${n} ${r}%</span>`).join("")}</div><p class="faint mini">Illustrative compounding of ${money(b.value)}; returns are not guaranteed and the Bearish case shows a loss.</p>`, { cls: "c7" })}
    ${card("Scenario table", `<div class="scroll"><table><thead><tr><th>Scenario</th>${yrs.slice(1).map((y) => `<th class="r">Y${y}</th>`).join("")}</tr></thead><tbody>${scenarios.map(([n, r]) => `<tr><td>${n} (${r}%)</td>${yrs.slice(1).map((y) => `<td class="r">${money(b.value * (1 + r / 100) ** y)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`, { cls: "c5" })}</div>`;
    donut($("#alloc"), a.items, [money(a.base.value), "portfolio"]);
    lineChart($("#proj5"), scenarios.map(([n, r, c]) => ({ name: n, color: c, pts: yrs.map((y) => ({ x: y, y: b.value * (1 + r / 100) ** y, label: y ? `Year ${y}` : "Today" })) })), { end: true, yfmt: (x) => "₹" + inr.format(Math.round(x / 1000)) + "k", tipfmt: money, label: "Five-year projection" });
  },

  backtest(v) {
    const bt = S.backtest; const run = `<button class="btn" data-act="backtest">${bt ? "Re-run backtest" : "Run backtest"}</button>`;
    if (!bt || bt.error) { v.innerHTML = `<h1>Backtesting</h1><p class="sub">Historical performance, drawdown and win rate.</p><div class="note">No backtest yet. It replays the engine's rules over ~5 years of NSE history for the ${cands().length || "~90"} stocks (takes 2–4 minutes the first time). ${run}</div><div id="jobbar"></div>`; return; }
    const s = bt.stats, nb = bt.nifty_buy_hold;
    v.innerHTML = `<h1>Backtesting</h1><p class="sub">${esc(bt.period.from)} to ${esc(bt.period.to)} (${bt.period.years} years) · ${bt.taken} trades from ${bt.signals} signals · starting ${money(bt.capital)} ${run}</p><div id="jobbar"></div>
    <div class="kpis">${kpi("Win rate", s.win_rate_pct + "%", `${s.exits.target} targets · ${s.exits.stop} stops · ${s.exits.time} timed`)}${kpi("CAGR", pct(s.cagr_pct, 1), `Total ${pct(s.total_return_pct, 1)}`, cls(s.cagr_pct))}${kpi("Max drawdown", s.max_drawdown_pct + "%", `realised, at ${esc(s.max_drawdown_at)}`, "dn")}${kpi("Profit factor", s.profit_factor ?? "n/a", `avg win ${pct(s.avg_win_pct)} · avg loss ${pct(s.avg_loss_pct)}`)}${kpi("Nifty 50 buy &amp; hold", nb ? pct(nb.return_pct, 1) : "n/a", nb ? `${nb.from} to ${nb.to}` : "")}</div>
    <div class="grid">${card("Equity curve", `<div id="eq"></div>`, { cls: "c8" })}${card("Profit by year", `<div id="yr"></div>`, { cls: "c4" })}${card("Drawdown", `<div id="dd"></div>`, { cls: "c12" })}
    ${card("Recent trades", `<div class="scroll"><table><thead><tr><th>Stock</th><th>Setup</th><th>Entered</th><th>Exited</th><th class="r">Buy</th><th class="r">Sell</th><th>Exit</th><th class="r">P&amp;L</th></tr></thead><tbody>${bt.recent_trades.map((t) => `<tr><td><b>${esc(t.symbol)}</b></td><td>${esc(t.setup)}</td><td>${esc(t.entry_date)}</td><td>${esc(t.exit_date)}</td><td class="r">${n2(t.fill)}</td><td class="r">${n2(t.exit)}</td><td>${esc(t.reason)}</td><td class="r ${cls(t.pnl)}">${arrow(t.pnl)} ${money(t.pnl)}</td></tr>`).join("")}</tbody></table></div>`, { cls: "c7" })}
    ${card("Read this first", `<ul class="mut" style="margin:0;padding-left:18px">${bt.assumptions.map((x) => `<li style="margin:6px 0">${esc(x)}</li>`).join("")}</ul>`, { cls: "c5" })}</div>`;
    lineChart($("#eq"), [{ name: "Equity", color: COL[0], pts: bt.equity.map((p, i) => ({ x: i, y: p.equity, label: p.date.slice(0, 7), tip: p.date })) }], { yfmt: (x) => "₹" + inr.format(Math.round(x / 1000)) + "k", tipfmt: money, label: "Equity curve", ref: bt.capital, refLabel: "start" });
    barChart($("#yr"), bt.by_year.map((y) => ({ label: y.year, value: y.pnl, color: y.pnl >= 0 ? COL[0] : css("--red"), tip: `Realised P&L in ${y.year}` })), { vfmt: money, label: "Profit by year" });
    lineChart($("#dd"), [{ name: "Drawdown", color: css("--red"), pts: bt.drawdown.map((p, i) => ({ x: i, y: p.dd, label: p.date.slice(0, 7), tip: p.date })) }], { area: true, yfmt: (x) => x.toFixed(1) + "%", tipfmt: (x) => x.toFixed(2) + "%", h: 170, label: "Drawdown" });
  },

  day(v) {
    const d = S.intraday, run = `<button class="btn" data-act="intraday">${d ? "Re-run analysis" : "Run analysis"}</button>`;
    const head = `<h1>Day Trading</h1><p class="sub">Eleven intraday strategies tested on real 5-minute NSE bars, after brokerage, taxes and slippage. All positions are closed by 15:15. Orders are never sent from this page.</p><div id="jobbar"></div>`;
    if (!d) { v.innerHTML = head + `<div class="note">No analysis yet. It replays every strategy over the liquid stocks from your last scan (needs a scan first), using the price source chosen on Data Sources. With Kite it covers about two years and takes 5–8 minutes; with Yahoo only about 60 sessions. ${run}</div>`; return; }
    const st = d.strategies, edge = st.filter((x) => x.verdict.code === "edge"), best = [...st].sort((a, b) => (b.avg_r_net ?? -9) - (a.avg_r_net ?? -9))[0];
    const headline = edge.length ? `<div class="note"><b>${edge.length} of ${st.length} strategies</b> are positive after costs in both the earlier and the held-out later period: ${edge.map((x) => esc(x.name)).join(", ")}. Treat that as a lead to paper-trade, not proof.</div>`
      : `<div class="note warn"><b>No strategy shows a reliable edge after costs on this data.</b> Best was ${esc(best.name)} at ${best.avg_r_net} R per trade (t = ${best.t_stat}). Intraday costs and slippage take roughly ${r1avg(st.map((x) => x.cost_r))} R off every trade, which is why most simple intraday rules lose. Paper-trade before risking money, or skip a day.</div>`;
    v.innerHTML = head + `<p class="sub" style="margin-top:-6px">${esc(d.period.from)} to ${esc(d.period.to)} · ${d.period.sessions} sessions · ${d.symbols_used} stocks · ${esc(d.source)} ${run}</p>
    ${headline}<div style="height:14px"></div>
    <div class="kpis">${kpi("Strategies tested", st.length, `${st.reduce((a, x) => a + x.signals, 0).toLocaleString("en-IN")} signals`)}${kpi("With an edge", edge.length, "positive in both halves")}${kpi("Best net R / trade", best.avg_r_net, esc(best.name), cls(best.avg_r_net))}${kpi("Avg cost per trade", r1avg(st.map((x) => x.cost_r)) + " R", "brokerage + STT + slippage", "dn")}${kpi("Held-out from", esc(d.period.out_of_sample_from), "last third of sessions")}</div>
    <div class="grid">${card("Average result per trade, after costs (R)", `<div id="dayR"></div><p class="faint mini">R = the amount risked on a trade. +0.2 R means a 0.2-times-risk average gain. Bars left of zero lose money after costs.</p>`, { cls: "c12" })}
    ${card(`Strategy leaderboard <span class="faint">(click a row for the deep dive)</span>`, `<div class="scroll"><table><thead><tr><th>Strategy</th><th>Style</th><th class="r">Signals</th><th class="r">Win %</th><th class="r">Gross R</th><th class="r">Cost R</th><th class="r">Net R</th><th class="r">t-stat</th><th class="r">Earlier</th><th class="r">Held-out</th><th class="r">Return</th><th class="r">Max DD</th><th>Verdict</th></tr></thead><tbody>${st.map((x) => `<tr class="click" data-strat="${esc(x.id)}"><td><b>${esc(x.name)}</b></td><td class="mut">${esc(x.family)}</td><td class="r">${x.signals.toLocaleString("en-IN")}</td><td class="r">${x.win_pct}%</td><td class="r ${cls(x.avg_r_gross)}">${x.avg_r_gross}</td><td class="r dn">-${x.cost_r}</td><td class="r ${cls(x.avg_r_net)}"><b>${x.avg_r_net}</b></td><td class="r">${x.t_stat}</td><td class="r ${cls(x.in_sample.avg_r)}">${x.in_sample.avg_r}</td><td class="r ${cls(x.out_of_sample.avg_r)}">${x.out_of_sample.avg_r}</td><td class="r ${cls(x.return_pct)}">${pct(x.return_pct, 1)}</td><td class="r dn">${x.max_drawdown_pct}%</td><td>${dayVerdict(x.verdict)}</td></tr>`).join("")}</tbody></table></div>`, { cls: "c12" })}
    ${card(`Live signals <span class="faint">(last completed 5-minute bar)</span>`, `<div id="dayLive" class="empty">Loading…</div>`, { cls: "c12", right: `<button class="btn ghost" data-live>Refresh</button>` })}
    ${card("Read this first", `<ul class="mut" style="margin:0;padding-left:18px">${d.caveats.map((x) => `<li style="margin:6px 0">${esc(x)}</li>`).join("")}<li style="margin:6px 0">Costs used: ${esc(d.costs_per_side)}.</li></ul>`, { cls: "c12" })}</div>`;
    barChart($("#dayR"), st.map((x) => ({ label: x.name.replace(/ \(.*/, "").slice(0, 16), value: x.avg_r_net, color: x.avg_r_net >= 0 ? COL[0] : css("--red"), tip: `${x.name}: ${x.avg_r_net} R net (${x.avg_r_gross} before costs), ${x.signals} signals` })), { vfmt: (x) => x.toFixed(2), label: "Net R per trade by strategy", h: 250 });
    dayLive();
  },

  risk(v) {
    const r = S.report, b = planBase(), cs = cands(), sized = cs.filter((c) => c.sizing?.qty > 0), cfg = r?.config, vx = vol();
    const exp = sized.reduce((a, c) => a + c.sizing.position_value, 0) + b.holdings.reduce((a, h) => a + h.last * h.qty, 0), riskAmt = sized.reduce((a, c) => a + c.sizing.capital_at_risk, 0);
    const sec = {}; sized.forEach((c) => (sec[c.sector] = (sec[c.sector] ?? 0) + 1));
    const meter = (l, used, cap, f, note = "") => `<div><div class="rows"><div><span>${l}</span><span><b>${f(used)}</b> <span class="faint">of ${f(cap)} limit</span></span></div></div><div class="bar${used >= cap ? " cap" : ""}"><i style="width:${Math.min(100, cap ? (used / cap) * 100 : 0)}%"></i></div>${note ? `<div class="faint mini">${note}</div>` : ""}</div>`;
    const ap = Object.entries(approvals.get()), orders = S.portfolio?.orders ?? [];
    v.innerHTML = `<h1>Risk Centre</h1><p class="sub">Exposure, risk limits and trade audit.</p>${sizeNote()}
    <div class="grid">${card("Exposure vs limits", cfg ? `<div class="stack">${meter("Open + planned positions", sized.length + b.holdings.length, cfg.maxPositions, (x) => x)}${meter("Total exposure", (exp / b.value) * 100, cfg.maxTotalExposurePct, (x) => x.toFixed(1) + "%")}${meter("Risk if every stop is hit", (riskAmt / b.value) * 100, cfg.riskPerTradePct * cfg.maxPositions, (x) => x.toFixed(2) + "%", `${money(riskAmt)} of ${money(b.value)}; 1% risk per trade, up to ${cfg.maxPositions} trades`)}${meter("Biggest sector count", Math.max(0, ...Object.values(sec)), cfg.maxSectorPositions, (x) => x)}</div>` : noReport(), { cls: "c6" })}
    ${card("Risk limits applied", cfg ? `<dl class="kv"><dt>Risk per trade</dt><dd>${cfg.riskPerTradePct}% of capital (${money((b.value * cfg.riskPerTradePct) / 100)})</dd><dt>Max position size</dt><dd>${cfg.maxPositionPct}% of capital</dd><dt>Max positions</dt><dd>${cfg.maxPositions}</dd><dt>Max per sector</dt><dd>${cfg.maxSectorPositions}</dd><dt>Max total exposure</dt><dd>${cfg.maxTotalExposurePct}%</dd><dt>Minimum reward/risk</dt><dd>${cfg.minRR}</dd><dt>Max RSI at entry</dt><dd>${cfg.maxRSI}</dd><dt>Min daily turnover</dt><dd>${money(cfg.minMedianTurnover)}</dd><dt>Chase limit</dt><dd>${cfg.maxChaseATR} × ATR above entry</dd></dl>` : "", { cls: "c6" })}
    ${card("Market risk", `<dl class="kv"><dt>Regime</dt><dd>${r ? `${esc(r.regime.label)} (${r.regime.score}/15)` : "n/a"}</dd><dt>India VIX</dt><dd>${vx ? `${vx.v.toFixed(2)} · ${vx.label}` : "n/a"}</dd><dt>New entries</dt><dd>${r ? (r.regime.tradable ? "Allowed" : "Blocked by regime filter") : "n/a"}</dd><dt>Live orders</dt><dd>${S.status.live_orders_enabled ? '<span class="dn">ENABLED in config.env</span>' : "Disabled (LIVE_ORDERS_ENABLED=false)"}</dd></dl>`, { cls: "c4" })}
    ${card("Trade audit", `<div class="scroll"><table><thead><tr><th>Time</th><th>Event</th><th>Detail</th></tr></thead><tbody>${[
      ...ap.map(([s, a]) => `<tr><td>${esc(new Date(a.at).toLocaleString("en-IN", IST))}</td><td>Plan approved (this browser)</td><td>${esc(s)} buy-stop ${n2(a.plan.entry)} · stop ${n2(a.plan.stop)} · target ${n2(a.plan.target)} · qty ${a.qty}</td></tr>`),
      ...orders.map((o) => `<tr><td>${esc(o.time)}</td><td>Kite order ${esc(o.status)}</td><td>${esc(o.side)} ${o.qty} ${esc(o.symbol)} @ ${n2(o.price)}</td></tr>`)].join("") || `<tr><td colspan="3" class="empty">No approved plans or Kite orders yet.</td></tr>`}</tbody></table></div>`, { cls: "c8" })}</div>`;
  },

  alerts(v) {
    const t = S.triggers, ap = approvals.get(), live = new Map((t?.items ?? []).map((i) => [i.symbol, i]));
    v.innerHTML = `<h1>Alerts</h1><p class="sub">Price triggers for Strong and top Watchlist plans. ${S.status.market_open ? "Market is open; refreshing every minute." : "Market is closed; prices are last close."}</p>
    ${card("Trigger status", triggersTable(t?.items), { cls: "c12", right: `<span class="faint mini">${t?.as_of ? "as of " + esc(new Date(t.as_of).toLocaleTimeString("en-IN", IST)) : ""}</span>` })}
    <div style="height:14px"></div>${card("Approved plans", Object.keys(ap).length ? `<div class="scroll"><table><thead><tr><th>Stock</th><th class="r">Buy-stop</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Qty</th><th>Status now</th><th></th></tr></thead><tbody>${Object.entries(ap).map(([s, a]) => `<tr><td><b>${esc(s)}</b></td><td class="r">${n2(a.plan.entry)}</td><td class="r">${n2(a.plan.stop)}</td><td class="r">${n2(a.plan.target)}</td><td class="r">${a.qty}</td><td>${live.get(s) ? tpill(live.get(s).status) : '<span class="faint">not tracked</span>'}</td><td><button class="btn ghost" data-unapprove="${esc(s)}">Remove</button></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Nothing approved. Review a plan under Swing Trading.</div>`, { cls: "c12" })}
    <div class="note" style="margin-top:14px">For desktop and Telegram alerts while you work, run <code>npm run watch -- --source yahoo</code> in a terminal.</div>`;
  },

  settings(v) {
    const s = S.settings, k = S.portfolio, j = S.job;
    v.innerHTML = `<h1>Settings</h1><p class="sub">Capital plan, scanning and connections.</p><div class="grid">
    ${card("Capital plan", `<form class="form" id="setf"><label>Planned capital (₹)<input name="capital" type="number" min="1000" step="1000" value="${s.capital}"></label><label>Risk per trade (% of capital)<input name="risk" type="number" min="0.25" max="5" step="0.25" value="${s.riskPerTradePct}"></label><div><button class="btn" type="submit">Save</button> <span id="saved" class="faint"></span></div><p class="faint mini">Saved on this computer. Re-run the scan afterwards so position sizes use the new capital.</p></form>`, { cls: "c6" })}
    ${card("Scan", `<div class="stack"><div>Last scan: <b>${esc(asOf() || "never")}</b><br><span class="faint mini">${esc(S.report?.data_source ?? "")} · ${cands().length} stocks</span></div><div><button class="btn" data-act="scan">Run scan now</button></div><div id="jobbar"></div></div>`, { cls: "c6" })}
    ${card("Connections", `<dl class="kv"><dt>Market data</dt><dd>${esc(S.status.price_source ?? "Yahoo Finance (NSE, delayed)")} · <a href="#/sources" style="color:#6aa9ff">change</a></dd><dt>Kite account</dt><dd>${k?.connected ? `Connected: ${esc(k.user)} (read-only)` : `Not connected: ${esc(k?.reason ?? "")}`}</dd><dt>Kite history/quotes</dt><dd>Not enabled on your plan</dd><dt>Live orders</dt><dd>${S.status.live_orders_enabled ? "Enabled" : "Disabled"}</dd></dl><p class="faint mini">Kite access tokens expire daily. Secrets stay in <code>config.env</code> on this computer and are never sent to the browser.</p>`, { cls: "c12" })}</div>`;
    $("#setf").addEventListener("submit", async (e) => { e.preventDefault(); const f = new FormData(e.target);
      try { S.settings = await post("/api/settings", { capital: +f.get("capital"), riskPerTradePct: +f.get("risk") }); $("#saved").textContent = "Saved ✓"; } catch (err) { $("#saved").textContent = err.message; } });
  },
};
const $$all = (s) => [...document.querySelectorAll(s)];

// ----------------------------------------------------------------- scanner
let sortKey = "score", sortDir = -1, fRating = "", fSector = "", fText = "";
function scanner(host) {
  const cols = [["symbol", "Stock"], ["sector", "Sector"], ["price", "Price", 1], ["score", "Score", 1], ["rating", "Rating"], ["setup", "Setup"], ["rsi", "RSI", 1], ["ex", "63d vs Nifty", 1], ["rr", "R/R", 1], ["fails", "Blocked by"]];
  const val = (c, k) => ({ symbol: c.symbol, sector: c.sector, price: c.metrics.close, score: c.score, rating: c.score, setup: c.setup, rsi: c.metrics.rsi, ex: c.metrics.excess_63, rr: c.plan.rr, fails: c.filters_failed.length })[k];
  const rows = cands().filter((c) => (!fRating || c.rating === fRating) && (!fSector || c.sector === fSector) && (!fText || c.symbol.includes(fText.toUpperCase()))).sort((a, z) => { const x = val(a, sortKey), y = val(z, sortKey); return (x > y ? 1 : x < y ? -1 : 0) * sortDir; });
  host.innerHTML = `<div class="filters"><input id="fq" placeholder="Filter symbol" value="${esc(fText)}"><select id="fr"><option value="">All ratings</option>${Object.keys(RATING).map((r) => `<option ${r === fRating ? "selected" : ""} value="${r}">${RATING[r][0]}</option>`).join("")}</select><select id="fs"><option value="">All sectors</option>${[...new Set(cands().map((c) => c.sector))].sort().map((s) => `<option ${s === fSector ? "selected" : ""}>${esc(s)}</option>`).join("")}</select><span class="faint mini">${rows.length} stocks</span></div>
  <div class="card"><div class="scroll"><table><thead><tr>${cols.map(([k, l, r]) => `<th class="sort ${r ? "r" : ""}" data-k="${k}">${l}${k === sortKey ? (sortDir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead><tbody>${rows.map((c) =>
    `<tr class="click" data-stock="${esc(c.symbol)}"><td><b>${esc(c.symbol)}</b></td><td class="mut">${esc(c.sector)}</td><td class="r">${n2(c.metrics.close)}</td><td class="r">${c.score}</td><td>${pill(c.rating)}</td><td>${esc(c.setup)}</td><td class="r">${c.metrics.rsi}</td><td class="r ${cls(c.metrics.excess_63)}">${arrow(c.metrics.excess_63)} ${pct(c.metrics.excess_63 * 100, 1)}</td><td class="r">${c.plan.rr}</td><td class="mini mut">${esc(c.filters_failed.join(", "))}</td></tr>`).join("")}</tbody></table></div></div>`;
  host.querySelectorAll("th.sort").forEach((th) => th.addEventListener("click", () => { sortDir = sortKey === th.dataset.k ? -sortDir : -1; sortKey = th.dataset.k; scanner(host); }));
  $("#fq", host).addEventListener("input", (e) => { fText = e.target.value; scanner(host); const q = $("#fq", host); q.focus(); q.setSelectionRange(fText.length, fText.length); });
  $("#fr", host).addEventListener("change", (e) => { fRating = e.target.value; scanner(host); }); $("#fs", host).addEventListener("change", (e) => { fSector = e.target.value; scanner(host); });
}

// ------------------------------------------------------------------ modals
const modal = $("#modal"), closeModal = () => { modal.hidden = true; modal.innerHTML = ""; };
const openModal = (html) => { modal.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`; modal.hidden = false; $("button[data-close]", modal)?.focus(); };
modal.addEventListener("click", (e) => { if (e.target === modal || e.target.closest("[data-close]")) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

async function showStock(sym) {
  const c = cands().find((x) => x.symbol === sym);
  openModal(`<header style="display:flex;justify-content:space-between;align-items:center"><h2 style="font-size:17px">${esc(sym)}${c ? ` <span class="faint">· ${esc(c.sector)}</span>` : ""}</h2><button class="tbtn" data-close>Close ✕</button></header>${c ? `<div style="margin:8px 0">${pill(c.rating)} <b>${c.score}</b>/100 · ${esc(c.setup)} setup · last ${n2(c.metrics.close)}</div>` : '<p class="mut">Not in the scanned universe; showing price history only.</p>'}<div id="sch" style="min-height:200px"></div>${c ? `<dl class="kv" style="margin-top:10px"><dt>Buy-stop / chase limit</dt><dd>${n2(c.plan.entry)} / ${n2(c.plan.max_chase_price)}</dd><dt>Stop-loss</dt><dd>${n2(c.plan.stop)} (-${c.plan.stop_pct}%)</dd><dt>Target</dt><dd>${n2(c.plan.target)}</dd><dt>Reward/risk</dt><dd>${c.plan.rr}</dd></dl>
  <h2 style="margin:12px 0 6px;font-size:13px">Score breakdown</h2>${Object.entries({ regime: 15, sector: 15, relative_strength: 20, technical: 20, volume: 15, risk_reward: 15 }).map(([k, mx]) => `<div class="rows" style="margin-top:4px"><div><span class="mut">${k.replace("_", " ")}</span><span>${c.breakdown[k]} / ${mx}</span></div></div><div class="bar"><i style="width:${(c.breakdown[k] / mx) * 100}%"></i></div>`).join("")}
  <p class="mini mut" style="margin-top:10px"><b>Why:</b> ${esc(c.reasons.join(", ") || "none")}<br><b>Blocked by:</b> ${esc(c.filters_failed.join(", ") || "nothing")}</p>` : ""}`);
  try { const h = await api("/api/history?symbol=" + encodeURIComponent(sym)); const el = $("#sch", modal); if (!el) return;
    lineChart(el, [{ name: sym, color: COL[0], pts: h.map((p, i) => ({ x: i, y: p.c, label: p.d.slice(5), tip: p.d })) }], { h: 210, label: `${sym} price`, lines: c && c.rating !== "Reject" ? [{ y: c.plan.entry, label: "Buy-stop", color: css("--t1") }, { y: c.plan.stop, label: "Stop", color: css("--red") }, { y: c.plan.target, label: "Target", color: css("--goodtxt") }] : [] });
  } catch (e) { const el = $("#sch", modal); if (el) el.innerHTML = `<div class="empty">Price history unavailable: ${esc(e.message)}</div>`; }
}

function showTicket(sym) {
  const c = cands().find((x) => x.symbol === sym); if (!c) return; const qty = c.sizing?.qty ?? 0, ap = approvals.get()[sym];
  openModal(`<header style="display:flex;justify-content:space-between"><h2 style="font-size:17px">Order ticket (dry run)</h2><button class="tbtn" data-close>Close ✕</button></header>
  <p><b>BUY ${qty || "–"} ${esc(sym)}</b> at buy-stop ${n2(c.plan.entry)} (CNC, limit, day)</p>
  <dl class="kv"><dt>Stop-loss</dt><dd>${n2(c.plan.stop)}</dd><dt>Target</dt><dd>${n2(c.plan.target)}</dd><dt>Reward/risk</dt><dd>${c.plan.rr}</dd><dt>Position value</dt><dd>${qty ? money(c.sizing.position_value) : "n/a"}</dd><dt>Capital at risk</dt><dd>${qty ? money(c.sizing.capital_at_risk) : "n/a"}</dd><dt>Do not chase above</dt><dd>${n2(c.plan.max_chase_price)}</dd></dl>
  ${c.rating !== "Strong candidate" ? `<div class="note warn" style="margin-top:10px"><b>Not a Strong candidate.</b> Blocked by: ${esc(c.filters_failed.join(", ") || "score below 85")}. The engine does not recommend entering yet.</div>` : ""}
  ${!qty && c.sizing?.skipped ? `<p class="mut mini">Not sized: ${esc(c.sizing.skipped)}.</p>` : ""}
  <p class="mini mut">This dashboard never sends orders. To place it for real: <code>node src/cli.js order ${esc(sym)} --live</code> (needs Kite login and typing the symbol to confirm).</p>
  <div style="display:flex;gap:8px;margin-top:12px"><button class="btn" data-approve="${esc(sym)}" ${ap ? "disabled" : ""}>${ap ? "Approved ✓" : "Approve plan (track in Alerts)"}</button><button class="btn ghost" data-close>Cancel</button></div>`);
}


// ------------------------------------------------------------------ data sources (connectors)
const CSTATE = { ready: ["p-strong", "●", "Ready"], connected: ["p-strong", "●", "Connected"], connecting: ["p-near", "◐", "Connecting"], needs_auth: ["p-near", "◐", "Login needed"], error: ["p-inv", "✕", "Error"], disconnected: ["p-wait", "·", "Not connected"] };
const ROLE = { prices: "prices and history", account: "account and holdings" };
let SRC = null, srcMsg = {}, srcBusy = null;
async function loadSources() { try { SRC = await api("/api/connectors"); SRC.env = await api("/api/env").catch(() => null); } catch (e) { SRC = { error: e.message }; } }
function sourcesPage(v) {
  if (!SRC) { v.innerHTML = `<h1>Data Sources</h1><div class="empty">Loading…</div>`; loadSources().then(() => route() === "sources" && sourcesPage(v)); return; }
  if (SRC.error) { v.innerHTML = `<h1>Data Sources</h1><div class="note warn">${esc(SRC.error)}</div>`; return; }
  const cs = SRC.connectors, opt = (role, sel) => cs.filter((c) => c.roles.includes(role)).map((c) => `<option value="${esc(c.id)}" ${c.id === sel ? "selected" : ""}>${esc(c.name)}</option>`).join("");
  const card1 = (c) => { const [pc, ic, lb] = CSTATE[c.state] ?? CSTATE.disconnected, m = srcMsg[c.id], busy = srcBusy === c.id, remote = c.transport !== "builtin";
    return `<section class="card c6" data-cid="${esc(c.id)}"><header><h2>${esc(c.name)}</h2><span class="pill ${pc}">${ic} ${lb}</span></header>
    <dl class="kv"><dt>Type</dt><dd>${c.transport === "builtin" ? "Built in" : c.transport === "stdio" ? "Local MCP server (runs on this computer)" : "Remote MCP server"}</dd>${c.endpoint ? `<dt>${c.transport === "stdio" ? "Command" : "Endpoint"}</dt><dd style="word-break:break-all"><code>${esc(c.endpoint)}</code></dd>` : ""}<dt>Login</dt><dd>${esc(c.auth)}${c.signedIn ? " · signed in" : ""}</dd>${c.importedFrom ? `<dt>Imported from</dt><dd>${esc(c.importedFrom)}${c.envKeys.length ? ` · env keys: ${esc(c.envKeys.join(", "))} (values not shown)` : ""}</dd>` : ""}${c.tools != null ? `<dt>Tools</dt><dd>${c.tools}${c.server ? ` · server ${esc(c.server)}` : ""}</dd>` : ""}<dt>Can supply</dt><dd>${c.roles.length ? esc(c.roles.map((r) => ROLE[r]).join(", ")) : "nothing yet (browse its tools below)"}${SRC.sources.prices === c.id ? " · <b>active for prices</b>" : ""}${SRC.sources.account === c.id ? " · <b>active for account</b>" : ""}</dd></dl>
    ${c.note ? `<p class="faint mini">${esc(c.note)}</p>` : ""}
    ${c.error ? `<div class="note warn" style="margin:8px 0">${esc(c.error)}</div>` : ""}
    ${c.authUrl ? `<div class="note" style="margin:8px 0"><b>Finish login in your browser.</b> <a href="${esc(c.authUrl)}" target="_blank" rel="noopener noreferrer" style="color:#6aa9ff">Open the login page</a>. When you approve, you return here automatically.</div>` : ""}
    ${m ? `<div class="note" style="margin:8px 0;white-space:pre-wrap">${esc(m)}</div>` : ""}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
    ${remote && c.state !== "connected" ? `<button class="btn" data-cx="connect" ${busy ? "disabled" : ""}>${busy ? "Working…" : c.state === "needs_auth" ? "Retry login" : "Connect"}</button>` : ""}
    ${remote && c.state === "connected" ? `<button class="btn ghost" data-cx="tools">View tools</button><button class="btn ghost" data-cx="disconnect">Disconnect</button>` : ""}
    <button class="btn ghost" data-cx="test" ${busy ? "disabled" : ""}>Test</button>
    ${c.adapter === "kite" && c.state === "connected" ? `<button class="btn ghost" data-cx="kitelogin">Session status</button>` : ""}
    ${c.signedIn ? `<button class="btn ghost" data-cx="signout">Sign out</button>` : ""}
    ${!c.builtin ? `<button class="btn ghost" data-cx="remove">Remove</button>` : ""}</div></section>`; };
  v.innerHTML = `<h1>Data Sources</h1><p class="sub">Choose which connector feeds the dashboard. Yahoo Finance works with no login; Kite and other MCP servers plug in here.</p><div id="jobbar"></div><div class="grid">
  ${card("Use for", `<form class="form" id="self" style="max-width:none"><label>Prices, history and scans<select name="prices">${opt("prices", SRC.sources.prices)}</select></label><label>Account, holdings and orders<select name="account">${opt("account", SRC.sources.account)}<option value="none" ${SRC.sources.account === "none" ? "selected" : ""}>None</option></select></label><div><button class="btn" type="submit">Apply</button> <span id="selmsg" class="faint"></span></div><p class="faint mini">After changing the price source, run a new scan so recommendations use the new data. Only connectors that pass the Test can be trusted for prices.</p></form>`, { cls: "c6" })}
  ${card("Kite credentials (config.env)", `<form class="form" id="envf" style="max-width:none"><label>API key ${SRC.env?.kite.api_key ? '<span class="pill p-strong">● saved</span>' : '<span class="pill p-wait">· not set</span>'}<input name="api_key" type="password" autocomplete="off" placeholder="${SRC.env?.kite.api_key ? "saved: leave blank to keep" : "paste API key"}"></label><label>Access token (expires daily) ${SRC.env?.kite.access_token ? '<span class="pill p-strong">● saved</span>' : '<span class="pill p-wait">· not set</span>'}<input name="access_token" type="password" autocomplete="off" placeholder="${SRC.env?.kite.access_token ? "saved: paste a new one to replace" : "paste access token"}"></label><div><button class="btn" type="submit">Save and test</button> <span id="envmsg" class="faint"></span></div><p class="faint mini">Written to <code>node/config.env</code> (private, mode 600); you can also edit that file by hand. Saved values are never shown here or sent back to the browser.</p></form>`, { cls: "c6" })}
  ${card("Add a connector", `<form class="form" id="addf" style="max-width:none"><label>Name<input name="name" required maxlength="60" placeholder="My broker MCP"></label><label>Type<select name="transport"><option value="http">Remote server (URL)</option><option value="stdio">Local command</option></select></label><label data-t="http">Server URL<input name="url" placeholder="https://example.com/mcp"></label><label data-t="http">Bearer token (optional, leave empty to use OAuth login)<input name="token" type="password" autocomplete="off"></label><label data-t="stdio" hidden>Command<input name="command" placeholder="npx -y some-mcp-server"></label><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="kite" style="width:auto"> Behaves like Zerodha Kite MCP (use its tools for prices/account)</label><div><button class="btn" type="submit">Add</button> <button class="btn ghost" type="button" id="impBtn">Import from Claude Desktop</button> <span id="addmsg" class="faint"></span></div><p class="faint mini">Saved to <code>config.env</code> as <code>MCP_&lt;NAME&gt;_URL</code> / <code>_COMMAND</code> / <code>_TOKEN</code>; edit it there any time. Local commands run on this computer with your permissions, so add only ones you trust. Order and trade tools are blocked here.</p></form>`, { cls: "c6" })}
  ${cs.map(card1).join("")}</div>`;
  $("#envf").addEventListener("submit", async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), m = $("#envmsg"); m.textContent = "Saving…";
    try { await post("/api/env", { api_key: f.api_key, access_token: f.access_token }); m.textContent = "Saved. Testing…"; const r = await post("/api/connectors/test", { id: "kite-rest" });
      srcMsg["kite-rest"] = r.checks.map((c) => `${c.ok ? "✓" : "✕"} ${c.label}: ${c.detail} (${c.ms} ms)`).join("\n"); S.portfolio = null; await Promise.all([loadSources(), load(["portfolio"])]); sourcesPage(v); } catch (err) { m.textContent = err.message; } });
  $("#self").addEventListener("submit", async (e) => { e.preventDefault(); const f = new FormData(e.target);
    try { await post("/api/connectors/select", { prices: f.get("prices"), account: f.get("account") }); $("#selmsg").textContent = "Applied ✓"; S.portfolio = null; await Promise.all([loadSources(), load(["portfolio", "status", "market", "triggers"])]); setTimeout(() => route() === "sources" && sourcesPage(v), 600); } catch (err) { $("#selmsg").textContent = err.message; } });
  const tsel = $("#addf select[name=transport]"); const flip = () => { for (const l of v.querySelectorAll("#addf [data-t]")) l.hidden = l.dataset.t !== tsel.value; }; tsel.addEventListener("change", flip);
  $("#addf").addEventListener("submit", async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await post("/api/connectors", { name: f.name, transport: f.transport, url: f.url, token: f.token, command: f.command, adapter: f.kite ? "kite" : "generic" }); await loadSources(); sourcesPage(v); } catch (err) { $("#addmsg").textContent = err.message; } });
  $("#impBtn").addEventListener("click", async () => { try { const r = await post("/api/connectors/import"); await loadSources(); sourcesPage(v);
    const m = $("#addmsg"); if (m) m.textContent = r.added.length ? `Imported ${r.added.length}` : "Nothing new found. " + r.searched.join("; "); } catch (err) { $("#addmsg").textContent = err.message; } });
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cx]"); if (!b) return; const id = b.closest("[data-cid]").dataset.cid, a = b.dataset.cx, v = $("#view");
  const done = async () => { srcBusy = null; await loadSources(); if (route() === "sources") sourcesPage(v); };
  try {
    if (a === "tools") { const t = await api("/api/connectors/tools?id=" + encodeURIComponent(id));
      return openModal(`<header style="display:flex;justify-content:space-between"><h2 style="font-size:17px">Tools (${t.length})</h2><button class="tbtn" data-close>Close ✕</button></header><p class="faint mini">Tools that can place or change orders or move money are blocked in this dashboard.</p><div style="max-height:60vh;overflow:auto">${t.map((x) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${esc(x.name)}</b> ${x.blocked ? '<span class="pill p-inv">✕ blocked</span>' : ""}${x.modes?.length ? `<div class="mini" style="margin:3px 0">${x.modes.map((m) => `<span class="pill ${m.allowed ? "p-strong" : "p-inv"}" style="margin:0 4px 3px 0">${m.allowed ? "●" : "✕"} ${esc(m.mode)}</span>`).join("")}</div>` : ""}<div class="mut mini">${esc(x.description.slice(0, 220))}</div><div class="faint mini">args: ${esc(Object.keys(x.args).join(", ") || "none")}</div></div>`).join("")}</div>`); }
    srcBusy = id; delete srcMsg[id];
    if (a === "remove" && !confirm("Remove this connector and its saved login?")) { srcBusy = null; return; }
    if (a === "connect") { sourcesPage(v); const r = await post("/api/connectors/connect", { id }); if (r.state === "error") srcMsg[id] = r.error; if (r.authUrl) window.open(r.authUrl, "_blank", "noopener,noreferrer"); }
    if (a === "disconnect") await post("/api/connectors/disconnect", { id });
    if (a === "signout") await post("/api/connectors/signout", { id });
    if (a === "remove") await post("/api/connectors/remove", { id });
    if (a === "kitelogin") { const r = await post("/api/connectors/kite-login", { id }); srcMsg[id] = r.url ? `Open this Kite login link, then press Test:\n${r.url}` : r.message; }
    if (a === "test") { b.textContent = "Testing…"; const r = await post("/api/connectors/test", { id }); srcMsg[id] = r.checks.map((c) => `${c.ok ? "✓" : "✕"} ${c.label}: ${c.detail} (${c.ms} ms)`).join("\n"); }
  } catch (err) { srcMsg[id] = err.message; }
  await done();
});
pages.sources = sourcesPage;


// ------------------------------------------------------------------ day trading
const r1avg = (a) => (a.reduce((x, y) => x + (y ?? 0), 0) / (a.length || 1)).toFixed(2);
const VERD = { edge: "p-strong", unproven: "p-watch", "in-sample": "p-near", "no-edge": "p-rej", thin: "p-wait" };
const dayVerdict = (v) => `<span class="pill ${VERD[v.code] ?? "p-wait"}">${esc(v.label)}</span>`;
async function dayLive() {
  const host = $("#dayLive"); if (!host) return;
  try {
    const L = S.intradayLive = await api("/api/intraday/live"), strat = Object.fromEntries((S.intraday?.strategies ?? []).map((x) => [x.id, x]));
    if (!$("#dayLive")) return;
    const rows = L.signals.slice(0, 30);
    host.className = "";
    host.innerHTML = `<p class="faint mini">${L.scanned} stocks scanned · session ${esc(L.session ?? "n/a")} · ${esc(L.note)}</p>` + (rows.length ? `<div class="scroll"><table><thead><tr><th>Stock</th><th>Strategy</th><th>Side</th><th>At</th><th class="r">Close</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Reward : risk</th><th class="r">Qty</th><th>Backtest verdict</th></tr></thead><tbody>${rows.map((x) => `<tr><td class="click" data-stock="${esc(x.symbol)}"><b>${esc(x.symbol)}</b></td><td>${esc(x.name)}</td><td class="${x.side === "long" ? "up" : "dn"}">${x.side === "long" ? "Buy" : "Sell short"}</td><td>${esc(x.signal_time)}</td><td class="r">${n2(x.last_close)}</td><td class="r">${n2(x.stop)}</td><td class="r">${n2(x.target)}</td><td class="r">${x.r_to_target}</td><td class="r">${x.qty || "–"}</td><td>${strat[x.strategy] ? dayVerdict(strat[x.strategy].verdict) : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No strategy is signalling on the last completed bar${S.status.market_open ? "" : " (market is closed, so this is the last session's final bars)"}.</div>`);
  } catch (e) { host.className = "empty"; host.textContent = "Live scan unavailable: " + e.message; }
}
function dayDeep(id) {
  const x = S.intraday?.strategies.find((s) => s.id === id); if (!x) return;
  const t = x.exits, tot = (t.target + t.stop + t.eod) || 1, sd = x.by_side;
  openModal(`<header style="display:flex;justify-content:space-between;align-items:center"><h2 style="font-size:17px">${esc(x.name)} <span class="faint">· ${esc(x.family)}</span></h2><button class="tbtn" data-close>Close ✕</button></header>
  <p class="mut" style="margin:8px 0">${esc(x.idea)}</p><div style="margin:8px 0">${dayVerdict(x.verdict)}</div>
  <div class="kpis" style="grid-template-columns:repeat(4,1fr)">${kpi("Net R / trade", x.avg_r_net, `gross ${x.avg_r_gross}`, cls(x.avg_r_net))}${kpi("Win rate", x.win_pct + "%", `avg win ${x.avg_win_r} R · loss ${x.avg_loss_r} R`)}${kpi("Profit factor", x.profit_factor ?? "n/a", `${x.taken} trades taken`)}${kpi("Avg hold", x.avg_minutes_held + " min", `${pct((t.target / tot) * 100, 0).replace("+", "")} hit target`)}</div>
  <h3 style="font-size:13px;margin:12px 0 4px">Equity on ${money(S.intraday.capital)} (risking ${S.intraday.riskPct}% per trade, max ${S.intraday.maxOpen} open)</h3><div id="dayEq"></div>
  <div class="grid" style="margin-top:10px"><div class="c6"><h3 style="font-size:13px;margin:0 0 4px">By time of entry</h3><table><thead><tr><th>Window</th><th class="r">Trades</th><th class="r">Net R</th></tr></thead><tbody>${x.by_hour.map((h) => `<tr><td>${h.window}</td><td class="r">${h.n}</td><td class="r ${cls(h.avg_r)}">${h.n ? h.avg_r : "–"}</td></tr>`).join("")}</tbody></table></div>
  <div class="c6"><h3 style="font-size:13px;margin:0 0 4px">Long vs short</h3><table><thead><tr><th>Side</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Net R</th></tr></thead><tbody>${["long", "short"].map((k) => `<tr><td>${k === "long" ? "Buy" : "Sell short"}</td><td class="r">${sd[k].n}</td><td class="r">${sd[k].win_pct ?? "–"}</td><td class="r ${cls(sd[k].avg_r)}">${sd[k].avg_r ?? "–"}</td></tr>`).join("")}</tbody></table>
  <h3 style="font-size:13px;margin:10px 0 4px">Exits</h3><p class="mut mini">${t.target} target · ${t.stop} stop · ${t.eod} end of day</p>
  <h3 style="font-size:13px;margin:10px 0 4px">Earlier vs held-out period</h3><p class="mut mini">${x.in_sample.n} trades at ${x.in_sample.avg_r} R, then ${x.out_of_sample.n} trades at ${x.out_of_sample.avg_r} R. t-stat ${x.t_stat}.</p></div>
  <div class="c6"><h3 style="font-size:13px;margin:0 0 4px">Best stocks for this rule</h3>${dayStocks(x.best_symbols)}</div><div class="c6"><h3 style="font-size:13px;margin:0 0 4px">Worst stocks</h3>${dayStocks(x.worst_symbols)}</div></div>
  <h3 style="font-size:13px;margin:12px 0 4px">Latest simulated trades</h3><div class="scroll" style="max-height:220px"><table><thead><tr><th>Date</th><th>Stock</th><th>Side</th><th class="r">Entry</th><th class="r">Exit</th><th>How</th><th class="r">R</th><th class="r">Net ₹</th></tr></thead><tbody>${x.recent_trades.map((r) => `<tr><td>${esc(r.date)} ${esc(r.time)}</td><td><b>${esc(r.symbol)}</b></td><td>${r.side === "long" ? "Buy" : "Short"}</td><td class="r">${n2(r.entry)}</td><td class="r">${n2(r.exit)}</td><td>${esc(r.reason)}</td><td class="r ${cls(r.r)}">${r.r}</td><td class="r ${cls(r.net)}">${money(r.net)}</td></tr>`).join("")}</tbody></table></div>`);
  $(".box", modal).style.width = "min(900px,94vw)";
  lineChart($("#dayEq"), [{ name: "Equity", color: COL[0], pts: x.equity.map((p, i) => ({ x: i, y: p.e, label: p.d.slice(0, 7), tip: p.d || "start" })) }], { yfmt: (y) => "₹" + inr.format(Math.round(y / 1000)) + "k", tipfmt: money, label: "Equity curve", ref: S.intraday.capital, refLabel: "start", h: 190 });
}
const dayStocks = (rows) => rows?.length ? `<table><thead><tr><th>Stock</th><th class="r">Trades</th><th class="r">Total R</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.symbol)}</td><td class="r">${r.n}</td><td class="r ${cls(r.total_r)}">${r.total_r}</td></tr>`).join("")}</tbody></table>` : `<p class="faint mini">Not enough trades per stock.</p>`;
document.addEventListener("click", (e) => { const r = e.target.closest("[data-strat]"); if (r) return dayDeep(r.dataset.strat); if (e.target.closest("[data-live]")) { fetch("/api/intraday/live").catch(() => {}); dayLive(); } });


// ------------------------------------------------------------------ paper trading
const hhmm = (iso) => new Date(iso).toLocaleTimeString("en-IN", { ...IST, hour: "2-digit", minute: "2-digit", hour12: false });
const rs = (x) => `<span class="${cls(x)}">${x < 0 ? "−" : x > 0 ? "+" : ""}₹${inr.format(Math.abs(Math.round(x)))}</span>`;

// ---- paper trading: your own trades, auto on/off, and settings
const autoBadge = (on) => `<span class="tag ${on ? "ok" : "off"}">${on ? "Auto ON" : "Auto OFF"}</span>`;
function paperTradeCards(p) {
  const I = p.intraday.today, L = p.limits, W = p.swing.month;
  const iFull = I.count >= I.max, sFull = W.used >= W.max;
  const intra = `<form class="form inline" id="pfI">
      <label>Stock<input name="symbol" placeholder="SBIN" required maxlength="20" autocomplete="off" list="symlist"></label>
      <label>Side<select name="side"><option value="long">Buy (long)</option><option value="short">Sell short</option></select></label>
      <label>Quantity<input name="qty" type="number" min="1" step="1" placeholder="auto"></label>
      <label>Stop (%)<input name="stopPct" type="number" min="0.1" max="10" step="0.1" value="0.5"></label>
      <label>Target (R)<input name="rMult" type="number" min="0.5" max="10" step="0.5" value="2"></label>
      <div><button class="btn" type="submit" ${iFull ? "disabled" : ""}>Place paper trade</button></div></form>
    <p class="faint mini" id="pfImsg" style="margin:8px 0 0">${iFull ? `Today's limit of ${I.max} intraday trades is used. Raise it in Paper settings below to add more.` : `Fills at the latest 5-minute price plus 0.03% slippage. Leave quantity blank to size at ${p.riskPct}% risk. The same stop, target and 15:10 exit rules then apply. ${I.count} of ${I.max} used today.`}</p>`;
  const swing = `<form class="form inline" id="pfS">
      <label>Stock<input name="symbol" placeholder="HDFCBANK" required maxlength="20" autocomplete="off" list="symlist"></label>
      <label>Quantity<input name="qty" type="number" min="1" step="1" placeholder="auto"></label>
      <label>Stop (%)<input name="stopPct" type="number" min="0.5" max="30" step="0.5" value="5"></label>
      <label>Target (R)<input name="rMult" type="number" min="0.5" max="10" step="0.5" value="2"></label>
      <div><button class="btn" type="submit" ${sFull ? "disabled" : ""}>Buy for swing</button></div></form>
    <p class="faint mini" id="pfSmsg" style="margin:8px 0 0">${sFull ? `This month's limit of ${W.max} swing trades is used. Raise it in Paper settings below to add more.` : `Buys now at the latest price (long only, like the swing scanner). Stop, target and the 30-session time exit are checked after each close. ${W.used} of ${W.max} used this month.`}</p>`;
  return card(`Trade it yourself: intraday ${autoBadge(p.auto.intraday)}`, intra + `<div style="margin-top:10px"><button class="btn ghost sm" data-pact="auto-intraday">${p.auto.intraday ? "Turn auto intraday OFF" : "Turn auto intraday ON"}</button> <span class="faint mini">${p.auto.intraday ? "The strategies also pick trades, within the same daily limit." : "Only your trades are taken. Open positions are still managed to their stop, target or close."}</span></div>`, { cls: "c6" })
    + card(`Trade it yourself: swing ${autoBadge(p.auto.swing)}`, swing + `<div style="margin-top:10px"><button class="btn ghost sm" data-pact="auto-swing">${p.auto.swing ? "Turn auto swing OFF" : "Turn auto swing ON"}</button> <span class="faint mini">${p.auto.swing ? "The scanner also places buy-stop orders, within the same monthly limit." : "No new scanner orders. Waiting orders and open positions carry on unless you cancel or sell them."}</span></div>`, { cls: "c6" });
}
function paperControls(p) {
  const C = p.config, f = (k) => { const c = C[k]; return `<label>${esc(c.label)}<input name="${k}" type="number" min="${c.min}" max="${c.max}" step="${c.whole ? 1 : k === "riskPct" ? 0.1 : k === "capital" ? 1000 : 500}" value="${c.value}"></label>`; };
  return card("Paper settings", `<form class="form grid3" id="pfC">
      <fieldset><legend>Book</legend>${f("capital")}${f("riskPct")}</fieldset>
      <fieldset><legend>Intraday</legend>${f("intradayPerDay")}${f("intradayMaxPerTrade")}${f("perStrategyPerDay")}${f("sameSidePerDay")}</fieldset>
      <fieldset><legend>Swing</legend>${f("swingPerMonth")}${f("swingMaxPerTrade")}</fieldset>
      <div><button class="btn" type="submit">Save settings</button> <span id="pfCmsg" class="faint mini"></span></div></form>
    <p class="faint mini" style="margin:10px 0 0">Limits cover your trades and the auto trades together. Changes apply from the next check; trades already taken are not resized. Capital changes the book's starting balance, so past P&amp;L stays as it was. Intraday positions are never larger than ${p.maxLeverage}× the book's equity. 0 in a "max position" box means automatic.</p>
    <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost" data-pact="intraday">Check intraday now</button> <button class="btn ghost" data-pact="swing-pre">Update swing orders now</button> <button class="btn ghost" data-pact="toggle">${p.enabled ? "Pause everything" : "Resume"}</button> <button class="btn ghost" data-pact="reset">Reset books</button></div>`, { cls: "c12" });
}
function bindPaperForms() {
  const go = (id, url, msg, map = (o) => o) => { const el = $(id); if (!el) return; el.addEventListener("submit", async (e) => {
    e.preventDefault(); const b = e.submitter ?? el.querySelector("button[type=submit]"), m = $(msg); b.disabled = true; m.textContent = "Working…"; m.className = "faint mini";
    const o = Object.fromEntries(new FormData(el)); for (const k of Object.keys(o)) if (o[k] === "") delete o[k];
    try { S.paper = await post(url, map(o)); render(); const n = $(msg); if (n) { n.textContent = "Done ✓"; n.className = "up mini"; } }
    catch (err) { m.textContent = err.message; m.className = "dn mini"; b.disabled = false; } }); };
  go("#pfI", "/api/paper/intraday/open", "#pfImsg", (o) => ({ ...o, symbol: o.symbol.trim().toUpperCase() }));
  go("#pfS", "/api/paper/swing/open", "#pfSmsg", (o) => ({ ...o, symbol: o.symbol.trim().toUpperCase() }));
  go("#pfC", "/api/paper/config", "#pfCmsg", (o) => ({ patch: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)])) }));
}
async function paperAct(t) {
  const a = t.dataset.pact; t.disabled = true;
  try {
    if (a === "reset") { if (prompt("This erases every paper trade. Type RESET to confirm.") !== "RESET") { t.disabled = false; return; } S.paper = await post("/api/paper/reset", { confirm: "RESET" }); }
    else if (a === "toggle") S.paper = await post("/api/paper/enable", { on: !S.paper.enabled });
    else if (a === "auto-intraday" || a === "auto-swing") { const b = a.slice(5); S.paper = await post("/api/paper/auto", { book: b, on: !S.paper.auto[b] }); }
    else if (a === "iclose" || a === "sclose" || a === "scancel") {
      const what = { iclose: "Close the intraday position in", sclose: "Sell the swing position in", scancel: "Cancel the waiting order for" }[a];
      if (!confirm(`${what} ${t.dataset.sym} at the latest price? (paper only)`)) { t.disabled = false; return; }
      S.paper = await post({ iclose: "/api/paper/intraday/close", sclose: "/api/paper/swing/close", scancel: "/api/paper/swing/cancel" }[a], { id: t.dataset.id });
    }
    else S.paper = await post("/api/paper/tick", { kind: a });
  } catch (e) { alert(e.message); }
  render();
}
const intTable = (rows, open) => rows.length ? `<div class="scroll"><table><thead><tr><th>Date</th><th>Stock</th><th>Strategy</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">${open ? "Last" : "Exit"}</th><th class="r">Stop</th><th class="r">Target</th><th class="r">${open ? "Open P&amp;L" : "Net P&amp;L"}</th>${open ? "<th></th>" : '<th class="r">R</th><th>Exit</th>'}</tr></thead><tbody>${rows.map((t) => `<tr><td>${esc(t.date)} ${hhmm(t.entryTime)}</td><td><b>${esc(t.symbol)}</b></td><td>${esc(t.strategyName)}${t.manual ? ' <span class="tag">you</span>' : ""}</td><td>${esc(t.side)}</td><td class="r">${t.qty}</td><td class="r">${n2(t.entryPx)}</td><td class="r">${n2(open ? t.mark : t.exitPx)}</td><td class="r">${n2(t.stop)}</td><td class="r">${n2(t.tgt)}</td><td class="r">${rs(open ? t.unrealised : t.net)}</td>${open ? `<td><button class="btn ghost sm" data-pact="iclose" data-id="${esc(t.id)}" data-sym="${esc(t.symbol)}">Close now</button></td>` : `<td class="r">${t.rMult}</td><td>${esc(t.exitReason)}</td>`}</tr>`).join("")}</tbody></table></div>` : `<div class="empty">None yet.</div>`;
const swTable = (rows, kind) => rows.length ? `<div class="scroll"><table><thead><tr><th>Stock</th><th>Setup</th><th class="r">Score</th><th class="r">Buy-stop</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Qty</th>${kind === "pending" ? "<th>Placed</th><th></th>" : kind === "open" ? '<th class="r">Fill</th><th class="r">Last</th><th class="r">Days</th><th class="r">Open P&amp;L</th><th></th>' : '<th class="r">Fill</th><th class="r">Exit</th><th>Why</th><th class="r">Net P&amp;L</th><th class="r">R</th>'}</tr></thead><tbody>${rows.map((p) => `<tr><td><b>${esc(p.symbol)}</b></td><td>${esc(p.setup)}${p.manual ? ' <span class="tag">you</span>' : ""}</td><td class="r">${p.score ?? "–"}</td><td class="r">${n2(p.plan.entry)}</td><td class="r">${n2(p.plan.stop)}</td><td class="r">${n2(p.plan.target)}</td><td class="r">${p.qty}</td>${kind === "pending" ? `<td>${esc(p.placedDate)}</td><td><button class="btn ghost sm" data-pact="scancel" data-id="${esc(p.id)}" data-sym="${esc(p.symbol)}">Cancel</button></td>` : kind === "open" ? `<td class="r">${n2(p.fill)}</td><td class="r">${n2(p.mark)}</td><td class="r">${p.held}</td><td class="r">${rs(p.unrealised)}</td><td><button class="btn ghost sm" data-pact="sclose" data-id="${esc(p.id)}" data-sym="${esc(p.symbol)}">Sell now</button></td>` : `<td class="r">${n2(p.fill)}</td><td class="r">${n2(p.exitPx)}</td><td>${esc(p.exitReason)} ${esc(p.exitDate)}</td><td class="r">${rs(p.net)}</td><td class="r">${p.rMult}</td>`}</tr>`).join("")}</tbody></table></div>` : `<div class="empty">None.</div>`;
pages.preopen = (v) => {
  const p = S.preopen, head = `<h1>Pre-open</h1><p class="sub">What Asia and the US did overnight, and a plain read of where NSE may open. Information only: it does not change which trades are taken.</p>`;
  if (!p) { v.innerHTML = head + `<div class="note warn">${S.errors.preopen ? "Global data unavailable: " + esc(S.errors.preopen) : "Loading global markets…"}</div>`; return; }
  const r = p.read, tone = { up: "up", down: "dn", flat: "mut", none: "mut" }[r.tone];
  const row = (x, kind) => {
    if (x.error) return `<tr><td>${esc(x.name)}<div class="faint mini">${esc(x.note)}</div></td><td colspan="3" class="faint">no data (${esc(x.error)})</td></tr>`;
    const main = kind === "asia" ? x.gap : kind === "us" ? (x.live ? x.change : x.lastClose) : x.change;
    const lbl = kind === "asia" ? (x.gap != null ? "opening gap" : "not open yet") : kind === "us" ? (x.live ? "trading now" : "last close") : "latest";
    const sub = kind === "asia" && x.gap == null ? (x.lastClose != null ? `last close ${pct(x.lastClose)}` : "") : "";
    return `<tr><td>${esc(x.name)}<div class="faint mini">${esc(x.note)}</div></td><td class="num">${(x.price < 1000 ? inr2 : inr).format(x.price)}</td><td class="num ${cls(main)}">${pct(main)}</td><td class="faint mini">${lbl}${sub ? "<br>" + sub : ""}</td></tr>`;
  };
  const tbl = (rows, kind) => `<table><thead><tr><th>Market</th><th class="num">Level</th><th class="num">Move</th><th></th></tr></thead><tbody>${rows.map((x) => row(x, kind)).join("")}</tbody></table>`;
  v.innerHTML = head + `<div id="jobbar"></div>
  <div class="grid">
  ${card("Likely NSE open", `<div class="v ${tone}" style="font-size:22px;font-weight:700;margin:2px 0 6px">${esc(r.headline)}</div><p class="mut" style="margin:0 0 8px">${esc(r.detail)}</p>${r.note ? `<div class="note warn">${esc(r.note)}</div>` : ""}<p class="faint mini" style="margin:8px 0 0">Blend = half the S&amp;P 500's move + half the average Asian opening gap${p.signal != null ? ` (now ${pct(p.signal)})` : ""}. Updated ${hhmm(p.at)} IST.</p>`, { cls: "c12" })}
  ${card("Asia", tbl(p.asia, "asia"), { cls: "c6" })}
  ${card("United States", tbl(p.us, "us"), { cls: "c6" })}
  ${card("Also worth a glance", tbl(p.context, "ctx"), { cls: "c12" })}
  ${card("How far to trust this", `<ul class="mut" style="margin:0;padding-left:18px;line-height:1.6">${p.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`, { cls: "c12" })}
  </div>`;
};

pages.paper = (v) => {
  const p = S.paper, head = `<h1>Paper Trading</h1><p class="sub">Fake money, real prices. Up to ${p?.limits?.intradayPerDay ?? 5} intraday trades a day and ${p?.limits?.swingPerMonth ?? 10} swing trades a month, picked automatically, by you, or both. No order is ever sent to a broker.</p>`;
  if (!p) { v.innerHTML = head + `<div class="note warn">Paper trading data unavailable${S.errors.paper ? ": " + esc(S.errors.paper) : ""}.</div>`; return; }
  const I = p.intraday, W = p.swing, li = p.last?.intraday, ls = p.last?.swing;
  const status = !p.enabled ? `<div class="note warn"><b>Paused.</b> Nothing is being recorded.</div>`
    : !p.started ? `<div class="note"><b>Starts ${esc(p.startDate)} at the 09:15 open.</b> Keep this dashboard running (or use <code>node src/cli.js paper run</code>) and it records trades by itself. Intraday signals are checked every 5 minutes; swing orders are set after each close.</div>`
    : `<div class="note">Running. ${li ? `Last intraday check ${hhmm(li.at)} IST over ${li.symbols} stocks${li.failed ? ` (${li.failed} failed)` : ""}${li.feed_lag_min != null ? `; newest price bar is ${li.feed_lag_min} min old` : ""}.` : "No intraday check has run yet today."} ${ls ? `Last swing update ${esc(ls.at.slice(0, 16).replace("T", " "))}Z.` : ""}</div>`;
  const honest = `<div class="note warn"><b>Read this first.</b> The 11 intraday strategies lost money after costs in the backtest, so expect this book to lose too. It exists to show what really happens with live prices, not to prove an edge. Swing trades are taken only when a stock passes every mandatory filter with a score of 60+, so some months may have fewer than ${p.limits.swingPerMonth}. Prices from Yahoo are delayed; they are good enough for a forward test, not for execution.</div>`;
  const eq = (b) => `<span class="faint">equity </span>${money(b.equity)}`;
  v.innerHTML = head + `<div id="jobbar"></div>${status}<div style="height:10px"></div>${honest}<div style="height:14px"></div>
  <div class="kpis">${kpi("Intraday today", `${I.today.count} / ${I.today.max}`, `${I.open.length} open`, "")}${kpi("Intraday net P&L", money(I.net), `${I.n} closed · win ${I.win_pct ?? "–"}%`, cls(I.net))}${kpi("Swing this month", `${W.month.used} / ${W.month.max}`, `${W.month.filled} filled · ${W.month.pending} waiting`, "")}${kpi("Swing net P&L", money(W.net), `${W.n} closed · win ${W.win_pct ?? "–"}%`, cls(W.net))}</div>
  <div class="grid">
  ${paperTradeCards(p)}
  ${card("Intraday book", `<p class="mut mini" style="margin:0 0 8px">${eq(I)} · unrealised ${rs(I.unrealised)} · average ${I.avg_r ?? "–"} R per trade · costs paid ₹${inr.format(I.cost)}</p><h3 style="font-size:13px;margin:4px 0">Open now</h3>${intTable(I.open, true)}<h3 style="font-size:13px;margin:12px 0 4px">Closed (latest 100)</h3>${intTable(I.closed, false)}`, { cls: "c12" })}
  ${card("Intraday equity", `<div id="pEqI"></div>`, { cls: "c6" })}
  ${card("By strategy", I.by_strategy.length ? `<table><thead><tr><th>Strategy</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Avg R</th><th class="r">Net</th></tr></thead><tbody>${I.by_strategy.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.n}</td><td class="r">${x.win_pct}</td><td class="r">${x.avg_r}</td><td class="r">${rs(x.net)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No closed trades yet.</div>`, { cls: "c6" })}
  ${card("Swing book", `<p class="mut mini" style="margin:0 0 8px">${eq(W)} · unrealised ${rs(W.unrealised)} · average ${W.avg_r ?? "–"} R per trade</p><h3 style="font-size:13px;margin:4px 0">Waiting buy-stop orders</h3>${swTable(W.pending, "pending")}<h3 style="font-size:13px;margin:12px 0 4px">Open positions</h3>${swTable(W.open, "open")}<h3 style="font-size:13px;margin:12px 0 4px">Closed</h3>${swTable(W.closed, "closed")}${W.cancelled.length ? `<h3 style="font-size:13px;margin:12px 0 4px">Orders that never filled</h3><ul class="mut mini" style="margin:0;padding-left:18px">${W.cancelled.map((o) => `<li>${esc(o.symbol)}: ${esc(o.why)} (${esc(o.date)})</li>`).join("")}</ul>` : ""}`, { cls: "c12" })}
  ${card("Swing equity", `<div id="pEqS"></div>`, { cls: "c6" })}
  ${card("Activity log", p.log.length ? `<div class="scroll" style="max-height:260px"><table><tbody>${p.log.map((l) => `<tr><td class="faint" style="white-space:nowrap">${esc(l.t.slice(5, 16).replace("T", " "))}Z</td><td>${esc(l.kind)}</td><td>${esc(l.msg)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Nothing yet.</div>`, { cls: "c6" })}
  ${paperControls(p)}</div>`;
  bindPaperForms();
  const ch = (id, b, col) => { const h = $(id); if (!h) return; if (b.curve.length < 2) { h.innerHTML = `<div class="empty">The curve appears after the first closed trade.</div>`; return; }
    lineChart(h, [{ name: "Equity", color: col, pts: b.curve.map((q, i) => ({ x: i, y: q.e, label: q.d.slice(5), tip: `${q.d}: ${money(q.e)}` })) }], { yfmt: (y) => "₹" + inr.format(Math.round(y)) }); };
  ch("#pEqI", I, COL[0]); ch("#pEqS", W, COL[1] ?? COL[0]);
};

// ------------------------------------------------------------------ shell
const NAV = [["overview", "◧", "Overview"], ["market", "◉", "Live Market"], ["preopen", "☀", "Pre-open"], ["swing", "⇅", "Swing Trading"], ["day", "⚡", "Day Trading"], ["paper", "✎", "Paper Trading"], ["fundamentals", "▤", "Fundamental Research"], ["portfolio", "◔", "My Portfolio"], ["backtest", "⟲", "Backtesting"], ["risk", "⚠", "Risk Centre"], ["alerts", "♪", "Alerts"], ["sources", "⇄", "Data Sources"], ["settings", "⚙", "Settings"]];
const route = () => (location.hash.replace("#/", "") || "overview");
function chrome() {
  $("#nav").innerHTML = NAV.map(([id, ic, l]) => `<a href="#/${id}" class="${route() === id ? "on" : ""}" ${route() === id ? 'aria-current="page"' : ""}><span class="ic">${ic}</span>${l}</a>`).join("");
  const o = S.status.market_open; $("#live").className = "badge" + (o ? " open" : ""); $("#live").innerHTML = `<i></i>${o ? "Live Market" : "Market Closed"}`;
  const n = (S.triggers?.items ?? []).filter((i) => i.status === "TRIGGERED" || i.status === "NEAR").length; $("#bellN").hidden = !n; $("#bellN").textContent = n;
  $("#avatar").textContent = S.portfolio?.connected ? (S.portfolio.user ?? "?")[0].toUpperCase() : "?"; $("#avatar").title = S.portfolio?.connected ? `Kite: ${S.portfolio.user}` : "Kite not connected";
  $("#sideFoot").textContent = S.report ? `Scan ${asOf()}` : "No scan yet";
  $("#disc").textContent = S.report?.disclaimer ?? "Decision-support only, not investment advice. Backtest and paper-trade before risking capital.";
  $("#symlist").innerHTML = cands().map((c) => `<option value="${esc(c.symbol)}">`).join("");
}
function render() { chrome(); const v = $("#view"); const p = pages[route()] ?? pages.overview; v.classList.remove("reload"); p(v); jobUI(); }

function jobUI() { const bar = $("#jobbar"); if (!bar) return; const j = S.job; if (!j) return;
  if (j.running) bar.innerHTML = `<div class="note">Running ${esc(j.name)}… ${j.done}/${j.total || "?"}<div class="progress"><i style="width:${j.total ? (j.done / j.total) * 100 : 5}%"></i></div></div>`;
  else if (j.error) bar.innerHTML = `<div class="note warn">${esc(j.name)} failed: ${esc(j.error)}</div>`; else if (j.finished) bar.innerHTML = `<div class="note">${esc(j.name)} finished ✓</div>`; }

async function load(which = ["report", "market", "portfolio", "settings", "status", "triggers", "backtest", "intraday", "paper"]) {
  const map = { preopen: "/api/preopen", paper: "/api/paper", intraday: "/api/intraday", report: "/api/report", market: "/api/market", portfolio: "/api/portfolio", settings: "/api/settings", status: "/api/status", triggers: "/api/triggers", backtest: "/api/backtest" };
  await Promise.all(which.map(async (k) => { try { const d = await api(map[k]); S[k] = (k === "report" || k === "intraday" || k === "paper") && d.error ? null : d; S.errors[k] = null; } catch (e) { S.errors[k] = e.message; } }));
}
async function pollJob() { try { S.job = await api("/api/job"); } catch { return; }
  if (S.job.running) { jobUI(); setTimeout(pollJob, 1500); } else if (S.job.finished && S.job.finished !== seenFinish) { seenFinish = S.job.finished; await load(); render(); } else jobUI(); }
let seenFinish = null;
async function startJob(kind) { try { S.job = await post(`/api/${kind}`); jobUI(); setTimeout(pollJob, 1000); } catch (e) { S.job = { name: kind, running: false, error: e.message }; jobUI(); } }

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-stock],[data-ticket],[data-act],[data-pact],[data-approve],[data-unapprove]"); if (!t) return;
  if (t.dataset.ticket) return showTicket(t.dataset.ticket); if (t.dataset.stock) return showStock(t.dataset.stock);
  if (t.dataset.act) { t.disabled = true; return startJob(t.dataset.act); }
  if (t.dataset.pact) return paperAct(t);
  if (t.dataset.approve) { const c = cands().find((x) => x.symbol === t.dataset.approve), a = approvals.get(); a[c.symbol] = { plan: c.plan, qty: c.sizing?.qty ?? 0, at: Date.now() }; approvals.set(a); closeModal(); render(); }
  if (t.dataset.unapprove) { const a = approvals.get(); delete a[t.dataset.unapprove]; approvals.set(a); render(); }
});
$("#search").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.value.trim()) { showStock(e.target.value.trim().toUpperCase().replace(/[^A-Z0-9&-]/g, "")); e.target.value = ""; } });
$("#bell").addEventListener("click", () => (location.hash = "#/alerts"));
window.addEventListener("hashchange", async () => { if (route() === "backtest") await load(["backtest"]); if (route() === "day") await load(["intraday"]); if (route() === "paper") await load(["paper"]); if (route() === "preopen") await load(["preopen"]); if (route() === "sources") await loadSources(); render(); });
await load(); if (route() === "preopen") await load(["preopen"]); render(); pollJob();
setInterval(async () => { if (route() === "settings" || route() === "sources" || !modal.hidden || document.hidden || document.activeElement?.closest?.("form")) return; await load(route() === "paper" ? ["market", "status", "triggers", "portfolio", "paper"] : route() === "preopen" ? ["market", "status", "triggers", "portfolio", "preopen"] : ["market", "status", "triggers", "portfolio"]); render(); }, 60000);

// sign out
document.getElementById("logout")?.addEventListener("click", async () => { await fetch("/api/logout", { method: "POST" }).catch(() => {}); location.replace("/login"); });

// Local web dashboard: serves web/ and a small JSON API over the scanner, Yahoo NSE data and Kite REST (read-only).
// Binds to 127.0.0.1 only. Never sends credentials to the browser and never places orders.
import fs from "node:fs";
import { getResult, getSettings, putSettings, saveResult } from "./db.js";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, marketOpen } from "./alerts.js";
import { backtest } from "./backtest.js";
import { defaultConfig } from "./config.js";
import { scan } from "./engine.js";
import { ConnectorRegistry } from "./connectors.js";
import { loadEnv } from "./kite.js";
import { YahooNSEProvider } from "./providers/yahoo.js";
import { htmlReport } from "./report.js";
import { analyse, intradaySymbols, liveScan } from "./intraday.js";
import { makeRunner } from "./paper.js";
import { preopen } from "./preopen.js";
import { authConfig, clearFails, credentialsOk, endSession, lockedFor, recordFail, sessionOk, startSession } from "./auth.js";
import { loadUniverse } from "./universe.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
const RANGES = { "1D": ["1d", "5m"], "1W": ["5d", "30m"], "1M": ["1mo", "1d"], "3M": ["3mo", "1d"], "1Y": ["1y", "1d"] };
const INDICES = ["NIFTY 50", "NIFTY BANK", "INDIA VIX"];

const readSettings = () => { try { return { capital: 50000, riskPerTradePct: 1, ...getSettings() }; } catch { return { capital: 50000, riskPerTradePct: 1 }; } };
const writeSettings = (s) => putSettings(s);
const readJson = (f) => { try { return getResult(f.replace(/\.json$/, "")); } catch { return null; } };

const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  if (hit?.p) return hit.p;
  const p = fn().then((v) => { memo.set(key, { at: Date.now(), v }); return v; }, (e) => { memo.delete(key); throw e; });
  memo.set(key, { at: hit?.at ?? 0, v: hit?.v, p });
  return p;
}

function points(json) {
  const r = json?.chart?.result?.[0]; if (!r?.timestamp) throw new Error(json?.chart?.error?.description ?? "no data");
  const c = r.indicators.quote[0].close, pts = [];
  r.timestamp.forEach((t, i) => { if (c[i] != null) pts.push({ t: t * 1000, c: c[i] }); });
  return { pts, meta: r.meta, r };
}

export async function start({ port = 8787 } = {}) {
  const prov = await new YahooNSEProvider().connect();
  const reg = new ConnectorRegistry({ port });
  const src = () => reg.priceProvider(prov); // provider chosen on the Data Sources page (Yahoo by default)
  const srcName = () => reg.get(reg.sources.prices).name;
  let job = { name: null, running: false, done: 0, total: 0, error: null, finished: null };
  const runJob = (name, fn) => {
    if (job.running) throw Object.assign(new Error(`${job.name} is already running`), { status: 409 });
    job = { name, running: true, done: 0, total: 0, error: null, finished: null };
    fn((i, n) => { job.done = i; job.total = n; }).then(() => { job.finished = new Date().toISOString(); }, (e) => { job.error = e.message; })
      .finally(() => { job.running = false; memo.clear(); });
  };

  // Paper trading runs in this process while the dashboard is up. It only reads prices; there is no order path.
  const scanNow = async () => {
    if (job.running) return false;
    api["POST /api/scan"]();
    while (job.running) await new Promise((r) => setTimeout(r, 1000));
    return !job.error;
  };
  const paper = makeRunner({ prov, scanNow, settings: readSettings });

  const api = {
    "GET /api/report": () => readJson("report.json") ?? { error: "no report yet - run a scan" },
    "GET /api/settings": () => readSettings(),
    "GET /api/job": () => job,
    "GET /api/backtest": () => readJson("backtest.json") ?? { error: "no backtest yet" },
    "GET /api/status": () => ({ price_source: srcName(), account_source: reg.sources.account, market_open: marketOpen(), server_time: new Date().toISOString(), live_orders_enabled: loadEnv().LIVE_ORDERS_ENABLED === "true" }),
    "GET /api/portfolio": () => cached(`acct:${reg.sources.account}`, 30000, () => reg.account()),
    "GET /api/connectors": () => reg.list(),
    "GET /api/env": () => reg.envStatus(),
    "POST /api/env": (q, b) => { const r = reg.saveEnv(b); memo.clear(); return r; },
    "POST /api/connectors": (q, b) => reg.add(b),
    "POST /api/connectors/import": () => reg.importClaude(),
    "POST /api/connectors/select": (q, b) => { const r = reg.setSources(b); memo.clear(); return r; },
    "POST /api/connectors/connect": (q, b) => reg.connect(String(b.id)),
    "POST /api/connectors/disconnect": (q, b) => reg.disconnect(String(b.id)),
    "POST /api/connectors/signout": (q, b) => reg.signOut(String(b.id)),
    "POST /api/connectors/remove": (q, b) => { const r = reg.remove(String(b.id)); memo.clear(); return r; },
    "POST /api/connectors/test": (q, b) => reg.test(String(b.id), prov),
    "POST /api/connectors/kite-login": (q, b) => reg.kiteLogin(String(b.id)),
    "GET /api/connectors/tools": (q) => reg.tools(q.get("id")),
    "GET /api/preopen": () => cached("preopen", 60000, () => preopen()),
    "GET /api/market": () => cached("market", 30000, async () => {
      const out = {};
      for (const s of INDICES) {
        try { const { meta } = points(await prov.chart(s, "1d", "5m")); out[s] = { price: meta.regularMarketPrice, prev: meta.chartPreviousClose }; }
        catch (e) { out[s] = { error: e.message }; }
      }
      return out;
    }),
    "GET /api/chart": (q) => {
      const rg = RANGES[q.get("range")] ?? RANGES["1D"], sym = INDICES.includes(q.get("symbol")) || q.get("symbol") === "NIFTY 500" ? q.get("symbol") : "NIFTY 50";
      return cached(`chart:${sym}:${rg}`, 60000, async () => {
        const { pts, meta } = points(await prov.chart(sym, rg[0], rg[1]));
        return { symbol: sym, range: q.get("range"), interval: rg[1], pts, prev: meta.chartPreviousClose, price: meta.regularMarketPrice };
      });
    },
    "GET /api/history": (q) => {
      const s = (q.get("symbol") ?? "").toUpperCase(); if (!/^[A-Z0-9&-]{1,20}$/.test(s)) throw Object.assign(new Error("bad symbol"), { status: 400 });
      return cached(`hist:${s}`, 3600000, async () => (await (await src()).history(s, 400)).slice(-150).map((b) => ({ d: b.date, c: b.close })));
    },
    "GET /api/triggers": () => cached("triggers", 60000, async () => {
      const rep = readJson("report.json"); if (!rep) return { items: [], market_open: marketOpen() };
      const pick = [...rep.candidates.filter((c) => c.rating === "Strong candidate"),
        ...rep.candidates.filter((c) => c.rating === "Watchlist").slice(0, 10)];
      const ltp = await (await src()).ltp(pick.map((c) => c.symbol));
      const items = pick.map((c) => { const p = ltp[c.symbol]; return { symbol: c.symbol, rating: c.rating, score: c.score, plan: c.plan, ltp: p ?? null,
        status: p ? evaluate(p, c.plan) : "NO DATA", dist_pct: p ? Math.round((c.plan.entry / p - 1) * 1e4) / 100 : null, blocked: c.filters_failed }; });
      return { items, market_open: marketOpen(), as_of: new Date().toISOString() };
    }),
    "GET /api/dividends": (q) => {
      const syms = (q.get("symbols") ?? "").split(",").filter((s) => /^[A-Z0-9&-]{1,20}$/.test(s)).slice(0, 25);
      return Promise.all(syms.map((s) => cached(`div:${s}`, 86400000, async () => {
        try {
          const { r, meta } = points(await prov.chart(s, "1y", "1d", "&events=div"));
          const divs = Object.values(r.events?.dividends ?? {}), total = divs.reduce((a, d) => a + d.amount, 0);
          return { symbol: s, ttm_per_share: Math.round(total * 100) / 100, yield_pct: meta.regularMarketPrice ? Math.round((total / meta.regularMarketPrice) * 1e4) / 100 : null, payouts: divs.length };
        } catch (e) { return { symbol: s, error: e.message }; }
      })));
    },
    "POST /api/settings": (q, body) => {
      const capital = Number(body.capital), risk = Number(body.riskPerTradePct);
      if (!(capital >= 1000 && capital <= 1e9) || !(risk > 0 && risk <= 5)) throw Object.assign(new Error("capital must be 1,000 to 1,000,000,000 and risk 0-5%"), { status: 400 });
      writeSettings({ capital, riskPerTradePct: risk }); return readSettings();
    },
    "POST /api/scan": () => {
      const st = readSettings(), cfg = { ...defaultConfig(), capital: st.capital, riskPerTradePct: st.riskPerTradePct };
      runJob("scan", async (progress) => {
        const sp = await src(), rep = await scan(sp, loadUniverse(), cfg, {}, (i, n) => progress(i, n));
        saveResult("report", rep); fs.writeFileSync(path.join(ROOT, "report.html"), htmlReport(rep));
      }); return job;
    },
    "GET /api/paper": () => paper.summary(),
    "POST /api/paper/tick": async (q, b) => { if (!["intraday", "swing", "swing-pre"].includes(b.kind)) throw Object.assign(new Error("kind must be intraday, swing or swing-pre"), { status: 400 }); await paper.run(b.kind); return paper.summary(); },
    "POST /api/paper/enable": (q, b) => { paper.setEnabled(b.on !== false); return paper.summary(); },
    "POST /api/paper/config": (q, b) => { paper.configure(b.patch ?? b); return paper.summary(); },
    "POST /api/paper/auto": (q, b) => { paper.setAuto(String(b.book), b.on !== false); return paper.summary(); },
    "POST /api/paper/intraday/open": async (q, b) => { await paper.openIntraday(b); return paper.summary(); },
    "POST /api/paper/intraday/close": async (q, b) => { await paper.closeIntraday(String(b.id)); return paper.summary(); },
    "POST /api/paper/swing/open": async (q, b) => { await paper.openSwing(b); return paper.summary(); },
    "POST /api/paper/swing/close": async (q, b) => { await paper.closeSwing(String(b.id)); return paper.summary(); },
    "POST /api/paper/swing/cancel": (q, b) => { paper.cancelSwing(String(b.id)); return paper.summary(); },
    "POST /api/paper/reset": (q, b) => { if (b.confirm !== "RESET") throw Object.assign(new Error("send confirm: RESET to wipe the paper books"), { status: 400 }); paper.reset(); return paper.summary(); },
    "GET /api/intraday": () => readJson("intraday.json") ?? { error: "no intraday analysis yet" },
    "GET /api/intraday/live": () => cached("intraday-live", 60000, async () => {
      const st = readSettings(), rep = readJson("report.json"), syms = intradaySymbols(rep, loadUniverse(), defaultConfig().minMedianTurnover).slice(0, 40);
      return liveScan(await reg.intradayProvider(prov), syms, { capital: st.capital, riskPct: st.riskPerTradePct });
    }),
    "POST /api/intraday": () => {
      const st = readSettings(), rep = readJson("report.json"), syms = intradaySymbols(rep, loadUniverse(), defaultConfig().minMedianTurnover);
      runJob("intraday", async (progress) => {
        const res = await analyse(await reg.intradayProvider(prov), syms, { capital: st.capital, riskPct: st.riskPerTradePct, progress: (i, n) => progress(i, n) });
        saveResult("intraday", res);
      }); return job;
    },
    "POST /api/backtest": () => {
      const st = readSettings(), cfg = { ...defaultConfig(), capital: st.capital, riskPerTradePct: st.riskPerTradePct };
      runJob("backtest", async (progress) => {
        const res = await backtest(await src(), loadUniverse(), cfg, { capital: st.capital, progress: (i, n) => progress(i, n) });
        saveResult("backtest", res);
      }); return job;
    },
  };

  const auth = authConfig(), hostOk = (h) => auth.allowedHosts.includes(h);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x"), send = (code, body, type = "application/json", headers = {}) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store", ...headers }); res.end(body); };
    const redirect = (to, headers = {}) => { res.writeHead(302, { location: to, ...headers }); res.end(); };
    try {
      if (req.method === "POST") { // block cross-site requests from other pages in the browser
        const o = req.headers.origin; let oh = null; try { oh = o ? new URL(o).hostname : null; } catch { /* bad origin */ }
        if (o && !(oh && hostOk(oh))) return send(403, '{"error":"forbidden origin"}');
      }
      const host = (req.headers.host ?? "").replace(/:\d+$/, ""); // DNS-rebinding guard
      if (!hostOk(host)) return send(403, '{"error":"forbidden host"}');
      const ip = req.socket.remoteAddress ?? "?";

      // Sign-in: the login page and its API are open; everything else needs a session cookie.
      if (req.method === "GET" && url.pathname === "/login") return sessionOk(req) ? redirect("/") : send(200, fs.readFileSync(path.join(WEB, "login.html")), "text/html; charset=utf-8");
      if (req.method === "POST" && url.pathname === "/api/login") {
        const wait = lockedFor(ip); if (wait) return send(429, JSON.stringify({ error: `Too many attempts. Try again in ${wait} min.` }));
        let raw = ""; for await (const ch of req) { raw += ch; if (raw.length > 4096) break; }
        let body = {}; try { body = JSON.parse(raw || "{}"); } catch { /* treated as failed login */ }
        if (!credentialsOk(String(body.user ?? ""), String(body.pass ?? ""), auth)) { recordFail(ip); return send(401, '{"error":"Wrong username or password"}'); }
        clearFails(ip); return send(200, '{"ok":true}', "application/json", { "set-cookie": startSession(auth) });
      }
      if (req.method === "POST" && url.pathname === "/api/logout") return send(200, '{"ok":true}', "application/json", { "set-cookie": endSession(req, auth) });
      if (!sessionOk(req)) {
        if (url.pathname.startsWith("/api/")) return send(401, '{"error":"sign in required"}');
        return redirect("/login");
      }

      if (url.pathname === "/oauth/callback") { // OAuth redirect from an MCP server's login page
        const page = (t, m) => send(200, `<!doctype html><meta charset=utf-8><title>${t}</title><body style="font:16px system-ui;background:#0b1220;color:#e6edf7;padding:48px"><h2>${t}</h2><p>${m}</p><p><a style="color:#6aa9ff" href="/#/sources">Back to Data Sources</a></p>`, "text/html; charset=utf-8");
        const err = url.searchParams.get("error"); if (err) return page("Login was not completed", String(url.searchParams.get("error_description") ?? err).replace(/[<>&]/g, ""));
        try { const r = await reg.finishAuth(url.searchParams.get("state"), url.searchParams.get("code")); memo.clear(); return page("Connected", `${r.name.replace(/[<>&]/g, "")}: ${r.state}${r.error ? " - " + r.error.replace(/[<>&]/g, "") : ""}`); }
        catch (e) { return page("Login failed", String(e.message).replace(/[<>&]/g, "")); }
      }
      const handler = api[`${req.method} ${url.pathname}`];
      if (handler) {
        let body = {}; if (req.method === "POST") { let raw = ""; for await (const ch of req) { raw += ch; if (raw.length > 1e5) throw new Error("body too large"); } body = raw ? JSON.parse(raw) : {}; }
        return send(200, JSON.stringify(await handler(url.searchParams, body)));
      }
      if (req.method !== "GET") return send(405, '{"error":"method not allowed"}');
      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1), file = path.join(WEB, name);
      if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, '{"error":"not found"}');
      send(200, fs.readFileSync(file), MIME[path.extname(file)] ?? "application/octet-stream");
    } catch (e) { send(e.status ?? 500, JSON.stringify({ error: e.message })); }
  });
  server.on("close", () => paper.stop());
  await new Promise((ok, bad) => { server.once("error", bad); server.listen(port, process.env.BIND_HOST || "127.0.0.1", ok); });
  if (process.env.PAPER_AUTOSTART !== "0") paper.start();
  console.log(`AlgoTradeBOT dashboard: http://127.0.0.1:${port}  (Ctrl+C to stop)`);
  return server;
}

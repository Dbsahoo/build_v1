// Zerodha Kite MCP provider (Node). Uses the official @modelcontextprotocol/sdk.
// Kite login is bound to the MCP session -> keep ONE connected client for login + all calls.
// Tool/arg names are from public Kite MCP docs and were not verified live; run `npm run doctor`
// and override names in ~/.bharat_swing/kite_tools.json if they differ.
import fs from "node:fs";
import { DATA_DIR } from "../paths.js";
import { cacheFresh } from "../cache.js";
import { getBars, loadTokens, putBars, saveToken } from "../db.js";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";

export const DEFAULT_URL = process.env.KITE_MCP_URL || "https://mcp.kite.trade/mcp";
const DIR = DATA_DIR;
const TOOLS = { login: "login", profile: "get_profile", holdings: "get_holdings", positions: "get_positions",
  ltp: "get_ltp", quotes: "get_quotes", historical: "get_historical_data", search: "search_instruments",
  margins: "get_margins", orders: "get_orders", place_order: "place_order" };
const RENAMED = { TATAMOTORS: "TMPV", LTIM: "LTM" }; // tickers renamed after demergers/mergers
const KNOWN_TOKENS = { "NIFTY 50": 256265, "NIFTY BANK": 260105 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Read-only allow-list. Hosted Kite MCP exposes a few tools that take a `mode`; only these (tool, mode) pairs may be called from the dashboard.
const SAFE_MODES = { market: ["quote", "ltp", "ohlc", "historical", "search", "option_chain"], portfolio: ["profile", "margins", "holdings", "positions"],
  session: ["status"], orders: ["list", "history", "trades", "all_trades"], mutual_funds: ["holdings"], gtt: ["list"], alerts: ["get"] };
export function isReadOnlyCall(tool, args = {}) {
  if (tool === "help") return true;
  if (SAFE_MODES[tool]) return SAFE_MODES[tool].includes(args?.mode);
  return /^(get|list|search)_/.test(tool) && !/(place|modify|cancel|delete|create)/i.test(tool); // older per-endpoint servers
}
export function payload(res) {
  if (res?.isError) throw new Error(res.content?.map((c) => c.text).join(" ") || "tool error");
  if (res?.structuredContent) return res.structuredContent.result ?? res.structuredContent;
  const text = (res?.content ?? []).filter((c) => c.text).map((c) => c.text).join("\n");
  try { return JSON.parse(text); } catch { return text; }
}

export class KiteMCPProvider {
  name = "Zerodha Kite MCP";
  // client: an already-connected MCP Client (e.g. from the dashboard's connector registry); it is not closed here.
  constructor({ url = DEFAULT_URL, stdio = null, minIntervalMs = 400, client = null, name = null } = {}) {
    Object.assign(this, { url, stdio, minIntervalMs, lastCall: 0, client, external: !!client });
    if (name) this.name = name;
    const ov = path.join(DIR, "kite_tools.json");
    this.tools = { ...TOOLS, ...(fs.existsSync(ov) ? JSON.parse(fs.readFileSync(ov, "utf8")) : {}) };
    this.tokens = { ...KNOWN_TOKENS, ...loadTokens() };
  }

  async connect() {
    if (this.external) return this;
    let Client;
    try { ({ Client } = await import("@modelcontextprotocol/sdk/client/index.js")); }
    catch { throw new Error("Missing dependency. Run `npm install` in the node/ folder."); }
    this.client = new Client({ name: "algotradebot", version: "0.2.0" });
    let transport;
    if (this.stdio) {
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      transport = new StdioClientTransport({ command: this.stdio[0], args: this.stdio.slice(1) });
    } else {
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      transport = new StreamableHTTPClientTransport(new URL(this.url));
    }
    try { await this.client.connect(transport); }
    catch (e) {
      // older servers: fall back to SSE transport
      const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
      this.client = new Client({ name: "algotradebot", version: "0.2.0" });
      await this.client.connect(new SSEClientTransport(new URL(this.url.replace(/\/mcp$/, "/sse"))));
    }
    return this;
  }
  close() { return this.external ? undefined : this.client?.close(); }

  async call(name, args = {}) {
    if (this.external && !isReadOnlyCall(name, args)) throw new Error(`blocked: ${name}${args?.mode ? ` mode=${args.mode}` : ""} is not a read-only call`);
    const wait = this.minIntervalMs - (Date.now() - this.lastCall);
    if (wait > 0) await sleep(wait);
    try { return payload(await this.client.callTool({ name, arguments: args })); }
    finally { this.lastCall = Date.now(); }
  }
  // true for the hosted server's mode-based tools (market/portfolio/orders/...), false for older per-endpoint tool names
  async modern() { if (this._modern == null) this._modern = (await this.listTools()).some((t) => t.name === "market" && t.inputSchema?.properties?.mode); return this._modern; }
  async listTools() { return (await this.client.listTools()).tools; }

  async login(interactive = true) {
    const out = await this.call(this.tools.login);
    const text = typeof out === "string" ? out : JSON.stringify(out);
    console.log("\nOpen this URL, log in to Zerodha, then come back:\n  ", text.match(/https?:\/\/\S+/)?.[0] ?? text, "\n");
    if (interactive) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await rl.question("Press Enter after completing the Kite login... "); rl.close();
    }
    const prof = await this.call(this.tools.profile);
    console.log("Logged in:", prof?.user_name ?? prof);
  }

  async resolve(symbol) {
    if (this.tokens[symbol]) return this.tokens[symbol];
    const save = (t) => { this.tokens[symbol] = t; saveToken(symbol, t); return t; };
    if (await this.modern()) { // hosted server: market/search returns exact tradingsymbol rows with instrument_token
      const ts = RENAMED[symbol] ?? symbol, isIdx = /^(NIFTY|INDIA VIX|SENSEX)/.test(ts);
      const r = await this.call("market", { mode: "search", query: ts, limit: 25 }), rows = Array.isArray(r?.data) ? r.data : [];
      const hit = rows.find((x) => String(x.tradingsymbol).toUpperCase() === ts.toUpperCase() && (isIdx ? x.segment === "INDICES" : x.exchange === "NSE" && x.segment === "NSE"));
      if (hit?.instrument_token) return save(Number(hit.instrument_token));
      throw new Error(`Kite has no NSE instrument named ${ts}`);
    }
    for (const q of symbol.startsWith("NIFTY") ? [symbol] : [`NSE:${symbol}`, symbol]) {
      let res; try { res = await this.call(this.tools.search, { query: q }); } catch { continue; }
      const rows = Array.isArray(res) ? res : res?.instruments ?? res?.data ?? [];
      for (const r of rows) {
        const ts = String(r?.tradingsymbol ?? r?.symbol ?? "").toUpperCase();
        const ex = String(r?.exchange ?? "NSE").toUpperCase(), tok = r?.instrument_token ?? r?.token;
        if (tok && ts === symbol.toUpperCase() && (ex === "NSE" || ex === "INDICES")) return save(Number(tok));
      }
      if (typeof res === "string") {
        const m = res.match(new RegExp(symbol.replace(/[.*+?^${}()|[\]\\&]/g, "\\$&") + "\\D+?(\\d{4,9})"));
        if (m) return save(Number(m[1]));
      }
    }
    throw new Error(`Cannot resolve instrument token for ${symbol}; add it to the instrument_tokens table in the database`);
  }

  // 5-minute bars for the day-trading engine, fetched in <=90-day chunks (the server caps a request at 100 days).
  // Returns [{ts,date,min,open,high,low,close,volume}] inside 09:15-15:30 IST, cached per day.
  async intraday(symbol, days = 500) {
    const key = symbol.replace(/[^A-Za-z0-9]/g, "_") + `.${days}`, hit = getBars("kite_intraday", key);
    if (hit && new Date(hit.fetchedAt).toDateString() === new Date().toDateString()) return hit.bars;
    if (!(await this.modern())) throw new Error("intraday history needs the hosted Kite MCP server");
    const tok = await this.resolve(symbol), seen = new Map(), fmt = (d, end) => d.toISOString().slice(0, 10) + (end ? " 15:30:00" : " 09:15:00");
    for (let end = new Date(); end > new Date(Date.now() - days * 864e5); ) {
      const start = new Date(end.getTime() - 90 * 864e5);
      const res = await this.call("market", { mode: "historical", instrument_token: tok, interval: "5minute", from_date: fmt(start), to_date: fmt(end, true) });
      for (const c of res?.data ?? []) {
        const t = Date.parse(c.date), hh = Number(String(c.date).slice(11, 13)), mm = Number(String(c.date).slice(14, 16)), min = hh * 60 + mm;
        if (!Number.isFinite(t) || min < 555 || min >= 930 || !(c.close > 0)) continue;
        seen.set(t, { ts: t, date: String(c.date).slice(0, 10), min, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 });
      }
      end = new Date(start.getTime() - 864e5);
    }
    const bars = [...seen.values()].sort((a, b) => a.ts - b.ts);
    if (!bars.length) throw new Error(`no intraday candles for ${symbol}`);
    putBars("kite_intraday", key, bars);
    return bars;
  }

  async history(symbol, days = 400) {
    const key = symbol.replace(/ /g, "_").replace(/&/g, "and") + (days > 400 ? `.${days}` : ""), hit = getBars("kite_daily", key);
    if (hit && cacheFresh(hit.fetchedAt)) return hit.bars;
    const tok = await this.resolve(symbol), to = new Date(), from = new Date(to - days * 864e5);
    const modern = await this.modern();
    const res = await this.call(modern ? "market" : this.tools.historical, { ...(modern ? { mode: "historical" } : {}), instrument_token: tok,
      from_date: from.toISOString().slice(0, 10) + " 00:00:00", to_date: to.toISOString().slice(0, 10) + " 23:59:59", interval: "day" });
    const bars = parseCandles(res);
    if (!bars.length) throw new Error(`no candles for ${symbol}`);
    putBars("kite_daily", key, bars);
    return bars;
  }

  async ltp(symbols) {
    const modern = await this.modern();
    const res = await this.call(modern ? "market" : this.tools.ltp, { ...(modern ? { mode: "ltp" } : {}), instruments: symbols.map((s) => `NSE:${s}`) });
    const out = {};
    if (res && typeof res === "object")
      for (const [k, v] of Object.entries(res.data && typeof res.data === "object" ? res.data : res)) if (v?.last_price != null) out[k.split(":").pop()] = Number(v.last_price);
    return out;
  }

  async holdings() {
    const res = await this.call(...await this.account("holdings"));
    const rows = Array.isArray(res) ? res : res?.data ?? res?.holdings ?? [];
    return Object.fromEntries(rows.filter((r) => r?.tradingsymbol)
      .map((r) => [r.tradingsymbol, Number(r.quantity ?? 0) * Number(r.last_price ?? r.average_price ?? 0)]));
  }

  // [tool, args] for an account read, in whichever tool style the server uses
  async account(what) {
    if (await this.modern()) return what === "orders" ? ["orders", { mode: "list" }] : ["portfolio", { mode: what, ...(what === "holdings" || what === "positions" ? { type: "full" } : {}) }];
    return [this.tools[what]];
  }
  placeOrder(args) { return this.call(this.tools.place_order, args); }
}

// IST calendar date of a Kite timestamp ("2024-01-02T00:00:00+0530")
const istDate = (ts) => {
  const s = String(ts);
  if (/^\d{4}-\d{2}-\d{2}(T00:00:00)?(\+0530|\+05:30)?$/.test(s)) return s.slice(0, 10);
  return new Date(new Date(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
};

export function parseCandles(res) {
  let rows = res;
  if (typeof res === "string") {
    try { rows = JSON.parse(res); } catch {
      const [head, ...ls] = res.trim().split(/\r?\n/); const h = head.toLowerCase().split(",");
      rows = ls.map((l) => Object.fromEntries(l.split(",").map((v, i) => [h[i], v])));
    }
  }
  if (rows && !Array.isArray(rows)) rows = rows.candles ?? rows.data ?? rows.result ?? [];
  const bars = rows.map((r) => Array.isArray(r)
    ? { date: istDate(r[0]), open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] }
    : { date: istDate(r.date ?? r.timestamp), open: +r.open, high: +r.high, low: +r.low, close: +r.close, volume: +r.volume });
  const byDate = new Map(bars.map((b) => [b.date, b]));
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

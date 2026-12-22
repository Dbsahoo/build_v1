// Connector registry for the dashboard: built-in sources (Yahoo, Kite REST) plus any MCP server
// (remote HTTP with OAuth or a bearer token, or a local stdio command). Config lives in
// data/connectors.json (chmod 600); OAuth state in data/mcp_auth/<id>.json.
// Secrets (tokens, env values) never leave this process; list() returns only names and status.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR } from "./paths.js";
import { ENV_FILE, kiteSnapshot, loadEnv } from "./kite.js";
import { isReadOnlyCall, KiteMCPProvider, parseCandles, payload } from "./providers/kiteMcp.js";

const DIR = DATA_DIR;
const CONF = path.join(DIR, "connectors.json"), AUTH = path.join(DIR, "mcp_auth");
const KITE_MCP = "https://mcp.kite.trade/mcp";
// Tools that can move money or change orders are never callable from the dashboard.
export const BLOCKED_TOOL = { test: (n, args) => !isReadOnlyCall(n, args) }; // allow-list on (tool, mode); everything else, incl. orders and GTTs, is refused
const CLAUDE_CONFIGS = [
  ["Claude Desktop", path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json")],
  ["Claude Desktop (3p)", path.join(os.homedir(), "Library", "Application Support", "Claude-3p", "claude_desktop_config.json")],
  ["Claude Code", path.join(os.homedir(), ".claude.json")],
];
const BUILTIN = [
  { id: "yahoo", name: "Yahoo Finance (NSE)", transport: "builtin", builtin: true, roles: ["prices"], note: "Public chart API, delayed. No login." },
  { id: "kite-rest", name: "Zerodha Kite (REST API)", transport: "builtin", builtin: true, roles: ["account"], note: "Uses KITE_API_KEY and KITE_ACCESS_TOKEN from config.env. Read-only." },
  { id: "kite-mcp", name: "Zerodha Kite MCP", transport: "http", url: KITE_MCP, adapter: "kite", builtin: true, note: "Zerodha's hosted MCP server. It only accepts its own OAuth login; the REST access token in config.env is rejected (HTTP 401)." },
];
const writeSecure = (f, obj) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj, null, 1), { mode: 0o600 }); fs.chmodSync(f, 0o600); };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
// ---- config.env editing: only whitelisted keys, values never returned to the browser, file kept chmod 600
const EDITABLE = /^(KITE_API_KEY|KITE_ACCESS_TOKEN|MCP_[A-Z0-9]{1,12}_(NAME|URL|TOKEN|COMMAND|KITE))$/;
export function setEnv(updates, file = ENV_FILE) {
  for (const [k, v] of Object.entries(updates)) {
    if (!EDITABLE.test(k)) throw Object.assign(new Error(`${k} can't be edited here`), { status: 400 });
    if (v != null && /[\r\n\0]/.test(String(v))) throw Object.assign(new Error(`${k}: value can't contain line breaks`), { status: 400 });
  }
  let lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
  if (lines.at(-1) === "") lines.pop();
  for (const [k, v] of Object.entries(updates)) {
    const i = lines.findIndex((l) => new RegExp(`^\\s*${k}\\s*=`).test(l));
    if (v == null || v === "") { if (i >= 0) lines.splice(i, 1); } else if (i >= 0) lines[i] = `${k}=${v}`; else lines.push(`${k}=${v}`);
  }
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 }); fs.chmodSync(file, 0o600);
}
const splitCmd = (x) => String(x ?? "").trim().match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^["']|["']$/g, "")) ?? [];
const rolesOf = (c) => c.roles ?? (c.adapter === "kite" ? ["prices", "account"] : []);

class FileOAuthProvider { // persists the SDK's OAuth state per connector
  constructor(id, redirect) { this.file = path.join(AUTH, `${id}.json`); this.redirect = redirect; this.authUrl = null; }
  #d() { return readJson(this.file, {}); }
  #set(k, v) { const d = this.#d(); if (v === undefined) delete d[k]; else d[k] = v; writeSecure(this.file, d); }
  get redirectUrl() { return this.redirect; }
  get clientMetadata() { return { client_name: "AlgoTradeBOT (local dashboard)", redirect_uris: [this.redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; }
  state() { const s = crypto.randomBytes(16).toString("hex"); this.#set("state", s); return s; }
  savedState() { return this.#d().state; }
  clientInformation() { const c = this.#d().client; return c && c._redirect === this.redirect ? c : undefined; } // re-register if the port changed
  saveClientInformation(ci) { this.#set("client", { ...ci, _redirect: this.redirect }); }
  tokens() { return this.#d().tokens; }
  saveTokens(t) { this.#set("tokens", t); }
  redirectToAuthorization(url) { this.authUrl = url.toString(); }
  saveCodeVerifier(v) { this.#set("verifier", v); }
  codeVerifier() { const v = this.#d().verifier; if (!v) throw new Error("no PKCE verifier saved"); return v; }
  invalidateCredentials(scope) { if (scope === "all") fs.rmSync(this.file, { force: true }); else ({ client: ["client"], tokens: ["tokens"], verifier: ["verifier"] }[scope] ?? []).forEach((k) => this.#set(k, undefined)); }
  hasTokens() { return !!this.#d().tokens; }
}

export class ConnectorRegistry {
  constructor({ port }) {
    this.redirect = `http://127.0.0.1:${port}/oauth/callback`;
    this.live = new Map(); // id -> {client, provider, kite, state, error, authUrl, tools, server, stderr}
    const saved = readJson(CONF, {});
    this.custom = saved.custom ?? [];
    this.sources = { prices: "yahoo", account: "kite-rest", ...saved.sources };
  }
  #save() { writeSecure(CONF, { custom: this.custom, sources: this.sources }); }
  // Connectors defined in config.env as MCP_<ID>_URL (remote) or MCP_<ID>_COMMAND (local), with optional _NAME, _TOKEN, _KITE=true
  envConnectors() {
    const e = loadEnv(), out = [];
    for (const k of Object.keys(e)) { const m = k.match(/^MCP_([A-Z0-9]{1,12})_(URL|COMMAND)$/); if (!m || !e[k]) continue; const id = m[1], g = (x) => e[`MCP_${id}_${x}`];
      const c = { id: "env-" + id.toLowerCase(), envId: id, fromEnv: true, name: g("NAME") || id, adapter: /^(1|true|yes)$/i.test(g("KITE") ?? "") ? "kite" : "generic" };
      if (m[2] === "URL") { c.transport = "http"; c.url = e[k]; if (g("TOKEN")) c.headers = { Authorization: `Bearer ${g("TOKEN")}` }; }
      else { c.transport = "stdio"; [c.command, ...c.args] = splitCmd(e[k]); if (!c.command) continue; }
      if (!out.some((x) => x.id === c.id)) out.push(c); }
    return out;
  }
  envStatus() { const e = loadEnv(); return { file: "config.env", kite: { api_key: !!e.KITE_API_KEY, access_token: !!e.KITE_ACCESS_TOKEN } }; }
  saveEnv(b) { const u = {}; for (const [k, f] of [["KITE_API_KEY", "api_key"], ["KITE_ACCESS_TOKEN", "access_token"]]) if (typeof b[f] === "string" && b[f].trim()) u[k] = b[f].trim(); if (!Object.keys(u).length) throw Object.assign(new Error("enter at least one value"), { status: 400 }); setEnv(u); return this.envStatus(); }
  all() { return [...BUILTIN, ...this.envConnectors(), ...this.custom]; }
  get(id) { const c = this.all().find((x) => x.id === id); if (!c) throw Object.assign(new Error(`unknown connector ${id}`), { status: 404 }); return c; }
  #l(id) { if (!this.live.has(id)) this.live.set(id, { state: "disconnected" }); return this.live.get(id); }

  list() {
    return { sources: this.sources, redirect: this.redirect, connectors: this.all().map((c) => {
      const l = this.live.get(c.id) ?? { state: "disconnected" };
      const auth = c.transport === "builtin" ? (c.id === "kite-rest" ? "config.env key + access token" : "none") : c.transport === "stdio" ? "local process" : c.headers ? (c.fromEnv ? "bearer token (config.env)" : "bearer token") : "OAuth (if required)";
      return { id: c.id, name: c.name, transport: c.transport, builtin: !!c.builtin, adapter: c.adapter ?? (c.builtin ? "builtin" : "generic"), roles: rolesOf(c), note: c.note ?? "",
        endpoint: c.url ?? (c.command ? [c.command, ...(c.args ?? [])].join(" ") : ""), auth, importedFrom: c.envFrom?.label ?? (c.fromEnv ? `config.env (MCP_${c.envId}_*)` : null), fromEnv: !!c.fromEnv,
        envKeys: c.envFrom ? Object.keys(this.#importedEnv(c)) : [], signedIn: c.transport === "http" && !c.headers ? new FileOAuthProvider(c.id, this.redirect).hasTokens() : null,
        state: c.transport === "builtin" ? "ready" : l.state, error: l.error ?? null, authUrl: l.state === "needs_auth" ? l.authUrl : null,
        tools: l.tools?.length ?? null, server: l.server ?? null };
    }) };
  }

  add(body) { // saved to config.env as MCP_<ID>_*; edit that file directly any time
    const name = String(body.name ?? "").trim().slice(0, 60), transport = body.transport === "stdio" ? "stdio" : "http";
    if (!name) throw Object.assign(new Error("name is required"), { status: 400 });
    const taken = new Set(Object.keys(loadEnv()).map((k) => k.match(/^MCP_([A-Z0-9]+)_/)?.[1]).filter(Boolean));
    let id = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || "MCP", n = 2; const base = id; while (taken.has(id)) id = base.slice(0, 9) + n++;
    const u = { [`MCP_${id}_NAME`]: name };
    if (body.adapter === "kite") u[`MCP_${id}_KITE`] = "true";
    if (transport === "http") {
      let url; try { url = new URL(String(body.url)); } catch { throw Object.assign(new Error("enter a valid http(s) URL"), { status: 400 }); }
      if (!/^https?:$/.test(url.protocol)) throw Object.assign(new Error("URL must be http or https"), { status: 400 });
      if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw Object.assign(new Error("plain http is only allowed for localhost; use https"), { status: 400 });
      u[`MCP_${id}_URL`] = url.toString(); if (body.token) u[`MCP_${id}_TOKEN`] = String(body.token).trim();
    } else {
      if (!splitCmd(body.command).length) throw Object.assign(new Error("command is required"), { status: 400 });
      u[`MCP_${id}_COMMAND`] = String(body.command).trim();
    }
    setEnv(u); return { id: "env-" + id.toLowerCase() };
  }

  remove(id) { const c = this.get(id); if (c.builtin) throw Object.assign(new Error("built-in connectors can't be removed"), { status: 400 });
    this.disconnect(id); if (c.fromEnv) setEnv(Object.fromEntries(["NAME", "URL", "TOKEN", "COMMAND", "KITE"].map((x) => [`MCP_${c.envId}_${x}`, null]))); this.custom = this.custom.filter((x) => x.id !== id); fs.rmSync(path.join(AUTH, `${id}.json`), { force: true });
    for (const r of ["prices", "account"]) if (this.sources[r] === id) this.sources[r] = r === "prices" ? "yahoo" : "kite-rest";
    this.#save(); return { ok: true }; }

  setSources({ prices, account }) {
    const ok = (id, role) => id === "none" && role === "account" || rolesOf(this.get(id)).includes(role);
    if (prices && !ok(prices, "prices")) throw Object.assign(new Error("that connector can't supply prices"), { status: 400 });
    if (account && !ok(account, "account")) throw Object.assign(new Error("that connector can't supply account data"), { status: 400 });
    Object.assign(this.sources, prices ? { prices } : {}, account ? { account } : {}); this.#save(); return this.sources;
  }

  // Claude Desktop / Claude Code mcpServers -> connectors. Env values stay in the original file and are read at connect time.
  importClaude() {
    const added = [], skipped = [];
    for (const [label, file] of CLAUDE_CONFIGS) {
      const servers = readJson(file, {})?.mcpServers ?? {};
      for (const [key, s] of Object.entries(servers)) {
        const remote = s.command && /(^|\/)npx$/.test(s.command) && (s.args ?? []).find((a) => /^https?:\/\//.test(a)) && (s.args ?? []).some((a) => /mcp-remote/.test(a));
        const url = s.url ?? (remote ? s.args.find((a) => /^https?:\/\//.test(a)) : null);
        if (url && this.all().some((c) => c.url === url)) { skipped.push(`${key} (${label}): same server as an existing connector`); continue; }
        if (!url && !s.command) { skipped.push(`${key} (${label}): unsupported entry`); continue; }
        if (this.custom.some((c) => c.envFrom?.file === file && c.envFrom?.key === key)) { skipped.push(`${key} (${label}): already imported`); continue; }
        const c = { id: "mcp-" + crypto.randomBytes(4).toString("hex"), name: `${key} (from ${label})`, adapter: /kite/i.test(url ?? "") || /kite/i.test(key) ? "kite" : "generic" };
        if (url) Object.assign(c, { transport: "http", url });
        else Object.assign(c, { transport: "stdio", command: s.command, args: s.args ?? [], envFrom: { file, key, label } });
        this.custom.push(c); added.push(c.name);
      }
    }
    this.#save(); return { added, skipped, searched: CLAUDE_CONFIGS.map(([l, f]) => `${l}: ${fs.existsSync(f) ? "found" : "not found"}`) };
  }
  #importedEnv(c) { return c.envFrom ? readJson(c.envFrom.file, {})?.mcpServers?.[c.envFrom.key]?.env ?? {} : {}; }

  async connect(id) {
    const c = this.get(id), l = this.#l(id);
    if (c.transport === "builtin") return { state: "ready" };
    if (l.state === "connected") return { state: "connected" };
    await this.disconnect(id);
    Object.assign(l, { state: "connecting", error: null, authUrl: null });
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new Client({ name: "algotradebot", version: "0.3.0" });
    let timer; const guard = (p) => Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out after 25s: the server did not answer the MCP handshake")), 25000); })]);
    try {
      if (c.transport === "stdio") {
        const { StdioClientTransport, getDefaultEnvironment } = await import("@modelcontextprotocol/sdk/client/stdio.js");
        const t = new StdioClientTransport({ command: c.command, args: c.args ?? [], env: { ...getDefaultEnvironment(), ...this.#importedEnv(c) }, stderr: "pipe" });
        l.stderr = ""; t.stderr?.on("data", (d) => { l.stderr = (l.stderr + d).slice(-2000); });
        await guard(client.connect(t));
      } else {
        const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
        const provider = c.headers ? undefined : new FileOAuthProvider(id, this.redirect);
        l.provider = provider;
        try { await guard(client.connect(new StreamableHTTPClientTransport(new URL(c.url), { authProvider: provider, requestInit: c.headers ? { headers: c.headers } : undefined }))); }
        catch (e) {
          if (provider?.authUrl) { Object.assign(l, { state: "needs_auth", authUrl: provider.authUrl }); return { state: "needs_auth", authUrl: provider.authUrl }; }
          if (/401|unauthori[sz]ed|timed out/i.test(e.message)) throw e;
          const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js"); // older servers
          await client.connect(new SSEClientTransport(new URL(c.url), { authProvider: provider, requestInit: c.headers ? { headers: c.headers } : undefined }));
        }
      }
      const tools = (await guard(client.listTools())).tools; clearTimeout(timer);
      Object.assign(l, { client, state: "connected", tools, server: client.getServerVersion()?.name ?? null, kite: null });
      client.onclose = () => { if (this.live.get(id)?.client === client) Object.assign(l, { state: "disconnected", client: null, kite: null }); };
      return { state: "connected", tools: tools.length };
    } catch (e) {
      const msg = (e.message || String(e)) + (l.stderr ? ` | ${l.stderr.trim().split("\n").slice(-2).join(" ")}` : "");
      clearTimeout(timer); Object.assign(l, { state: "error", error: msg.slice(0, 400) }); try { await client.close(); } catch {} return { state: "error", error: l.error };
    }
  }

  async finishAuth(state, code) {
    const id = [...this.live.entries()].find(([, l]) => l.state === "needs_auth" && l.provider?.savedState() === state)?.[0];
    if (!id) throw new Error("This login link is stale. Start the connection again from Data Sources.");
    const c = this.get(id), l = this.#l(id);
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    await new StreamableHTTPClientTransport(new URL(c.url), { authProvider: l.provider }).finishAuth(code);
    l.state = "disconnected"; return { id, name: c.name, ...(await this.connect(id)) };
  }

  async disconnect(id) { const l = this.live.get(id); if (l?.client) { const cl = l.client; l.client = null; try { await cl.close(); } catch {} } if (l) Object.assign(l, { state: "disconnected", kite: null }); return { ok: true }; }
  signOut(id) { this.disconnect(id); fs.rmSync(path.join(AUTH, `${id}.json`), { force: true }); return { ok: true }; }

  async tools(id) { const l = this.#l(id); if (l.state !== "connected") throw Object.assign(new Error("connect first"), { status: 409 });
    return l.tools.map((t) => ({ name: t.name, description: t.description ?? "", args: t.inputSchema?.properties ?? {}, required: t.inputSchema?.required ?? [], blocked: BLOCKED_TOOL.test(t.name, { mode: t.inputSchema?.properties?.mode?.enum?.[0] }) && !t.inputSchema?.properties?.mode?.enum?.some((m) => isReadOnlyCall(t.name, { mode: m })),
      modes: (t.inputSchema?.properties?.mode?.enum ?? []).map((m) => ({ mode: m, allowed: isReadOnlyCall(t.name, { mode: m }) })) })); }

  async call(id, tool, args = {}) {
    if (BLOCKED_TOOL.test(tool, args)) throw Object.assign(new Error(`"${tool}"${args?.mode ? ` (mode ${args.mode})` : ""} can change orders or money, so the dashboard won't call it`), { status: 403 });
    const l = this.#l(id); if (l.state !== "connected") throw Object.assign(new Error("connect first"), { status: 409 });
    const res = await l.client.callTool({ name: tool, arguments: args });
    return { isError: !!res.isError, result: payload({ ...res, isError: false }) };
  }

  async #kite(id) {
    const l = this.#l(id);
    if (l.state !== "connected") { const r = await this.connect(id); if (r.state !== "connected") throw new Error(`${this.get(id).name} is not connected (${r.state === "needs_auth" ? "log in on the Data Sources page" : r.error}).`); }
    return (l.kite ??= new KiteMCPProvider({ client: l.client, name: `${this.get(id).name} (MCP)` }));
  }
  // Day trading needs years of 5-minute bars: use Kite MCP when it can log in, else the chosen price source. Never changes saved sources.
  async intradayProvider(yahoo) {
    try { const c = this.get("kite-mcp"); if (c && (this.#l("kite-mcp").state === "connected" || this.sources.prices === "kite-mcp" || this.sources.account === "kite-mcp")) return await this.#kite("kite-mcp"); } catch { /* fall back */ }
    return this.priceProvider(yahoo);
  }
  async priceProvider(yahoo) { const id = this.sources.prices; return id === "yahoo" ? yahoo : this.#kite(id); }

  async account() {
    const id = this.sources.account;
    if (id === "none") return { connected: false, reason: "No account source selected" };
    if (id === "kite-rest") return { ...(await kiteSnapshot()), source: "Kite REST" };
    try {
      const k = await this.#kite(id), num = (x) => Number(x ?? 0);
      const [prof, hold, marg] = [await k.call(...await k.account("profile")), await k.call(...await k.account("holdings")), await k.call(...await k.account("margins")).catch(() => ({}))];
      let orders = []; try { const o = await k.call(...await k.account("orders")); orders = (Array.isArray(o) ? o : o?.data ?? o?.orders ?? []).map((x) => ({ time: x.order_timestamp, symbol: x.tradingsymbol, side: x.transaction_type, qty: x.quantity, status: x.status, price: x.average_price || x.price })).slice(-20).reverse(); } catch {}
      const rows = (Array.isArray(hold) ? hold : hold?.holdings ?? hold?.data ?? []).filter((h) => h?.tradingsymbol).map((h) => ({ symbol: h.tradingsymbol, qty: num(h.quantity) + num(h.t1_quantity), avg: num(h.average_price), last: num(h.last_price), pnl: num(h.pnl) }));
      const eq = marg?.equity ?? marg?.data?.equity ?? {};
      if (typeof prof === "string" && /login|session|auth/i.test(prof)) throw new Error(prof.slice(0, 200));
      return { connected: true, source: this.get(id).name, user: prof?.user_shortname ?? prof?.user_name ?? "Kite user", cash: num(eq.available?.live_balance ?? eq.net), holdings: rows, orders,
        invested: rows.reduce((a, h) => a + h.avg * h.qty, 0), value: rows.reduce((a, h) => a + h.last * h.qty, 0), pnl: rows.reduce((a, h) => a + h.pnl, 0) };
    } catch (e) { return { connected: false, source: this.get(id).name, reason: e.message }; }
  }

  // Quick capability check: which dashboard roles actually work with this connector right now.
  async test(id, yahoo) {
    const c = this.get(id), out = [], step = async (label, fn) => { const t = Date.now(); try { out.push({ label, ok: true, detail: String(await fn()).slice(0, 200), ms: Date.now() - t }); } catch (e) { out.push({ label, ok: false, detail: String(e.message).slice(0, 240), ms: Date.now() - t }); } };
    if (id === "yahoo") { await step("Quote NIFTY 50", async () => `₹${(await yahoo.ltp(["NIFTY 50"]))["NIFTY 50"]}`); await step("Daily history TITAN", async () => `${(await yahoo.history("TITAN", 400)).length} bars`); return { checks: out }; }
    if (id === "kite-rest") { await step("Profile, holdings, funds", async () => { const s = await kiteSnapshot(); if (!s.connected) throw new Error(s.reason); return `${s.user}: ${s.holdings.length} holdings, cash ₹${s.cash}`; }); return { checks: out }; }
    await step("Connect", async () => { const r = await this.connect(id); if (r.state === "needs_auth") throw new Error("needs login: use Log in"); if (r.state !== "connected") throw new Error(r.error); return `${this.#l(id).tools.length} tools`; });
    if (out[0].ok && c.adapter === "kite") {
      const k = await this.#kite(id);
      await step("Profile", async () => { const p = await k.call(...await k.account("profile")); return p?.user_name ?? JSON.stringify(p).slice(0, 120); });
      await step("Quote NSE:TITAN", async () => { const q = await k.ltp(["TITAN"]); if (!q.TITAN) throw new Error("no price returned"); return `₹${q.TITAN}`; });
      await step("Daily history TITAN (30d)", async () => { const tok = await k.resolve("TITAN"), to = new Date(), from = new Date(to - 30 * 864e5), modern = await k.modern();
        const bars = parseCandles(await k.call(modern ? "market" : k.tools.historical, { ...(modern ? { mode: "historical" } : {}), instrument_token: tok, from_date: from.toISOString().slice(0, 10) + " 00:00:00", to_date: to.toISOString().slice(0, 10) + " 23:59:59", interval: "day" }));
        if (!bars.length) throw new Error("no candles"); return `${bars.length} bars`; });
    }
    return { checks: out };
  }

  async kiteLogin(id) { // session status for the hosted server (login itself happens through the OAuth link)
    const k = await this.#kite(id);
    if (await k.modern()) { const o = await k.call("session", { mode: "status" }); return { url: null, message: `Session ${o.status ?? "unknown"}. Kite login expires ${o.kite_session_expires_at ?? "?"}; MCP session expires ${o.expires_at ?? "?"}.` }; }
    const out = await k.call(k.tools.login), text = typeof out === "string" ? out : JSON.stringify(out);
    return { url: text.match(/https:\/\/[^\s"')]+/)?.[0] ?? null, message: text.slice(0, 400) };
  }

}

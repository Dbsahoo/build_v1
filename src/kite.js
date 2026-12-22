// Read-only Kite Connect REST snapshot (profile, holdings, funds) using the token in config.env.
// Kite's MCP endpoint needs OAuth; the REST API accepts the access token directly. No orders are placed here.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// All keys and settings live in node/config.env (KEY=VALUE lines).
export const ENV_FILE = path.join(HERE, "..", "config.env");

function parseEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#")) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

export const loadEnv = (file = ENV_FILE) => parseEnv(file);

export async function kiteSnapshot(file = ENV_FILE) {
  const e = loadEnv(file);
  if (!e.KITE_API_KEY || !e.KITE_ACCESS_TOKEN) return { connected: false, reason: "No Kite credentials in config.env" };
  const headers = { "X-Kite-Version": "3", Authorization: `token ${e.KITE_API_KEY}:${e.KITE_ACCESS_TOKEN}` };
  const get = async (p) => {
    const r = await fetch("https://api.kite.trade" + p, { headers, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (j.status !== "success") throw new Error(j.error_type === "TokenException"
      ? "Kite access token expired (tokens reset daily) - log in again to refresh it" : j.message ?? `HTTP ${r.status}`);
    return j.data;
  };
  try {
    const [profile, holdings, margins] = await Promise.all([get("/user/profile"), get("/portfolio/holdings"), get("/user/margins")]);
    const rows = holdings.map((h) => ({ symbol: h.tradingsymbol, qty: h.quantity + (h.t1_quantity ?? 0), avg: h.average_price,
      last: h.last_price, pnl: h.pnl }));
    let orders = []; try { orders = (await get("/orders")).map((o) => ({ time: o.order_timestamp, symbol: o.tradingsymbol, side: o.transaction_type,
      qty: o.quantity, status: o.status, price: o.average_price || o.price })).slice(-20).reverse(); } catch { /* optional */ }
    const eq = margins.equity ?? {};
    return { connected: true, user: profile.user_shortname ?? profile.user_name, cash: eq.available?.live_balance ?? eq.net ?? 0,
      holdings: rows, orders, invested: rows.reduce((a, h) => a + h.avg * h.qty, 0), value: rows.reduce((a, h) => a + h.last * h.qty, 0),
      pnl: rows.reduce((a, h) => a + h.pnl, 0) };
  } catch (err) { return { connected: false, reason: err.message }; }
}

// Seed universe (~90 large NSE names) - NOT the official Nifty 200 list.
// Import the real list:  node src/cli.js universe --import-csv ind_nifty200list.csv
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CSV = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "universe.csv");
const SEED = {
  Banking: "HDFCBANK ICICIBANK SBIN AXISBANK KOTAKBANK INDUSINDBK BANKBARODA PNB FEDERALBNK IDFCFIRSTB AUBANK CANBK",
  Financials: "BAJFINANCE BAJAJFINSV SHRIRAMFIN CHOLAFIN HDFCLIFE SBILIFE ICICIGI PFC RECLTD JIOFIN MUTHOOTFIN",
  IT: "TCS INFY HCLTECH WIPRO TECHM LTIM PERSISTENT COFORGE MPHASIS",
  Auto: "MARUTI M&M TATAMOTORS BAJAJ-AUTO EICHERMOT HEROMOTOCO TVSMOTOR ASHOKLEY",
  FMCG: "HINDUNILVR ITC NESTLEIND BRITANNIA DABUR GODREJCP TATACONSUM VBL",
  Pharma: "SUNPHARMA CIPLA DRREDDY DIVISLAB LUPIN AUROPHARMA TORNTPHARM ZYDUSLIFE",
  Energy: "RELIANCE ONGC NTPC POWERGRID COALINDIA BPCL IOC TATAPOWER ADANIGREEN GAIL",
  Metals: "TATASTEEL JSWSTEEL HINDALCO VEDL JINDALSTEL SAIL NMDC",
  "Infra/Capital Goods": "LT SIEMENS ABB HAL BEL BHEL ADANIPORTS CUMMINSIND",
  Consumer: "TITAN ASIANPAINT TRENT DMART HAVELLS PIDILITIND",
  "Realty/Cement": "DLF GODREJPROP ULTRACEMCO GRASIM AMBUJACEM SHREECEM",
};

export function loadUniverse() {
  if (fs.existsSync(CSV)) {
    const [, ...rows] = fs.readFileSync(CSV, "utf8").trim().split(/\r?\n/);
    return Object.fromEntries(rows.map((r) => r.split(",")).map(([s, sec]) => [s, sec]));
  }
  const u = {};
  for (const [sec, names] of Object.entries(SEED)) for (const s of names.split(" ")) u[s] = sec;
  return u;
}

const splitCsv = (line) => {
  const out = []; let cur = "", q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  return [...out, cur];
};

// NSE ind_nifty200list.csv: Company Name,Industry,Symbol,Series,ISIN Code
export function importNiftyCsv(file) {
  const lines = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const head = splitCsv(lines[0]).map((h) => h.trim());
  const iSym = head.indexOf("Symbol"), iInd = head.indexOf("Industry");
  const out = ["symbol,sector", ...lines.slice(1).map((l) => {
    const c = splitCsv(l);
    return `${c[iSym].trim()},${c[iInd].trim().replace(/,/g, " ")}`;
  })];
  fs.writeFileSync(CSV, out.join("\n"));
  return out.length - 1;
}

// SQLite storage (the built-in node:sqlite module, Node 22.13+): one file, <data dir>/algotradebot.db.
//   bar_sets + daily_bars + intraday_bars  price caches (Kite and Yahoo), one set per symbol and source
//   paper_meta + paper_trades + paper_log  the paper-trading books (lossless: every trade keeps its full JSON in `data`)
//   instrument_tokens, settings, results   Kite instrument ids, dashboard settings, latest scan / intraday / backtest output
// Secrets stay out of the database: config.env, connectors.json (broker links) and mcp_auth/ remain private files.
// First open of the default database imports the old JSON files (they are read, checked against what was stored, and never
// deleted or changed), so nothing already saved is lost.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { APP_DIR, DATA_DIR } from "./paths.js";

export const DB_FILE = path.join(DATA_DIR, "algotradebot.db");

// node:sqlite prints an "experimental" warning on load; hide only that one.
function loadSqlite() {
  const emit = process.emitWarning;
  process.emitWarning = function (w, ...a) { if (/SQLite/i.test(typeof w === "string" ? w : (w?.message ?? ""))) return; return emit.call(this, w, ...a); };
  try { return createRequire(import.meta.url)("node:sqlite"); }
  catch { throw new Error(`This app keeps its data in SQLite and needs Node 22.13 or newer (this is ${process.version}).`); }
  finally { process.emitWarning = emit; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bar_sets (id INTEGER PRIMARY KEY, source TEXT NOT NULL, key TEXT NOT NULL, fetched_at INTEGER NOT NULL, n INTEGER NOT NULL, UNIQUE (source, key));
CREATE TABLE IF NOT EXISTS daily_bars (set_id INTEGER NOT NULL, seq INTEGER NOT NULL, date TEXT, open REAL, high REAL, low REAL, close REAL, volume REAL, PRIMARY KEY (set_id, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS intraday_bars (set_id INTEGER NOT NULL, seq INTEGER NOT NULL, ts INTEGER, date TEXT, min INTEGER, open REAL, high REAL, low REAL, close REAL, volume REAL, PRIMARY KEY (set_id, seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS intraday_by_ts ON intraday_bars (ts);
CREATE TABLE IF NOT EXISTS paper_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS paper_trades (book TEXT NOT NULL, list TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT, symbol TEXT, side TEXT, strategy TEXT, trade_date TEXT, net REAL, data TEXT NOT NULL, PRIMARY KEY (book, list, seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS paper_trades_by_symbol ON paper_trades (symbol);
CREATE TABLE IF NOT EXISTS paper_log (seq INTEGER PRIMARY KEY, t TEXT, kind TEXT, msg TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS instrument_tokens (symbol TEXT PRIMARY KEY, token INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, name TEXT NOT NULL, saved_at INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS results_by_name ON results (name, saved_at DESC);
`;

export function openDb(file) {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec("PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  d.exec(SCHEMA);
  return d;
}

let main = null;
// The default database. Opening it the first time imports any legacy JSON files next to it.
export function db() {
  if (!main) { const d = openDb(DB_FILE); importLegacy(d, { dataDir: DATA_DIR, appDir: APP_DIR }); main = d; }
  return main;
}
export function closeDb() { if (main) { main.close(); main = null; } }

// Run fn atomically. Nested calls become savepoints.
const depth = new WeakMap();
export function tx(d, fn) {
  const n = depth.get(d) ?? 0; depth.set(d, n + 1);
  try { return txRun(d, fn, n > 0); } finally { depth.set(d, n); }
}
function txRun(d, fn, nested) {
  if (nested) {
    const sp = "sp_" + Math.random().toString(36).slice(2);
    d.exec(`SAVEPOINT ${sp}`);
    try { const r = fn(); d.exec(`RELEASE ${sp}`); return r; } catch (e) { d.exec(`ROLLBACK TO ${sp}`); d.exec(`RELEASE ${sp}`); throw e; }
  }
  d.exec("BEGIN IMMEDIATE");
  try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { try { d.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
}

const getMeta = (d, table, key) => { const r = d.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key); return r ? JSON.parse(r.value) : null; };
const setMeta = (d, table, key, v) => d.prepare(`INSERT INTO ${table} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(v));

// ------------------------------------------------------------------ price bars
export const BAR_SOURCES = {
  kite_daily: "daily", yahoo_daily: "daily", kite_intraday: "intraday", yahoo_intraday: "intraday",
};
const DAILY = ["date", "open", "high", "low", "close", "volume"], INTRADAY = ["ts", "date", "min", "open", "high", "low", "close", "volume"];
const kindOf = (source) => { const k = BAR_SOURCES[source]; if (!k) throw new Error(`unknown bar source ${source}`); return k; };

// -> { fetchedAt (ms), bars } or null when this symbol has never been stored.
export function getBars(source, key, d = db()) {
  const kind = kindOf(source), s = d.prepare("SELECT id, fetched_at FROM bar_sets WHERE source = ? AND key = ?").get(source, key);
  if (!s) return null;
  const cols = kind === "daily" ? DAILY : INTRADAY;
  const rows = d.prepare(`SELECT ${cols.join(", ")} FROM ${kind}_bars WHERE set_id = ? ORDER BY seq`).all(s.id);
  return { fetchedAt: s.fetched_at, bars: rows.map((r) => ({ ...r })) };
}

// Replace the whole set (what writing the cache file used to do).
export function putBars(source, key, bars, fetchedAt = Date.now(), d = db()) {
  const kind = kindOf(source), cols = kind === "daily" ? DAILY : INTRADAY;
  tx(d, () => {
    const old = d.prepare("SELECT id FROM bar_sets WHERE source = ? AND key = ?").get(source, key);
    if (old) { d.prepare(`DELETE FROM ${kind}_bars WHERE set_id = ?`).run(old.id); d.prepare("DELETE FROM bar_sets WHERE id = ?").run(old.id); }
    const id = Number(d.prepare("INSERT INTO bar_sets (source, key, fetched_at, n) VALUES (?, ?, ?, ?)").run(source, key, Math.round(fetchedAt), bars.length).lastInsertRowid);
    const ins = d.prepare(`INSERT INTO ${kind}_bars (set_id, seq, ${cols.join(", ")}) VALUES (${["?", "?", ...cols.map(() => "?")].join(", ")})`);
    bars.forEach((b, i) => ins.run(id, i, ...cols.map((c) => b[c] ?? null)));
  });
}

// ------------------------------------------------------------------ instrument tokens and settings
export const loadTokens = (d = db()) => Object.fromEntries(d.prepare("SELECT symbol, token FROM instrument_tokens").all().map((r) => [r.symbol, r.token]));
export const saveToken = (symbol, token, d = db()) => { d.prepare("INSERT INTO instrument_tokens (symbol, token) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET token = excluded.token").run(symbol, token); };

export const getSettings = (d = db()) => Object.fromEntries(d.prepare("SELECT key, value FROM settings").all().map((r) => [r.key, JSON.parse(r.value)]));
export function putSettings(obj, d = db()) { tx(d, () => { for (const [k, v] of Object.entries(obj)) setMeta(d, "settings", k, v); }); }

// ------------------------------------------------------------------ results (latest scan, intraday analysis, backtest)
export const RESULT_FILES = { report: "report.json", intraday: "intraday.json", backtest: "backtest.json" };
export function getResult(name, d = db()) {
  const r = d.prepare("SELECT body FROM results WHERE name = ? ORDER BY saved_at DESC, id DESC LIMIT 1").get(name);
  if (r) return JSON.parse(r.body);
  const f = RESULT_FILES[name] && path.join(APP_DIR, RESULT_FILES[name]); // an old file the import has not seen yet
  try { return f ? JSON.parse(fs.readFileSync(f, "utf8")) : null; } catch { return null; }
}
export function saveResult(name, obj, { keep = 10, at = Date.now() } = {}, d = db()) {
  tx(d, () => {
    d.prepare("INSERT INTO results (name, saved_at, body) VALUES (?, ?, ?)").run(name, Math.round(at), JSON.stringify(obj));
    d.prepare("DELETE FROM results WHERE name = ? AND id NOT IN (SELECT id FROM results WHERE name = ? ORDER BY saved_at DESC, id DESC LIMIT ?)").run(name, name, keep);
  });
}

// ------------------------------------------------------------------ paper-trading state
// The state is a plain object (see paper.js newState). Lists of trades become rows; everything else is kept as JSON.
const BOOKS = ["intraday", "swing"];
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const col = (t, k, type) => (t && typeof t === "object" && typeof t[k] === type ? t[k] : null);

export function savePaper(st, d = db()) {
  tx(d, () => {
    d.exec("DELETE FROM paper_trades; DELETE FROM paper_log; DELETE FROM paper_meta");
    const shape = { keys: Object.keys(st), books: {}, logRows: Array.isArray(st.log) };
    const insT = d.prepare("INSERT INTO paper_trades (book, list, seq, id, symbol, side, strategy, trade_date, net, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const k of shape.keys) {
      const v = st[k];
      if (k === "log" && Array.isArray(v)) {
        const ins = d.prepare("INSERT INTO paper_log (seq, t, kind, msg, data) VALUES (?, ?, ?, ?, ?)");
        v.forEach((e, i) => ins.run(i, col(e, "t", "string"), col(e, "kind", "string"), col(e, "msg", "string"), JSON.stringify(e)));
      } else if (BOOKS.includes(k) && isObj(v)) {
        shape.books[k] = Object.keys(v).map((kk) => [kk, Array.isArray(v[kk]) ? "list" : "value"]);
        for (const [kk, kind] of shape.books[k]) {
          if (kind === "value") { setMeta(d, "paper_meta", `${k}.${kk}`, v[kk] ?? null); continue; }
          v[kk].forEach((t, i) => insT.run(k, kk, i, col(t, "id", "string"), col(t, "symbol", "string"), col(t, "side", "string"), col(t, "strategy", "string") ?? col(t, "setup", "string"),
            col(t, "date", "string") ?? col(t, "fillDate", "string") ?? col(t, "placedDate", "string"), col(t, "net", "number"), JSON.stringify(t)));
        }
      } else setMeta(d, "paper_meta", `top.${k}`, v ?? null);
    }
    setMeta(d, "paper_meta", "shape", shape);
  });
}

export function loadPaper(d = db()) {
  const shape = getMeta(d, "paper_meta", "shape");
  if (!shape) return null;
  const st = {};
  for (const k of shape.keys) {
    if (k === "log" && shape.logRows) st.log = d.prepare("SELECT data FROM paper_log ORDER BY seq").all().map((r) => JSON.parse(r.data));
    else if (shape.books[k]) {
      const b = {};
      for (const [kk, kind] of shape.books[k]) b[kk] = kind === "value" ? getMeta(d, "paper_meta", `${k}.${kk}`) : d.prepare("SELECT data FROM paper_trades WHERE book = ? AND list = ? ORDER BY seq").all(k, kk).map((r) => JSON.parse(r.data));
      st[k] = b;
    } else st[k] = getMeta(d, "paper_meta", `top.${k}`);
  }
  return st;
}

// ------------------------------------------------------------------ one-time import of the old JSON files
const LEGACY_BARS = [["kite_daily", "candles"], ["yahoo_daily", path.join("yahoo", "candles")], ["kite_intraday", "kite_intraday"], ["yahoo_intraday", path.join("yahoo", "intraday")]];
const readJsonFile = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

// Safe to run any number of times: a symbol, result or paper book already in the database is never overwritten.
// Every imported item is read back and compared with its source before it counts.
export function importLegacy(d, { dataDir, appDir }) {
  if (getMeta(d, "meta", "legacy_import")) return null;
  const out = { sets: 0, bars: 0, tokens: 0, settings: 0, results: 0, paper: false, skipped: [] };
  const skip = (f, why) => out.skipped.push({ file: f, why });

  for (const [source, sub] of LEGACY_BARS) {
    const dir = path.join(dataDir, sub), kind = kindOf(source);
    let names = []; try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { continue; }
    for (const name of names) {
      const f = path.join(dir, name), key = name.slice(0, -5);
      if (d.prepare("SELECT 1 FROM bar_sets WHERE source = ? AND key = ?").get(source, key)) continue;
      try {
        const bars = readJsonFile(f), mtime = fs.statSync(f).mtimeMs;
        if (!Array.isArray(bars)) throw new Error("not a list of bars");
        const cols = kind === "daily" ? DAILY : INTRADAY;
        if (!bars.every((b) => isObj(b) && Object.keys(b).every((c) => cols.includes(c)))) throw new Error("unexpected bar fields");
        tx(d, () => {
          putBars(source, key, bars, mtime, d);
          if (!isDeepStrictEqual(getBars(source, key, d).bars, bars)) throw new Error("stored bars differ from the file");
        });
        out.sets++; out.bars += bars.length;
      } catch (e) { skip(f, e.message); }
    }
  }

  const tokFile = path.join(dataDir, "tokens.json");
  if (fs.existsSync(tokFile)) {
    try {
      const t = readJsonFile(tokFile), ins = d.prepare("INSERT OR IGNORE INTO instrument_tokens (symbol, token) VALUES (?, ?)");
      tx(d, () => { for (const [s, v] of Object.entries(t)) { if (!Number.isFinite(v)) throw new Error(`token for ${s} is not a number`); ins.run(s, v); } });
      out.tokens = Object.keys(t).length;
    } catch (e) { skip(tokFile, e.message); }
  }

  const setFile = path.join(dataDir, "settings.json");
  if (fs.existsSync(setFile)) {
    try { const s = readJsonFile(setFile); tx(d, () => { for (const [k, v] of Object.entries(s)) if (!d.prepare("SELECT 1 FROM settings WHERE key = ?").get(k)) setMeta(d, "settings", k, v); }); out.settings = Object.keys(s).length; }
    catch (e) { skip(setFile, e.message); }
  }

  for (const [name, fname] of Object.entries(RESULT_FILES)) {
    const f = path.join(appDir, fname);
    if (!fs.existsSync(f) || d.prepare("SELECT 1 FROM results WHERE name = ?").get(name)) continue;
    try {
      const body = readJsonFile(f); saveResult(name, body, { at: fs.statSync(f).mtimeMs }, d);
      if (!isDeepStrictEqual(getResult(name, d), body)) throw new Error("stored result differs from the file");
      out.results++;
    } catch (e) { skip(f, e.message); }
  }

  const paperFile = path.join(dataDir, "paper.json");
  if (fs.existsSync(paperFile) && !getMeta(d, "paper_meta", "shape")) {
    // Paper history is the one thing that cannot be re-fetched, so a mismatch stops everything instead of carrying on.
    const st = readJsonFile(paperFile);
    tx(d, () => { savePaper(st, d); if (!isDeepStrictEqual(loadPaper(d), st)) throw new Error(`Paper trading data from ${paperFile} did not copy exactly. Nothing was changed; the file is intact.`); });
    out.paper = true;
  }

  if (!out.skipped.length) setMeta(d, "meta", "legacy_import", { at: new Date().toISOString(), ...out });
  return out;
}

// Row counts for `cli.js db`.
export function dbStatus(d = db()) {
  const n = (sql, ...a) => d.prepare(sql).get(...a).n;
  return {
    file: d === main ? DB_FILE : "(other)",
    barSets: Object.fromEntries(Object.keys(BAR_SOURCES).map((s) => [s, { symbols: n("SELECT COUNT(*) n FROM bar_sets WHERE source = ?", s), bars: n("SELECT COALESCE(SUM(n), 0) n FROM bar_sets WHERE source = ?", s) }])),
    paper: { intradayClosed: n("SELECT COUNT(*) n FROM paper_trades WHERE book = 'intraday' AND list = 'closed'"), swingClosed: n("SELECT COUNT(*) n FROM paper_trades WHERE book = 'swing' AND list = 'closed'"), log: n("SELECT COUNT(*) n FROM paper_log") },
    instrumentTokens: n("SELECT COUNT(*) n FROM instrument_tokens"), settings: n("SELECT COUNT(*) n FROM settings"), results: n("SELECT COUNT(*) n FROM results"),
    imported: getMeta(d, "meta", "legacy_import"),
  };
}

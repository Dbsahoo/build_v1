// Single static login for the dashboard. Credentials come from DASH_USER / DASH_PASS (env or config.env);
// the built-in default is admin / admin1234$ and should be overridden on any public host.
// Sessions are random tokens kept in memory (they end on restart); cookies are HttpOnly and SameSite=Strict.
import crypto from "node:crypto";
import { loadEnv } from "./kite.js";

export const COOKIE = "bsa_session";
const SESSION_MS = 12 * 3600e3, LOCK_MS = 15 * 60e3, MAX_FAILS = 5;
const sessions = new Map(), fails = new Map();

export function authConfig() {
  const e = { ...loadEnv(), ...process.env };
  return {
    user: e.DASH_USER || "admin",
    pass: e.DASH_PASS || "admin1234$",
    // Host names the dashboard answers to (DNS-rebinding guard). Add your public domain via ALLOWED_HOSTS=a.example.com,b.example.com
    allowedHosts: ["127.0.0.1", "localhost", "[::1]", ...(e.ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)],
    cookieSecure: e.COOKIE_SECURE === "1",   // set to 1 when served over https
  };
}

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
export function credentialsOk(user, pass, cfg) {
  const u = crypto.timingSafeEqual(digest(user), digest(cfg.user)), p = crypto.timingSafeEqual(digest(pass), digest(cfg.pass));
  return u && p;
}

const cookies = (req) => Object.fromEntries((req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).filter((p) => p.length >= 2).map(([k, ...v]) => [k, v.join("=")]));
export function sessionOk(req) {
  const t = cookies(req)[COOKIE], exp = t ? sessions.get(t) : undefined;
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}
export function startSession(cfg) {
  const t = crypto.randomBytes(32).toString("base64url");
  sessions.set(t, Date.now() + SESSION_MS);
  return `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${cfg.cookieSecure ? "; Secure" : ""}`;
}
export function endSession(req, cfg) {
  const t = cookies(req)[COOKIE]; if (t) sessions.delete(t);
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${cfg.cookieSecure ? "; Secure" : ""}`;
}

// Too many wrong passwords from one address locks that address out for 15 minutes.
export function lockedFor(ip) { const f = fails.get(ip); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0; }
export function recordFail(ip) {
  const f = fails.get(ip) ?? { n: 0, until: 0 }; f.n++;
  if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.n = 0; }
  fails.set(ip, f);
}
export const clearFails = (ip) => fails.delete(ip);

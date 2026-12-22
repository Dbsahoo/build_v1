import { execFile } from "node:child_process";

const ist = () => new Date(Date.now() + 5.5 * 3600e3);
export function marketOpen(d = ist()) {
  const m = d.getUTCHours() * 60 + d.getUTCMinutes(), wd = d.getUTCDay();
  return wd >= 1 && wd <= 5 && m >= 9 * 60 + 15 && m <= 15 * 60 + 30;
}

export function evaluate(ltp, p) {
  if (ltp <= p.stop) return "INVALID";
  if (ltp > p.max_chase_price) return "CHASED";
  if (ltp >= p.entry) return "TRIGGERED";
  if (ltp >= p.entry * 0.995) return "NEAR";
  return "WAIT";
}

export async function notify(title, msg) {
  console.log(`\x07[${ist().toISOString().slice(11, 19)}] ${title} | ${msg}`);
  if (process.platform === "darwin") {
    const q = (s) => s.replace(/"/g, "'");
    execFile("osascript", ["-e", `display notification "${q(msg)}" with title "${q(title)}"`], () => {});
  }
  const { TELEGRAM_BOT_TOKEN: tok, TELEGRAM_CHAT_ID: chat } = process.env;
  if (tok && chat) {
    try {
      await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: `${title}\n${msg}` }) });
    } catch (e) { console.log("telegram failed:", e.message); }
  }
}

export async function watch(provider, report, { intervalSec = 60, includeWatchlist = true, ignoreHours = false, once = false } = {}) {
  const ratings = new Set(["Strong candidate", ...(includeWatchlist ? ["Watchlist"] : [])]);
  const targets = report.candidates.filter((c) => ratings.has(c.rating) && c.setup !== "None");
  if (!targets.length) return console.log("No shortlisted stocks to watch.");
  console.log(`Watching ${targets.length} stocks every ${intervalSec}s: ${targets.map((c) => c.symbol).join(", ")}`);
  const done = new Set();
  for (;;) {
    if (!ignoreHours && !marketOpen()) { console.log("market closed; sleeping 5 min"); await new Promise((r) => setTimeout(r, 300e3)); continue; }
    let px = {};
    try { px = await provider.ltp(targets.map((c) => c.symbol)); } catch (e) { console.log("ltp error:", e.message); }
    for (const c of targets) {
      const p = px[c.symbol]; if (p == null || done.has(c.symbol)) continue;
      const st = evaluate(p, c.plan);
      if (st === "TRIGGERED") {
        await notify(`${c.symbol} ENTRY TRIGGERED (${c.rating}, ${c.score})`,
          `LTP ${p} >= entry ${c.plan.entry} | SL ${c.plan.stop} | T ${c.plan.target} | R/R ${c.plan.rr} | qty ${c.sizing?.qty ?? "-"}`);
        done.add(c.symbol);
      } else if (st === "CHASED" || st === "INVALID") {
        console.log(`  ${c.symbol} ${p}: ${st === "CHASED" ? "beyond max chase " + c.plan.max_chase_price : "broke stop, setup invalid"}`);
        done.add(c.symbol);
      } else if (once) console.log(`  ${c.symbol} ${p}: ${st} (entry ${c.plan.entry})`);
    }
    if (once) return;
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
  }
}

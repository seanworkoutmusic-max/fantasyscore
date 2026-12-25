// /api/alerts: checks live games once and sends big +EV bets to Discord (lib/alerts.js). Something has to open this every minute, such as a free cron-job.org job.
// Safe to be public: it takes no input, shows no secrets, and Redis stops the same bet from being sent twice.
import { liveOutliers } from "../lib/outliers.js";
import { alertLive, hello, settings, testPing } from "../lib/alerts.js";
import { storeConfigured, redis } from "../lib/store.js";

export const config = { maxDuration: 60 };

const check = async () => (await Promise.allSettled(["nba", "nfl"].map((lg) => liveOutliers(lg)))).filter((x) => x.status === "fulfilled").map((x) => x.value);

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const s = settings();
  if (!s.url) return res.status(200).json({ ok: false, why: s.set ? "DISCORD_WEBHOOK_URL doesn't look like a Discord webhook link" : "DISCORD_WEBHOOK_URL isn't set in Vercel yet" });
  if (!storeConfigured()) return res.status(200).json({ ok: false, why: "Redis isn't connected, so repeats can't be stopped" });
  try {
    if (typeof req.query?.test === "string") return res.status(200).json({ ok: true, test_sent: await testPing(req.query.test) });
    const t = Date.now(), last = Number(await redis("SET", "fs:alert:last", String(t), "GET").catch(() => 0)); // shows whether the timer is running
    const connected = await hello(), first = await check(); let out = await alertLive(first), games = first.reduce((n, d) => n + (d.games || 0), 0), { sent } = out;
    if (out.waiting && Date.now() - t < 14_000) { await new Promise((r) => setTimeout(r, 5000)); out = await alertLive(await check()); sent += out.sent; } // still there a few seconds later?
    res.status(200).json({ ok: true, min_ev: s.min * 100, live_games: games, sent, previous_check: last ? `${Math.round((t - last) / 1000)}s before this one` : "none", ...(connected ? { connected } : {}) });
  } catch (e) {
    res.status(200).json({ ok: false, why: e.message });
  }
}

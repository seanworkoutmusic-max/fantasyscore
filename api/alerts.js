// /api/alerts: sends big pregame +EV bets to Discord (lib/alerts.js). Something has to open this every minute, such as a free cron-job.org job.
// Most of those visits do nothing: pregame odds are read every 15 minutes (hourly from 2 to 9 AM ET), and a minute later when a new bet needs its second look.
// Safe to be public: it shows no secrets, and Redis stops extra reads and repeats.
import { outliers } from "../lib/outliers.js";
import { alertPregame, hello, settings, testPing, PAUSED, ALERT_LEAGUES } from "../lib/alerts.js";
import { fantasy } from "../lib/fantasy.js";
import { storeConfigured, redis } from "../lib/store.js";

export const config = { maxDuration: 60 };
// Each read takes about 4 seconds of CPU, and Vercel's free plan includes 4 hours a month: this adds up to a bit over 2.
const every = () => { const h = Number(new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" })); return h >= 2 && h < 9 ? 3600 : 900; }, NEXT = "fs:pre:next";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (PAUSED) return res.status(200).json({ ok: true, paused: true, why: "Discord alerts are turned off for now (PAUSED in lib/alerts.js)" });
  const s = settings();
  if (!s.url) return res.status(200).json({ ok: false, why: s.set ? "DISCORD_WEBHOOK_URL doesn't look like a Discord webhook link" : "DISCORD_WEBHOOK_URL isn't set in Vercel yet" });
  if (!storeConfigured()) return res.status(200).json({ ok: false, why: "Redis isn't connected, so repeats can't be stopped" });
  try {
    if (typeof req.query?.test === "string") return res.status(200).json({ ok: true, test_sent: await testPing(req.query.test) });
    const t = Date.now(), last = Number(await redis("SET", "fs:alert:last", String(t), "GET").catch(() => 0)), connected = await hello(); // last: shows whether the timer is running
    const about = { ok: true, watching: "pregame", leagues: ALERT_LEAGUES, min_ev: s.min * 100, previous_visit: last ? `${Math.round((t - last) / 1000)}s before this one` : "none", ...(connected ? { connected } : {}) };
    if (!(await redis("SET", NEXT, "1", "NX", "EX", String(every())))) return res.status(200).json({ ...about, next_read_in: `${await redis("TTL", NEXT)}s` });
    const cpu = process.cpuUsage(), got = await Promise.allSettled(ALERT_LEAGUES.map((lg) => outliers(lg))), ok = got.filter((x) => x.status === "fulfilled").map((x) => x.value);
    const out = await alertPregame(ok), used = process.cpuUsage(cpu);
    if (await redis("SET", "fs:fan:next", "1", "NX", "EX", "10800").catch(() => null)) await fantasy().catch(() => null); // saves the Fantasy tab's lines, so games that kick off stay listed
    if (out.waiting || !ok.length) await redis("SET", NEXT, "1", "EX", "55"); // look again on the next visit
    res.status(200).json({ ...about, ...out, plays: ok.reduce((n, d) => n + d.rows.length, 0), best: Math.max(0, ...ok.flatMap((d) => d.rows.filter((r) => r.n >= 3).map((r) => r.ev))), took_ms: Date.now() - t, cpu_ms: Math.round((used.user + used.system) / 1000), ...(ok.length < got.length ? { missing: got.filter((x) => x.status === "rejected").map((x) => x.reason.message) } : {}) });
  } catch (e) {
    res.status(200).json({ ok: false, why: e.message });
  }
}

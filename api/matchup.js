// /api/matchup?season=2026&week=17: live fantasy points for every NFL player that week. Add &log=1 for how projections and points moved that week. /api/matchup?pool=1: every player who can be in a lineup.
// Lineups themselves stay in the visitor's browser.
import { weekKey, emptyLog } from "../lib/weeklog.js";
import { redis, storeConfigured } from "../lib/store.js";
import { weekPoints, playerPool } from "../lib/matchup.js";

export const config = { maxDuration: 60 };
export default async function handler(req, res) {
  try {
    if (req.query?.pool) { const d = await playerPool(); res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=86400"); return res.status(200).json(d); }
    const season = Number(req.query?.season), week = Number(req.query?.week);
    if (!(season >= 2020 && season < 2100) || !(week >= 1 && week <= 23) || !Number.isInteger(season) || !Number.isInteger(week)) return res.status(400).json({ error: "Pick an NFL week" });
    if (req.query?.log) { const [text, note] = storeConfigured() ? await redis("MGET", weekKey(`${season}w${week}`), "fs:wl:note") : []; res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120"); return res.status(200).json({ ...(text ? JSON.parse(text) : emptyLog()), recorder: note ? JSON.parse(note) : null }); }
    const d = await weekPoints(season, week); res.setHeader("Cache-Control", d.live ? "s-maxage=10, stale-while-revalidate=10" : "s-maxage=60, stale-while-revalidate=120"); res.status(200).json(d);
  } catch (e) { res.status(502).json({ error: e.message }); }
}

// /api/outliers?league=nba|nfl: Fanatics player props that pay far more than the other sportsbooks. &live=1 for games in progress.
import { outliers, liveOutliers, LEAGUES } from "../lib/outliers.js";
import { players as espnPlayers } from "../lib/espn.js";
import { normName } from "../lib/model.js";
import { alertPregame, PAUSED } from "../lib/alerts.js";

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  try {
    const league = LEAGUES[req.query?.league] ? req.query.league : "nba";
    const live = req.query?.live === "1", d = await (live ? liveOutliers(league) : outliers(league));
    if (!live && !PAUSED) await alertPregame([d]).catch(() => {}); // a visit to the page counts as a check for Discord alerts too
    const faces = await espnPlayers(d.rows.map((r) => r.team), league).catch(() => ({}));
    res.setHeader("Cache-Control", live ? "s-maxage=3, stale-while-revalidate=5" : "s-maxage=60, stale-while-revalidate=60");
    res.status(200).json({ ...d, rows: d.rows.map((r) => { const f = faces[normName(r.player)]; return { ...r, photo: f?.photo || null, team: r.team || f?.team || null }; }) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

// /api/arbs?league=nba|nfl[&live=1]: bets that profit either way across the sportsbooks, Kalshi, Polymarket US and Novig.
import { arbs, SPORT } from "../lib/arbs.js";

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  try {
    const league = SPORT[req.query?.league] ? req.query.league : "nba", live = req.query?.live === "1", d = await arbs(league, live);
    res.setHeader("Cache-Control", live ? "s-maxage=3, stale-while-revalidate=5" : "s-maxage=25, stale-while-revalidate=30");
    res.status(200).json(d);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

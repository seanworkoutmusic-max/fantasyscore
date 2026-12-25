// /api/arbs?league=nba|nfl[&live=1]: bets that profit either way across the sportsbooks, Kalshi, Polymarket US and Novig.
// With &screen=1 it answers for the odds screen instead (&stat=, &who= or &id=, plus &per=h1 and &books=). Same function, so the two share one download of the odds.
import { arbs, SPORT, PERIODS } from "../lib/arbs.js";
import { oddsScreen, statsOf } from "../lib/screen.js";

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  try {
    const league = SPORT[req.query?.league] ? req.query.league : "nba", live = req.query?.live === "1", q = (k) => (typeof req.query?.[k] === "string" && req.query[k].length < 120 ? req.query[k] : null);
    const stat = statsOf(league).includes(q("stat")) ? q("stat") : null, d = await (q("screen") ? oddsScreen(league, { live, stat: stat || (q("who") || q("id") ? null : statsOf(league)[0]), who: q("who"), id: q("id"), per: PERIODS.includes(q("per")) ? q("per") : "game", books: q("books")?.split(",") || null }) : arbs(league, live));
    res.setHeader("Cache-Control", live ? "s-maxage=3, stale-while-revalidate=5" : "s-maxage=25, stale-while-revalidate=30");
    res.status(200).json(d);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

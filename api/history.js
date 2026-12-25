// /api/history?bet=2026-12-24|HOU|PHI|tank bigsby|rec_yds|9.5|o&league=nfl&ticker=...: the last 24 hours of prices for any bet on the odds screen.
// /api/history?id=<play id>&side=over&ticker=KXNBAPTS-...&fanatics=<odds id>&betmgm=<odds id>: the last 24 hours of prices for one prop, for the Smart Money graph.
import { propHistory } from "../lib/history.js";
import { BOOKS } from "../lib/builder.js";
import { cleanId } from "../lib/screen.js";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const q = req.query || {}, ids = {};
  for (const b of BOOKS) if (typeof q[b] === "string" && q[b].length < 300 && [4, 5].includes(q[b].split("#").length)) ids[b] = q[b];
  const ticker = /^KX(?:NBA|NFL)[A-Z0-9]+(?:-[A-Z0-9]+){2,3}$/.test(q.ticker || "") ? q.ticker : null;
  const id = /^\d{4}-\d\d-\d\d\|[A-Z]{3}\|[A-Z]{3}\|[^|]{2,60}\|[a-z]+\|\d+\|(over|under)$/.test(q.id || "") ? q.id : null;
  const league = q.league === "nfl" ? "nfl" : "nba", bet = /^\d{4}-\d\d-\d\d\|[A-Z]{2,3}\|[A-Z]{2,3}\|[^|]{0,60}\|[a-z_]+\|-?\d+(?:\.5)?\|[ou]$/.test(q.bet || "") ? cleanId(league, q.bet) : null;
  if (!id && !bet && !ticker && !Object.keys(ids).length) return res.status(400).json({ error: "Nothing to look up" });
  try {
    res.setHeader("Cache-Control", "s-maxage=20, stale-while-revalidate=20");
    res.status(200).json(await propHistory({ id, bet, ids, ticker, side: q.side === "under" ? "under" : "over" }));
  } catch (e) { res.status(502).json({ error: e.message }); }
}

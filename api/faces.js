// /api/faces?league=nba|nfl: every rostered player's ESPN photo id and team, { "cooper flagg": ["5041939", "DAL"] }. Kept for half a day, so ESPN is rarely asked.
import { players } from "../lib/espn.js";

export const config = { maxDuration: 30 };
const NFL = ["ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB", "HOU", "IND", "JAX", "KC", "LAC", "LAR", "LV", "MIA", "MIN", "NE", "NO", "NYG", "NYJ", "PHI", "PIT", "SEA", "SF", "TB", "TEN", "WAS"];
export default async function handler(req, res) {
  const league = req.query?.league === "nfl" ? "nfl" : "nba", all = await players(NFL, league), out = {};
  for (const [k, p] of Object.entries(all)) out[k] = [/\/(\d+)\.png/.exec(p.photo || "")?.[1] || null, p.team];
  res.setHeader("Cache-Control", Object.keys(out).length > 300 ? "s-maxage=43200, stale-while-revalidate=86400" : "s-maxage=60");
  res.status(200).json(out);
}

// Sportsbook-implied fantasy projections for named players, no PrizePicks line needed.
// GET /api/players?names=Patrick Mahomes,Travis Kelce   (optional &lines=16.5,10.5 to get edges)
import { fantasyPoints, requiredStats, LABELS, SCORING, normName, hitProb } from "../lib/model.js";
import { sportsbookProjections } from "../lib/sources.js";

export default async function handler(req, res) {
  try {
    const u = new URL(req.url || "/", "http://x").searchParams;
    const q = { get: (k) => { const v = req.query?.[k] ?? u.get(k); return Array.isArray(v) ? v.join(",") : v; } };
    const names = (q.get("names") || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40);
    const lines = (q.get("lines") || "").split(",").map((s) => (s.trim() === "" ? null : Number(s)));
    const sport = q.get("sport") === "nba" ? "nba" : "nfl";
    const sb = await sportsbookProjections(sport);
    const out = names.map((n, i) => {
      const p = sb.players[normName(n)];
      if (!p) return { player: n, found: false };
      const missing = requiredStats(q.get("pos" + i) || null, p.stats, sport).filter((k) => !(k in p.stats)).map((k) => LABELS[k]);
      const proj = Math.round(fantasyPoints(p.stats) * 100) / 100;
      const line = lines[i];
      const r = { player: p.name, found: true, game: p.game, projection: proj, missing,
        stats: Object.fromEntries(Object.entries(p.stats).map(([k, v]) => [LABELS[k], { mean: Math.round(v * 100) / 100, points: Math.round(SCORING[k] * v * 100) / 100, books: p.books[k] }])),
        odds: p.detail };
      if (line != null && Number.isFinite(line)) {
        const pm = hitProb(proj, line, sport);
        Object.assign(r, { line, edge: Math.round((proj - line) * 100) / 100, edge_pct: Math.round(((proj - line) / line) * 1000) / 1000, pick: proj > line ? "More" : "Less", hit_pct: Math.round((proj > line ? pm : 1 - pm) * 1000) / 1000 });
      }
      return r;
    });
    res.setHeader("Cache-Control", "s-maxage=60");
    res.status(200).json({ players: out, books: sb.status });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

// /api/ddodds
//   GET  -> every NBA double-double price by book (OddsBlaze), with ESPN photos.
//   POST {legs: [playerId, ...]} -> what each book pays for those double-doubles parlayed.
import { ddOdds, priceParlay } from "../lib/ddodds.js";
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  try {
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      const ids = Array.isArray(body.legs) ? body.legs.slice(0, 10).map(String) : [];
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(await priceParlay(ids));
    }
    const board = await ddOdds();
    const espn = await espnPlayers([], "nba").catch(() => ({}));
    const players = board.players.map((p) => ({ ...p, photo: espn[p.key]?.photo || null }));
    res.setHeader("Cache-Control", "s-maxage=120, stale-while-revalidate=600");
    res.status(200).json({ updated_at: board.updated_at, books: board.books, status: board.status, players });
  } catch (e) {
    res.status(/at least 2/.test(e.message) ? 400 : 500).json({ error: e.message });
  }
}

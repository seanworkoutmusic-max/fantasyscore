// /api/dd: PrizePicks double-double routes (keeps the prizepicksapi.com key on the server).
import { ddBoard } from "../lib/dd.js";
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  try {
    const board = await ddBoard();
    const espn = await espnPlayers([], "nba").catch(() => ({}));
    const players = board.players.map((p) => ({ ...p, photo: espn[p.key]?.photo || null, position: espn[p.key]?.position || null }));
    // Shared CDN cache: every visitor in the next 10 minutes reuses this answer, so credits aren't spent per page view.
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1800");
    res.status(200).json({ ...board, players });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

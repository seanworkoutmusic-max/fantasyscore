// /api/novig: NBA double-double prices from the Novig exchange (keeps the Novig key on the server).
//   ?debug=1 also returns Novig's market types and a raw sample market, to check the mapping.
import { novigDD } from "../lib/novig.js";
import { players as espnPlayers } from "../lib/espn.js";
import { normName } from "../lib/model.js";

export default async function handler(req, res) {
  const debug = String(req.query?.debug || "") === "1";
  try {
    const board = await novigDD({ debug });
    const espn = await espnPlayers([], "nba").catch(() => ({}));
    const players = board.players.map((p) => ({ ...p, photo: espn[normName(p.player)]?.photo || null, team: espn[normName(p.player)]?.team || null }));
    res.setHeader("Cache-Control", debug ? "no-store" : "s-maxage=60, stale-while-revalidate=300");
    res.status(200).json({ ...board, players });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

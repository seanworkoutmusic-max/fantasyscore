// /api/novig: NBA double-double prices from the Novig exchange (keeps the Novig key on the server).
//   ?debug=1 also returns Novig's market types and a raw sample market, to check the mapping.
import { novigDD, matchPlayer } from "../lib/novig.js";
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  const debug = String(req.query?.debug || "") === "1";
  try {
    const board = await novigDD({ debug });
    const espn = await espnPlayers([], "nba").catch(() => ({}));
    const players = board.players.map((p) => {
      const hit = matchPlayer(p.player, p.desc, espn);
      return { ...p, player: hit?.name || p.player, photo: hit?.photo || null, team: hit?.team || null };
    });
    res.setHeader("Cache-Control", debug ? "no-store" : "s-maxage=60, stale-while-revalidate=300");
    res.status(200).json({ ...board, players });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

// /api/novig: NBA double-double prices from the Novig exchange (keeps the Novig key on the server).
//   ?quote=id,id,... : Novig's own price for those players as one parlay, by outcome id.
import { novigDD, matchPlayer, novigParlay, novigParlayUrl } from "../lib/novig.js";
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  try {
    if (req.query?.quote != null) {
      const ids = String(req.query.quote).split(",");
      if (ids.length < 2 || ids.length > 12 || new Set(ids).size < ids.length || !ids.every((x) => /^[\w-]{1,64}$/.test(x))) return res.status(400).json({ error: "Send 2 to 12 different players" });
      const q = await novigParlay(ids.sort());
      res.setHeader("Cache-Control", q.price ? "s-maxage=15" : "no-store");
      return res.status(200).json({ ...q, link: novigParlayUrl(ids) });
    }
    const board = await novigDD();
    const espn = await espnPlayers([], "nba").catch(() => ({}));
    const players = board.players.map((p) => {
      const hit = matchPlayer(p.player, p.desc, espn);
      return { ...p, player: hit?.name || p.player, photo: hit?.photo || null, team: hit?.team || null };
    });
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
    res.status(200).json({ ...board, players });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

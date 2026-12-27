// /api/combos: big NBA and NFL combos bought on Kalshi, saved by recorder/index.js (it runs on Railway).
import { view, KEYS } from "../lib/combos.js";
import { pipe, storeConfigured } from "../lib/store.js";

export const config = { maxDuration: 15 };
export default async function handler(req, res) {
  if (!storeConfigured()) return res.status(502).json({ error: "Redis isn't connected" });
  try {
    const d = view(await pipe([["LRANGE", KEYS.bets, "-1500", "-1"], ["GET", KEYS.state], ["GET", KEYS.beat]]));
    res.setHeader("Cache-Control", "s-maxage=30");
    res.status(200).json(d);
  } catch (e) { res.status(502).json({ error: e.message }); }
}

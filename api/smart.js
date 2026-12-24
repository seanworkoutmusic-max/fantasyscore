// /api/smart?live=1: player props where a sportsbook pays more than the money waiting on Kalshi, Polymarket US and Novig is asking for.
import { smart } from "../lib/smart.js";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  try {
    const live = req.query?.live === "1", d = await smart(live);
    res.setHeader("Cache-Control", live ? "s-maxage=10" : "s-maxage=30, stale-while-revalidate=30");
    res.status(200).json(d);
  } catch (e) { res.status(502).json({ error: e.message }); }
}

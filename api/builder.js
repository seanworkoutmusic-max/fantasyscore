// Add &live=1 for games in progress.
// /api/builder: players and the lines you can pick.  /api/builder?legs=date|away|home|player|stat|n;...: streams each place's price for that parlay.
import { loadBoard, publicBoard, parseSlip, priceSlip } from "../lib/builder.js";

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  const live = req.query?.live === "1";
  if (!req.query?.legs) {
    try {
      const d = publicBoard(await loadBoard({ live }));
      res.setHeader("Cache-Control", live ? "s-maxage=8" : "s-maxage=120, stale-while-revalidate=60");
      return res.status(200).json(d);
    } catch (e) { return res.status(502).json({ error: e.message }); }
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-transform");
  const send = (e) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + "\n"); };
  try { await priceSlip(send, parseSlip(req.query.legs), { live }); } catch (e) { send({ type: "error", text: e.message }); }
  res.end();
}

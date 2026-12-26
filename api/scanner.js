// /api/scanner?venue=kalshi|polymarket|fanatics|betmgm&combo=td|pr10|ra6|ra4[&live=1 for Kalshi and Polymarket US games in progress]: streams the scan as one JSON object per line (keys stay on the server).
import { streamScan } from "../lib/scanner.js";

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-transform");
  // The scan keeps going if this visitor leaves, so its quote requests always get cancelled.
  await streamScan((e) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + "\n"); }, { venue: String(req.query?.venue || "kalshi"), combo: String(req.query?.combo || "td"), live: req.query?.live === "1" });
  res.end();
}

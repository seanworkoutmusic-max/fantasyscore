// /api/fantasy: NFL implied totals and fantasy projections by week (lib/fantasy.js).
import { fantasy } from "../lib/fantasy.js";

export const config = { maxDuration: 60 };
export default async function handler(req, res) {
  try { const d = await fantasy(); res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600"); res.status(200).json(d); }
  catch (e) { res.status(502).json({ error: e.message }); }
}

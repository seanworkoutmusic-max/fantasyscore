// /api/history?side=over&ticker=KXNBAPTS-...&fanatics=<odds id>&betmgm=<odds id>: the last 24 hours of prices for one prop, for the Smart Money graph.
import { propHistory } from "../lib/history.js";
import { BOOKS } from "../lib/builder.js";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const q = req.query || {}, ids = {};
  for (const b of BOOKS) if (typeof q[b] === "string" && q[b].length < 300 && [4, 5].includes(q[b].split("#").length)) ids[b] = q[b];
  const ticker = /^KXNBA[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+-\d+$/.test(q.ticker || "") ? q.ticker : null;
  if (!ticker && !Object.keys(ids).length) return res.status(400).json({ error: "Nothing to look up" });
  try {
    res.setHeader("Cache-Control", "s-maxage=20, stale-while-revalidate=20");
    res.status(200).json(await propHistory({ ids, ticker, side: q.side === "under" ? "under" : "over" }));
  } catch (e) { res.status(502).json({ error: e.message }); }
}
